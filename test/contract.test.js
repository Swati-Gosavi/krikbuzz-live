import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';

let app, base, fan, admin;

before(async () => {
  app = await createApp({ ...config, dbPath: ':memory:', llm: [] });
  await new Promise((r) => app.server.listen(0, r));
  base = `127.0.0.1:${app.server.address().port}`;
  fan = (await call('/api/auth/login', config.fan)).body.token;
  admin = (await call('/api/auth/login', config.admin)).body.token;
});
after(() => app.close());

async function call(path, body, token) {
  const res = await fetch(`http://${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function connect(since) {
  const ws = new WebSocket(`ws://${base}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  const received = [];
  ws.onmessage = (e) => received.push(JSON.parse(e.data));
  return new Promise((resolve, reject) => { ws.onopen = () => resolve({ ws, received }); ws.onerror = reject; });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const prefix = '/api/matches/demo';

test('health, signup, login, and signup cannot make an admin', async () => {
  assert.deepEqual((await call('/api/health')).body, { status: 'ok' });
  const signup = await call('/api/auth/signup', { email: 'new@x.com', password: 'secret1', name: 'New', role: 'admin' });
  assert.ok(signup.body.token);
  assert.equal(signup.body.user.role, 'fan');
  assert.equal((await call('/api/auth/login', { email: 'new@x.com', password: 'wrong!!' })).status, 401);
  assert.equal((await call('/api/matches')).body.matches[0].id, 'demo');
});

test('simulate is admin only', async () => {
  assert.equal((await call(`${prefix}/simulate`, {}, undefined)).status, 401);
  assert.equal((await call(`${prefix}/simulate`, {}, fan)).status, 403);
  assert.equal((await call(`${prefix}/simulate`, {}, admin)).status, 200);
});

test('balls?since returns every later ball in order', async () => {
  await call(`${prefix}/simulate`, { balls: 10 }, admin);
  const { balls } = (await call(`${prefix}/balls?since=3`)).body;
  assert.equal(balls[0].seq, 4);
  assert.ok(balls.every((b, i) => b.type === 'ball' && b.seq === 4 + i));
});

test('a reconnecting socket gets missed balls first, then live ones, with no gap', async () => {
  const since = app.match.lastSeq() - 5;
  const { ws, received } = await connect(since);
  app.match.tick();
  await wait(100);
  const seqs = received.filter((m) => m.type === 'ball').map((m) => m.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6].map((n) => since + n));
  ws.close();
});

test('50 clients all receive a ball within 1 second', async () => {
  const clients = await Promise.all(Array.from({ length: 50 }, () => connect()));
  const start = Date.now();
  const { seq } = app.match.tick();
  while (!clients.every((c) => c.received.some((m) => m.seq === seq)) && Date.now() - start < 1000) await wait(5);
  assert.ok(clients.every((c) => c.received.some((m) => m.seq === seq)));
  clients.forEach((c) => c.ws.close());
});

test('predictions: one per over, locked once started, scored after it', async () => {
  const { prediction } = (await call(prefix)).body;
  const body = { innings: prediction.innings, over: prediction.over, bucket: '6-10' };
  assert.equal((await call(`${prefix}/predictions`, body, fan)).status, 201);
  assert.equal((await call(`${prefix}/predictions`, body, fan)).status, 409);
  assert.equal((await call(`${prefix}/predictions`, { ...body, bucket: '12' }, fan)).status, 400);
  // bowl until that over is under way
  while (app.match.isOpen(body.innings, body.over)) app.match.tick();
  assert.equal((await call(`${prefix}/predictions`, body, admin)).status, 409);
  for (let i = 0; i < 12; i++) app.match.tick();
  const { leaderboard } = (await call(`${prefix}/leaderboard`)).body;
  assert.equal(leaderboard.length, 1);
  assert.ok([10, 3, 0].includes(leaderboard[0].points));
});

test('chat: abuse is 422, sixth message in 10 seconds is 429', async () => {
  assert.equal((await call(`${prefix}/chat`, { text: 'you idiot' }, fan)).status, 422);
  for (let i = 0; i < 4; i++) assert.equal((await call(`${prefix}/chat`, { text: `good shot ${i}` }, fan)).status, 201);
  assert.equal((await call(`${prefix}/chat`, { text: 'one more' }, fan)).status, 429);
});

test('ask returns an answer', async () => {
  const res = await call(`${prefix}/ask`, { question: 'who is the top scorer?' }, fan);
  assert.match(res.body.answer, /Top scorer/);
});

test('static files cannot escape the public folder', async () => {
  const res = await fetch(`http://${base}/..%2fserver%2fconfig.js`);
  assert.equal(res.status, 404);
});
