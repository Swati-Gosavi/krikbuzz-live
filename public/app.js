const API = '/api/matches/demo';
const $ = (id) => document.getElementById(id);

// localStorage can throw (private mode), so it is always wrapped
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } },
};

let session = store.get('session');
let snapshot = null;
let lastSeq = 0;
let balls = [];
let retry = 0;
let myPredictions = [];

/** Build elements with textContent only, so user text is never parsed as HTML. */
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path, body) {
  const headers = {};
  if (session) headers.authorization = `Bearer ${session.token}`;
  if (body) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  } catch {
    throw new Error('No network. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && session && !path.includes('/auth/')) setSession(null);
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

// ---------- rendering ----------
const chipText = (b) => b.wicket ? 'W' : b.extraType === 'wide' ? 'Wd' : b.extraType === 'noball' ? 'Nb' : String(b.runs);

function renderScore() {
  const last = balls.at(-1);
  const card = snapshot.scorecard;
  const score = last ? last.score : { runs: card.runs, wickets: card.wickets, overs: card.overs, runRate: card.runRate, target: snapshot.target };
  $('team').textContent = `${last?.battingTeam ?? snapshot.battingTeam} · Innings ${last?.innings ?? snapshot.innings}`;
  $('score').textContent = `${score.runs}/${score.wickets}`;
  $('overs').textContent = `(${score.overs} ov)`;
  $('meta').textContent = `Run rate ${score.runRate.toFixed(2)}` + (score.target ? ` · Target ${score.target}` : '');
  $('batters').textContent = last ? `${[last.striker, last.nonStriker].filter((n) => n !== last.wicket?.player).join(' & ')} · ${last.bowler} bowling` : '';
  const chips = balls.filter((b) => last && b.game === last.game && b.innings === last.innings && b.over === last.over)
    .map((b) => el('span', chipText(b), `chip${b.wicket ? ' w' : b.runs >= 4 ? ' b' : ''}`));
  $('thisover').replaceChildren(...chips);
}

function feedItem(b) {
  const li = el('li');
  li.dataset.seq = b.seq;
  li.append(el('span', `${b.over - 1}.${b.ball}`, 'ov'), el('span', b.commentary));
  if (b.ai) li.append(el('span', 'AI', 'tag'));
  return li;
}

function renderFeed() {
  const last = balls.at(-1);
  const current = balls.filter((b) => b.game === last.game && b.innings === last.innings);
  const items = current.slice(-40).reverse().map(feedItem);
  $('feed').replaceChildren(...(items.length ? items : [el('li', 'Waiting for the first ball…', 'empty')]));
}

function row(cells) {
  const tr = el('tr');
  tr.append(...cells.map((c) => el('td', String(c))));
  return tr;
}

function renderCard() {
  const c = snapshot.scorecard;
  $('batting').replaceChildren(...c.batting.map((p) => row([p.name + (p.out ? ' (out)' : ''), p.runs, p.balls, p.fours, p.sixes])));
  $('bowling').replaceChildren(...c.bowling.map((p) => row([p.name, p.overs, p.runs, p.wickets])));
}

function renderSummary(s) {
  $('summary').hidden = !s;
  if (s) $('summary').textContent = [`Innings ${s.innings}: ${s.headline}`, ...s.highlights.map((h) => `• ${h}`)].join('\n');
}

function renderPrediction() {
  const p = snapshot.prediction;
  if ($('predict-title').textContent !== `Innings ${p.innings}, over ${p.over}`) $('predict-msg').textContent = '';
  $('predict-title').textContent = `Innings ${p.innings}, over ${p.over}`;
  const mine = myPredictions.find((x) => x.innings === p.innings && x.over === p.over);
  for (const button of document.querySelectorAll('[data-bucket]')) {
    button.disabled = Boolean(mine);
    button.setAttribute('aria-pressed', String(mine?.bucket === button.dataset.bucket));
  }
  $('mine').replaceChildren(...myPredictions.map((x) =>
    el('li', `Inn ${x.innings}, over ${x.over}: ${x.bucket} — ${x.points === null ? 'waiting' : `${x.runs} runs, ${x.points} points`}`)));
}

async function loadLeaderboard() {
  const { leaderboard } = await api(`${API}/leaderboard`);
  $('leaders').replaceChildren(...(leaderboard.length
    ? leaderboard.map((r) => el('li', `${r.rank}. ${r.name} — ${r.points} pts (${r.played} ${r.played === 1 ? 'over' : 'overs'})`))
    : [el('li', 'No scores yet. Be the first to predict.', 'empty')]));
  if (session) {
    myPredictions = (await api(`${API}/predictions`)).predictions;
    if (snapshot) renderPrediction();
  }
}

// ---------- snapshot + live socket ----------
let refreshing = false, again = false;
async function refresh() {
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    snapshot = await api(API);
    store.set('snapshot', snapshot); // lets the scorecard open offline
    if (!balls.length) balls = snapshot.recent;
    lastSeq = Math.max(lastSeq, balls.at(-1)?.seq ?? 0);
    renderScore(); renderFeed(); renderCard(); renderPrediction(); renderSummary(snapshot.previousSummary);
  } finally {
    refreshing = false;
    if (again) { again = false; refresh().catch(() => {}); }
  }
}

function onMessage(msg) {
  if (msg.type === 'ball') {
    if (msg.seq <= lastSeq) return; // already have it
    lastSeq = msg.seq;
    const prev = balls.at(-1);
    balls.push(msg);
    if (balls.length > 200) balls = balls.slice(-120);
    renderScore(); renderFeed();
    if (msg.wicket) alertWicket(msg);
    if (msg.wicket || msg.runs >= 4) $('announce').textContent = `${msg.commentary} Score ${msg.score.runs} for ${msg.score.wickets}.`;
    if (!prev || prev.over !== msg.over || msg.inningsEnd || !$('card').hidden || !$('predict').hidden) refresh().catch(() => {});
  } else if (msg.type === 'commentary') {
    const ball = balls.find((b) => b.seq === msg.seq);
    if (ball) { ball.commentary = msg.commentary; ball.ai = true; renderFeed(); }
  } else if (msg.type === 'chat') addMessage(msg);
  else if (msg.type === 'leaderboard') loadLeaderboard().catch(() => {});
  else if (msg.type === 'summary') renderSummary(msg);
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws?matchId=demo${lastSeq ? `&since=${lastSeq}` : ''}`);
  ws.onopen = () => {
    retry = 0;
    $('status').textContent = '● Live';
    refresh().catch(() => {});
    loadChat().catch(() => {});
  };
  ws.onmessage = (event) => onMessage(JSON.parse(event.data));
  ws.onclose = () => {
    $('status').textContent = navigator.onLine ? 'Reconnecting…' : 'Offline';
    // backoff with jitter, so thousands of fans do not all return in the same instant
    setTimeout(connect, Math.min(10000, 500 * 2 ** retry++) * (0.5 + Math.random()));
  };
}

// ---------- chat and ask ----------
function addMessage(m) {
  if ($('messages').querySelector(`[data-id="${m.id}"]`)) return;
  $('messages').querySelector('.empty')?.remove();
  const li = el('li');
  li.dataset.id = m.id;
  li.append(el('strong', `${m.name}: `), el('span', m.text));
  $('messages').append(li);
  while ($('messages').children.length > 80) $('messages').firstChild.remove();
}

async function loadChat() {
  const { messages } = await api(`${API}/chat`);
  if (!messages.length) $('messages').replaceChildren(el('li', 'No messages yet. Say hello.', 'empty'));
  messages.forEach(addMessage);
}

function needLogin() {
  if (session) return false;
  openAuth();
  return true;
}

$('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (needLogin()) return;
  $('chat-msg').textContent = '';
  try {
    await api(`${API}/chat`, { text: $('chat-text').value });
    $('chat-text').value = '';
  } catch (err) { $('chat-msg').textContent = err.message; }
});

$('ask-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (needLogin()) return;
  const question = $('ask-text').value;
  const li = el('li');
  const reply = el('div', 'Checking the data…', 'empty');
  li.append(el('strong', question), reply);
  $('answers').prepend(li);
  $('ask-text').value = '';
  try {
    reply.textContent = (await api(`${API}/ask`, { question })).answer;
    reply.className = '';
  } catch (err) { reply.textContent = err.message; reply.className = 'error'; }
});

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $('mic').hidden = false;
  $('mic').addEventListener('click', () => {
    const rec = new Recognition();
    rec.lang = 'en-IN';
    let heard = ''; // some browsers report half-finished phrases, so keep only the last one
    rec.onresult = (e) => { heard = e.results[e.results.length - 1][0].transcript; };
    rec.onerror = () => { $('ask-text').placeholder = 'Could not hear you. Type your question.'; };
    rec.onend = () => {
      $('mic').disabled = false;
      if (!heard) return;
      $('ask-text').value = heard;
      $('ask-form').requestSubmit(); // once, after listening has finished
    };
    $('mic').disabled = true;
    rec.start();
  });
}

// ---------- predictions ----------
for (const button of document.querySelectorAll('[data-bucket]')) {
  button.addEventListener('click', async () => {
    if (needLogin() || !snapshot) return;
    const { innings, over } = snapshot.prediction;
    try {
      await api(`${API}/predictions`, { innings, over, bucket: button.dataset.bucket });
      $('predict-msg').textContent = `Locked in: ${button.dataset.bucket} for over ${over}.`;
    } catch (err) { $('predict-msg').textContent = err.message; }
    await refresh();
    await loadLeaderboard();
  });
}

// ---------- tabs (arrow keys move between them) ----------
const tabs = [...document.querySelectorAll('[role=tab]')];
function selectTab(tab) {
  for (const t of tabs) {
    const active = t === tab;
    t.setAttribute('aria-selected', String(active));
    t.tabIndex = active ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !active;
  }
  if (tab.id === 'tab-predict') loadLeaderboard().catch((err) => { $('predict-msg').textContent = err.message; });
  if (tab.id === 'tab-card' || tab.id === 'tab-predict') refresh().catch(() => {});
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    next.focus(); selectTab(next);
  });
});

// ---------- auth ----------
let signingUp = false;
function setSession(value) {
  session = value;
  store.set('session', value);
  $('answers').replaceChildren();
  $('chat-text').value = $('chat-msg').textContent = $('predict-msg').textContent = '';
  myPredictions = [];
  $('auth-open').textContent = session ? `Log out (${session.user.name})` : 'Log in';
  if (snapshot) renderPrediction();
}
function setMode(signup) {
  signingUp = signup;
  $('auth-title').textContent = $('auth-submit').textContent = signup ? 'Sign up' : 'Log in';
  $('auth-switch').textContent = signup ? 'Have an account? Log in' : 'New here? Sign up';
  $('name-row').hidden = !signup;
  $('auth-msg').textContent = '';
}
function openAuth() { setMode(false); $('auth').showModal(); }
$('auth-open').addEventListener('click', () => (session ? setSession(null) : openAuth()));
$('auth-switch').addEventListener('click', () => setMode(!signingUp));
$('auth-close').addEventListener('click', () => $('auth').close());
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = Object.fromEntries(new FormData(e.target));
  $('auth-submit').disabled = true;
  try {
    setSession(await api(`/api/auth/${signingUp ? 'signup' : 'login'}`, form));
    $('auth').close();
    e.target.reset();
    loadLeaderboard().catch(() => {});
  } catch (err) { $('auth-msg').textContent = err.message; }
  $('auth-submit').disabled = false;
});

// ---------- wicket alerts + offline ----------
const registration = 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js').catch(() => null) : null;

async function alertWicket(b) {
  if (window.Notification?.permission !== 'granted') return;
  const sw = await registration;
  sw?.showNotification('Wicket!', { body: `${b.wicket.player} ${b.wicket.type}. ${b.score.runs}/${b.score.wickets}`, tag: 'wicket', icon: '/icon.svg' });
}
if (!window.Notification || Notification.permission === 'granted') $('notify').hidden = true;
$('notify').addEventListener('click', async () => {
  const result = await Notification.requestPermission();
  $('notify').textContent = result === 'granted' ? 'Wicket alerts on' : 'Alerts blocked in browser settings';
});

// ---------- start ----------
setSession(session);
const cached = store.get('snapshot');
if (cached) { snapshot = cached; balls = cached.recent; renderScore(); renderFeed(); renderCard(); renderPrediction(); }
refresh()
  .catch((err) => { if (!cached) $('team').textContent = err.message; else $('status').textContent = 'Offline: showing last scorecard'; })
  .finally(() => {
    // a cached score may be old: start the socket from the freshest ball we have
    if (snapshot) { balls = snapshot.recent; lastSeq = balls.at(-1)?.seq ?? 0; }
    connect();
  });
