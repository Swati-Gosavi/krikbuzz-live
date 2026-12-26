import test from 'node:test';
import assert from 'node:assert/strict';
import { scorePrediction, totals, scorecard } from '../server/score.js';
import { createMatchState, nextBall } from '../server/simulator.js';
import { isGrounded, templateLine } from '../server/commentary.js';
import { localAbuse, isAbusive } from '../server/moderation.js';
import { answer, REFUSAL } from '../server/ask.js';
import { rateLimiter } from '../server/limit.js';
import { PLAYERS } from '../server/match.js';

const ball = (extra = {}) => ({
  seq: 1, game: 1, innings: 1, over: 1, ball: 1, battingTeam: 'Mumbai Mavericks', striker: 'R. Sharma', nonStriker: 'I. Kishan',
  bowler: 'A. Singh', runs: 0, extras: 0, extraType: null, wicket: null, score: { runs: 0, wickets: 0, target: null }, ...extra,
});
const noAi = { enabled: false, complete: async () => null };
const seeded = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

test('prediction scoring: 10 exact, 3 adjacent, 0 otherwise', () => {
  assert.equal(scorePrediction('0-5', 5), 10);
  assert.equal(scorePrediction('6-10', 5), 3);
  assert.equal(scorePrediction('11+', 5), 0);
  assert.equal(scorePrediction('11+', 11), 10);
});

test('wides and no-balls add runs but not to the over', () => {
  const t = totals([ball({ extras: 1, extraType: 'wide' }), ball({ runs: 4, extras: 1, extraType: 'noball' }), ball({ runs: 2 })]);
  assert.deepEqual([t.runs, t.legal, t.overs], [8, 1, '0.1']);
});

test('over 100 simulated innings the rules hold', () => {
  const state = createMatchState();
  const rand = seeded(7);
  const all = [];
  while (state.game <= 50) all.push(nextBall(state, rand));
  for (const b of all.filter((x) => x.inningsEnd && x.game <= 50)) {
    const inns = all.filter((x) => x.game === b.game && x.innings === b.innings);
    const t = totals(inns);
    assert.ok(t.wickets <= 10 && t.legal <= 120);
    assert.equal(t.runs, b.score.runs);
    assert.equal(scorecard(inns).batting.reduce((s, p) => s + p.runs, 0) + scorecard(inns).extras, t.runs);
    assert.ok(inns.every((x) => x.striker !== x.nonStriker));
  }
});

test('a restart rebuilds the same state from stored balls', () => {
  const state = createMatchState();
  const rand = seeded(11);
  const balls = Array.from({ length: 200 }, () => nextBall(state, rand));
  const rebuilt = createMatchState(balls);
  for (const key of ['game', 'innings', 'target', 'striker', 'nonStriker', 'nextIn']) assert.equal(rebuilt[key], state[key], key);
});

test('AI commentary with invented facts is rejected', () => {
  const b = ball({ runs: 1 });
  assert.ok(isGrounded('Sharma nudges a single off Singh', b));
  assert.ok(!isGrounded('Sharma moves to 50 with that', b));
  assert.ok(!isGrounded('SIX from Sharma!', b));
  assert.ok(!isGrounded('Sharma is out!', b));
  assert.ok(templateLine(b).includes('1 run'));
});

test('moderation blocks abuse without any AI, and allows cricket talk', async () => {
  assert.ok(localAbuse('you are an 1d1ot'));
  assert.ok(localAbuse('FUUUCK this'));
  assert.ok(!localAbuse('What a brilliant shot, class batting'));
  assert.ok(await isAbusive('subtle abuse', { enabled: true, complete: async () => 'BLOCK' }));
  assert.equal(await isAbusive('nice over', noAi), false);
});

test('ask: answers from data, refuses the rest, never takes numbers from the LLM', async () => {
  const balls = [ball({ runs: 4, score: { runs: 4, wickets: 0, target: null } })];
  assert.match(await answer('Who is the top scorer?', balls, PLAYERS, noAi), /R\. Sharma with 4 off 1 ball/);
  assert.equal(await answer('Who will win?', balls, PLAYERS, noAi), REFUSAL);
  assert.equal(await answer("What is Sharma's career average?", balls, PLAYERS, noAi), REFUSAL);
  const liar = { enabled: true, complete: async () => 'He has 999 runs' };
  assert.equal(await answer('tell me something odd', balls, PLAYERS, liar), REFUSAL);
  const router = { enabled: true, complete: async () => '{"intent":"score","runs":999}' };
  assert.match(await answer('how are we going?', balls, PLAYERS, router), /4\/0/);
});

test('rate limit: 5 per 10 seconds', () => {
  let t = 0;
  const allow = rateLimiter(5, 10000, () => t);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(() => allow('a')), [true, true, true, true, true, false]);
  t = 10000;
  assert.ok(allow('a'));
});
