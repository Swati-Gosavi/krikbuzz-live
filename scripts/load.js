// Realtime check against any deployment: node scripts/load.js https://your-app.example.com 50
const [target = 'http://localhost:3000', count = '50'] = process.argv.slice(2);
const url = `${target.replace(/^http/, 'ws').replace(/\/$/, '')}/ws?matchId=demo`;
const arrivals = new Map(); // seq -> arrival times
let open = 0;

const sockets = Array.from({ length: Number(count) }, () => {
  const ws = new WebSocket(url);
  ws.onopen = () => open++;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'ball') arrivals.set(m.seq, [...(arrivals.get(m.seq) || []), Date.now()]);
  };
  return ws;
});

setTimeout(() => {
  const balls = [...arrivals.values()].slice(1, -1); // ignore balls in flight at the edges
  const complete = balls.filter((t) => t.length === Number(count));
  const spread = Math.max(0, ...complete.map((t) => Math.max(...t) - Math.min(...t)));
  console.log(`${open}/${count} connected, ${complete.length}/${balls.length} balls reached everyone, worst spread ${spread} ms`);
  sockets.forEach((s) => s.close());
  process.exit(open === Number(count) && balls.length && complete.length === balls.length ? 0 : 1);
}, 20000);
