import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { hashPassword, verifyPassword, createToken, readToken } from './auth.js';
import { createHub } from './ws.js';
import { createLlm } from './llm.js';
import { createMatch, MATCH_ID, PLAYERS } from './match.js';
import { createCommentator } from './commentary.js';
import { isAbusive } from './moderation.js';
import { answer } from './ask.js';
import { rateLimiter } from './limit.js';
import { BUCKETS } from './score.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((size += chunk.length) > 10000) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body && typeof body === 'object') return body;
  } catch { /* handled below */ }
  throw new HttpError(400, 'Body must be a JSON object');
}

const text = (value, name, max) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, `${name} is required (max ${max} characters)`);
  return value.trim();
};

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

async function seedUser(db, { email, password }, name, role) {
  db.prepare(`INSERT INTO users (email, name, password_hash, role) VALUES (?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash, role=excluded.role`)
    .run(email.toLowerCase(), name, await hashPassword(password), role);
}

export async function createApp(config, { fetchImpl, rand } = {}) {
  const db = openDb(config.dbPath);
  await seedUser(db, config.admin, 'Admin', 'admin');
  await seedUser(db, config.fan, 'Demo Fan', 'fan');

  const hub = createHub();
  const llm = createLlm(config.llm, fetchImpl);
  const match = createMatch({ db, hub, rand });
  const commentator = createCommentator({
    llm,
    dailyLimit: config.commentaryDailyLimit,
    hasAudience: (id) => hub.count(id) > 0,
    onLine: (ball, line) => match.setCommentary(ball, line),
  });
  match.onBall((ball) => commentator.add(ball));
  if (!match.lastSeq()) match.tick(); // never serve an empty scoreboard

  const chatLimit = rateLimiter(5, 10000);
  const askLimit = rateLimiter(10, 60000);
  const loginLimit = rateLimiter(20, 60000);
  let timer = null;

  function currentUser(req) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    let claims = null;
    try { claims = token && readToken(token, config.jwtSecret); } catch { /* malformed */ }
    const user = claims && db.prepare('SELECT * FROM users WHERE id=?').get(claims.sub);
    if (!user) throw new HttpError(401, 'Log in first');
    return user;
  }

  const session = (user) => ({ token: createToken(user.id, config.jwtSecret), user: publicUser(user) });

  const routes = {
    'GET /api/health': () => ({ status: 'ok' }),

    'POST /api/auth/signup': async (req) => {
      const body = await readBody(req);
      const email = text(body.email, 'email', 200).toLowerCase();
      const name = text(body.name, 'name', 40);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
      if (typeof body.password !== 'string' || body.password.length < 6 || body.password.length > 200)
        throw new HttpError(400, 'Password must be 6 to 200 characters');
      const hash = await hashPassword(body.password);
      try {
        // role is never read from the request
        db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)').run(email, name, hash);
      } catch {
        throw new HttpError(409, 'That email is already registered');
      }
      return session(db.prepare('SELECT * FROM users WHERE email=?').get(email));
    },

    'POST /api/auth/login': async (req) => {
      const body = await readBody(req);
      const email = text(body.email, 'email', 200).toLowerCase();
      if (!loginLimit(email)) throw new HttpError(429, 'Too many attempts, wait a minute');
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      if (!user || !(await verifyPassword(String(body.password ?? ''), user.password_hash)))
        throw new HttpError(401, 'Wrong email or password');
      return session(user);
    },

    'GET /api/me': (req) => ({ user: publicUser(currentUser(req)) }),

    'GET /api/matches': () => {
      const s = match.snapshot();
      return { matches: [{ id: s.id, teams: s.teams, status: s.status, battingTeam: s.battingTeam, score: s.scorecard }] };
    },

    'GET /api/matches/:id': () => match.snapshot(),

    'GET /api/matches/:id/balls': (req, url) => {
      const since = Number(url.searchParams.get('since') || 0);
      if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'since must be a whole number');
      return { balls: match.ballsSince(since) };
    },

    'POST /api/matches/:id/predictions': async (req) => {
      const user = currentUser(req);
      const { innings, over, bucket } = await readBody(req);
      if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > 20 || !BUCKETS.includes(bucket))
        throw new HttpError(400, `Send innings (1 or 2), over (1-20) and bucket (${BUCKETS.join(', ')})`);
      // no await between this check and the insert, so a ball cannot arrive in between
      if (!match.isOpen(innings, over)) throw new HttpError(409, 'Predictions for that over are locked');
      try {
        db.prepare('INSERT INTO predictions (user_id, match_id, game, innings, over, bucket) VALUES (?,?,?,?,?,?)')
          .run(user.id, MATCH_ID, match.state.game, innings, over, bucket);
      } catch {
        throw new HttpError(409, 'You already predicted that over');
      }
      return { prediction: { innings, over, bucket } };
    },

    'GET /api/matches/:id/predictions': (req) => ({
      predictions: db.prepare(`SELECT innings, over, bucket, runs, points FROM predictions
        WHERE user_id=? AND match_id=? AND game=? ORDER BY innings DESC, over DESC LIMIT 10`)
        .all(currentUser(req).id, MATCH_ID, match.state.game),
    }),

    'GET /api/matches/:id/leaderboard': () => ({
      leaderboard: db.prepare(`SELECT u.id AS userId, u.name, SUM(p.points) AS points, COUNT(p.points) AS played
        FROM predictions p JOIN users u ON u.id=p.user_id
        WHERE p.match_id=? AND p.points IS NOT NULL
        GROUP BY u.id ORDER BY points DESC, played ASC, u.name LIMIT 20`)
        .all(MATCH_ID).map((row, i) => ({ rank: i + 1, ...row })),
    }),

    'GET /api/matches/:id/chat': () => ({
      messages: db.prepare(`SELECT c.id, u.name, c.text, c.ts FROM chat c JOIN users u ON u.id=c.user_id
        WHERE c.match_id=? ORDER BY c.id DESC LIMIT 50`).all(MATCH_ID).reverse(),
    }),

    'POST /api/matches/:id/chat': async (req) => {
      const user = currentUser(req);
      const message = text((await readBody(req)).text, 'text', 280);
      if (!chatLimit(user.id)) throw new HttpError(429, 'Slow down: 5 messages per 10 seconds');
      if (await isAbusive(message, llm)) throw new HttpError(422, 'Message blocked by moderation');
      const ts = Date.now();
      const { lastInsertRowid } = db.prepare('INSERT INTO chat (match_id, user_id, text, ts) VALUES (?,?,?,?)')
        .run(MATCH_ID, user.id, message, ts);
      const saved = { id: Number(lastInsertRowid), name: user.name, text: message, ts };
      hub.broadcast(MATCH_ID, { type: 'chat', ...saved });
      return { message: saved };
    },

    'POST /api/matches/:id/ask': async (req) => {
      const user = currentUser(req);
      const question = text((await readBody(req)).question, 'question', 200);
      if (!askLimit(user.id)) throw new HttpError(429, 'Too many questions, wait a minute');
      return { answer: await answer(question, match.inningsBalls(), PLAYERS, llm) };
    },

    'POST /api/matches/:id/simulate': async (req) => {
      if (currentUser(req).role !== 'admin') throw new HttpError(403, 'Admins only');
      const count = (await readBody(req)).balls ?? 1;
      if (!Number.isInteger(count) || count < 1 || count > 120) throw new HttpError(400, 'balls must be 1 to 120');
      return { balls: Array.from({ length: count }, () => match.tick()) };
    },
  };

  async function serveStatic(pathname, res) {
    const file = normalize(join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
    if (!file.startsWith(PUBLIC_DIR + sep)) throw new HttpError(404, 'Not found');
    const body = await readFile(file).catch(() => { throw new HttpError(404, 'Not found'); });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('access-control-allow-origin', '*'); // tokens are sent in a header, never a cookie
    res.setHeader('access-control-allow-headers', 'authorization, content-type');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) return await serveStatic(url.pathname, res);
      const parts = url.pathname.split('/');
      let id = null;
      if (parts[2] === 'matches' && parts[3]) { id = parts[3]; parts[3] = ':id'; }
      const route = routes[`${req.method} ${parts.join('/')}`];
      if (!route || (id && id !== MATCH_ID)) throw new HttpError(404, 'Not found');
      const result = await route(req, url);
      const created = req.method === 'POST' && /(signup|predictions|chat)$/.test(url.pathname);
      res.writeHead(created ? 201 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong' : err.message }));
    }
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://localhost');
    const matchId = url.searchParams.get('matchId');
    if (url.pathname !== '/ws' || matchId !== MATCH_ID) return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    const since = url.searchParams.get('since');
    hub.accept(req, socket, matchId, () =>
      since !== null && /^\d+$/.test(since) ? match.ballsSince(Number(since)) : []);
  });

  return {
    server,
    match,
    commentator,
    startSimulator() { timer = setInterval(() => match.tick(), config.ballMs); },
    close() {
      clearInterval(timer);
      commentator.stop();
      hub.close();
      server.closeAllConnections();
      server.close();
      db.close();
    },
  };
}
