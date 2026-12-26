// Ball-by-ball T20 engine. State can be rebuilt from stored balls after a restart.
import { isLegal, totals } from './score.js';

export const TEAMS = [
  { name: 'Mumbai Mavericks', players: ['R. Sharma', 'I. Kishan', 'S. Yadav', 'T. Varma', 'H. Pandya', 'T. David', 'N. Dhir', 'M. Santner', 'D. Chahar', 'T. Boult', 'J. Bumrah'] },
  { name: 'Pune Panthers', players: ['R. Gaikwad', 'Y. Jaiswal', 'S. Samson', 'R. Tripathi', 'S. Dube', 'R. Jadeja', 'M. Dhoni', 'W. Sundar', 'S. Thakur', 'K. Yadav', 'A. Singh'] },
];
const MAX_OVERS = 20;
const OUTCOMES = [
  [30, { runs: 0 }], [33, { runs: 1 }], [9, { runs: 2 }], [1, { runs: 3 }], [12, { runs: 4 }], [6, { runs: 6 }],
  [5, { wicket: true }], [3, { extraType: 'wide' }], [1, { extraType: 'noball' }],
];
const TOTAL_WEIGHT = OUTCOMES.reduce((s, [w]) => s + w, 0);

function pickOutcome(rand) {
  let roll = rand() * TOTAL_WEIGHT;
  for (const [weight, outcome] of OUTCOMES) if ((roll -= weight) < 0) return outcome;
  return OUTCOMES[0][1];
}

const teamsFor = (innings) => (innings === 1 ? [TEAMS[0], TEAMS[1]] : [TEAMS[1], TEAMS[0]]);

function newInnings(game, innings, target) {
  const [batting] = teamsFor(innings);
  return { game, innings, target, balls: [], striker: batting.players[0], nonStriker: batting.players[1], nextIn: 2 };
}

const isInningsOver = (state) => {
  const t = totals(state.balls);
  return t.wickets >= 10 || t.legal >= MAX_OVERS * 6 || (state.target !== null && t.runs >= state.target);
};

/** Move strike and bring in new batters after a delivery. */
function apply(state, ball) {
  state.balls.push(ball);
  let { striker, nonStriker } = ball;
  const ran = ball.extraType === 'wide' ? 0 : ball.runs;
  if (ran % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
  if (ball.wicket && state.nextIn < 11) {
    const next = teamsFor(state.innings)[0].players[state.nextIn++];
    if (ball.wicket.player === striker) striker = next; else nonStriker = next;
  }
  if (isLegal(ball) && totals(state.balls).legal % 6 === 0) [striker, nonStriker] = [nonStriker, striker];
  state.striker = striker;
  state.nonStriker = nonStriker;
}

export function createMatchState(storedBalls = []) {
  if (!storedBalls.length) return newInnings(1, 1, null);
  const last = storedBalls.at(-1);
  const inningsBalls = storedBalls.filter((b) => b.game === last.game && b.innings === last.innings);
  const state = newInnings(last.game, last.innings, last.score.target);
  for (const ball of inningsBalls) apply(state, ball);
  return state;
}

/** Produce the next delivery, starting a new innings or game when needed. */
export function nextBall(state, rand = Math.random) {
  if (isInningsOver(state)) {
    const next = state.innings === 1
      ? newInnings(state.game, 2, totals(state.balls).runs + 1)
      : newInnings(state.game + 1, 1, null);
    Object.assign(state, next);
  }
  const [batting, bowling] = teamsFor(state.innings);
  const legalSoFar = totals(state.balls).legal;
  const over = Math.floor(legalSoFar / 6) + 1;
  const outcome = pickOutcome(rand);
  const extraType = outcome.extraType || null;
  const ball = {
    game: state.game,
    innings: state.innings,
    over,
    ball: (legalSoFar % 6) + 1,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    striker: state.striker,
    nonStriker: state.nonStriker,
    bowler: bowling.players[10 - ((over - 1) % 5)],
    runs: outcome.runs || 0,
    extras: extraType ? 1 : 0,
    extraType,
    wicket: outcome.wicket ? { type: ['bowled', 'caught', 'lbw'][Math.floor(rand() * 3)], player: state.striker } : null,
  };
  apply(state, ball);
  const t = totals(state.balls);
  ball.score = { runs: t.runs, wickets: t.wickets, overs: t.overs, runRate: t.runRate, target: state.target };
  ball.inningsEnd = isInningsOver(state);
  return ball;
}

/** Which overs are already under way, used to lock predictions. */
export function startedOver(state) {
  const legal = totals(state.balls).legal;
  const lastBall = state.balls.at(-1);
  if (!lastBall) return 0;
  // an over has started once any delivery of it (even a wide) has been bowled
  return Math.max(lastBall.over, Math.ceil(legal / 6));
}
export { isInningsOver, MAX_OVERS };
