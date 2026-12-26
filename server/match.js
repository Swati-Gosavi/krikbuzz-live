// The live match: simulate, store, broadcast, settle predictions.
import { createMatchState, nextBall, startedOver, isInningsOver, TEAMS, MAX_OVERS } from './simulator.js';
import { scorecard, scorePrediction, isLegal, totals } from './score.js';
import { templateLine } from './commentary.js';
import { inningsSummary } from './summary.js';

export const MATCH_ID = 'demo';
const KEEP_GAMES = 50;
export const PLAYERS = TEAMS.flatMap((t) => t.players);

export function createMatch({ db, hub, rand = Math.random }) {
  const parse = (rows) => rows.map((r) => JSON.parse(r.data));
  const q = {
    insert: db.prepare('INSERT INTO balls (match_id, seq, game, innings, data) VALUES (?,?,?,?,?)'),
    since: db.prepare('SELECT data FROM balls WHERE match_id=? AND seq>? ORDER BY seq'),
    innings: db.prepare('SELECT data FROM balls WHERE match_id=? AND game=? AND innings=? ORDER BY seq'),
    last: db.prepare('SELECT seq, game, innings FROM balls WHERE match_id=? ORDER BY seq DESC LIMIT 1'),
    update: db.prepare('UPDATE balls SET data=? WHERE match_id=? AND seq=?'),
    prune: db.prepare('DELETE FROM balls WHERE match_id=? AND game<=?'),
    open: db.prepare('SELECT rowid, bucket FROM predictions WHERE match_id=? AND game=? AND innings=? AND over=? AND points IS NULL'),
    settle: db.prepare('UPDATE predictions SET points=?, runs=? WHERE rowid=?'),
  };

  const last = q.last.get(MATCH_ID);
  let seq = last?.seq ?? 0;
  const state = createMatchState(last ? parse(q.innings.all(MATCH_ID, last.game, last.innings)) : []);
  let onBall = () => {};

  const inningsBalls = (innings = state.innings) => parse(q.innings.all(MATCH_ID, state.game, innings));

  function settle(ball) {
    const overDone = isLegal(ball) && totals(state.balls).legal % 6 === 0;
    if (!overDone && !ball.inningsEnd) return;
    const runs = state.balls.filter((b) => b.over === ball.over).reduce((s, b) => s + b.runs + b.extras, 0);
    for (const p of q.open.all(MATCH_ID, ball.game, ball.innings, ball.over))
      q.settle.run(scorePrediction(p.bucket, runs), runs, p.rowid);
    hub.broadcast(MATCH_ID, { type: 'leaderboard', innings: ball.innings, over: ball.over, runs });
  }

  function tick() {
    const data = nextBall(state, rand);
    const ball = { type: 'ball', matchId: MATCH_ID, seq: ++seq, ts: Date.now(), ...data };
    ball.commentary = templateLine(ball);
    q.insert.run(MATCH_ID, ball.seq, ball.game, ball.innings, JSON.stringify(ball));
    hub.broadcast(MATCH_ID, ball);
    settle(ball);
    if (ball.inningsEnd) {
      hub.broadcast(MATCH_ID, { type: 'summary', ...inningsSummary(state.balls) });
      if (ball.innings === 2) q.prune.run(MATCH_ID, ball.game - KEEP_GAMES);
    }
    onBall(ball);
    return ball;
  }

  /** The next over that is still open for predictions. */
  function predictionWindow() {
    if (isInningsOver(state)) {
      return state.innings === 1 ? { game: state.game, innings: 2, over: 1 } : { game: state.game + 1, innings: 1, over: 1 };
    }
    return { game: state.game, innings: state.innings, over: startedOver(state) + 1 };
  }

  function isOpen(innings, over) {
    if (over < 1 || over > MAX_OVERS) return false;
    const window = predictionWindow();
    if (window.game !== state.game) return false; // result screen: wait for the new game
    return innings > window.innings || (innings === window.innings && over >= window.over);
  }

  function snapshot() {
    const balls = inningsBalls();
    return {
      id: MATCH_ID,
      teams: TEAMS.map((t) => t.name),
      status: 'live',
      game: state.game,
      innings: state.innings,
      seq,
      target: state.target,
      battingTeam: balls.at(-1)?.battingTeam ?? TEAMS[state.innings - 1].name,
      scorecard: scorecard(balls),
      recent: balls.slice(-30),
      previousSummary: state.innings === 2 ? inningsSummary(inningsBalls(1)) : null,
      prediction: predictionWindow(),
    };
  }

  return {
    state,
    tick,
    snapshot,
    isOpen,
    inningsBalls,
    ballsSince: (since) => parse(q.since.all(MATCH_ID, since)),
    lastSeq: () => seq,
    setCommentary(ball, line) {
      const updated = { ...ball, commentary: line, ai: true };
      q.update.run(JSON.stringify(updated), MATCH_ID, ball.seq);
      hub.broadcast(MATCH_ID, { type: 'commentary', seq: ball.seq, commentary: line });
    },
    onBall: (fn) => { onBall = fn; },
  };
}
