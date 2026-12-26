// Every ball gets an instant line built from its data. An LLM rewrites lines in batches afterwards.
import { parseJson } from './llm.js';

export function templateLine(b) {
  const who = `${b.bowler} to ${b.striker}`;
  if (b.wicket) return `${who}, OUT! ${b.wicket.player} is ${b.wicket.type}.`;
  if (b.extraType === 'wide') return `${who}, wide. One extra to ${b.battingTeam}.`;
  if (b.extraType === 'noball') return `${who}, no-ball. An extra run and it has to be bowled again.`;
  if (b.runs === 6) return `${who}, SIX! That has gone all the way.`;
  if (b.runs === 4) return `${who}, FOUR! Finds the boundary.`;
  if (b.runs === 0) return `${who}, no run.`;
  return `${who}, ${b.runs} run${b.runs > 1 ? 's' : ''}.`;
}

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** Reject a generated line that states a number or event the ball data does not support. */
export function isGrounded(line, b) {
  if (typeof line !== 'string' || !line.trim() || line.length > 180) return false;
  const text = line.toLowerCase();
  const allowed = new Set([b.runs, b.extras, b.runs + b.extras, b.over, b.ball, b.score.runs, b.score.wickets]);
  const numbers = (text.match(/\d+/g) || []).map(Number);
  if (numbers.some((n) => !allowed.has(n))) return false;
  for (const [word, n] of Object.entries(WORDS))
    if (new RegExp(`\\b${word}\\b`).test(text) && !allowed.has(n)) return false;
  if (!b.wicket && /\b(out|wicket|bowled him|caught|lbw)\b/.test(text)) return false;
  if (b.runs !== 6 && /\bsix\b|\bmaximum\b/.test(text)) return false;
  if (b.runs !== 4 && /\bfour\b|\bboundary\b/.test(text)) return false;
  return text.includes(b.striker.split(' ').at(-1).toLowerCase()) || text.includes(b.bowler.split(' ').at(-1).toLowerCase());
}

const SYSTEM = `You write cricket commentary. For each delivery in the JSON array write ONE lively line under 20 words.
Use only the facts given. Never add statistics, shot names, field positions or numbers that are not in the data.
Mention the striker or bowler by name. Reply with only a JSON array of {"seq": number, "line": string}.`;

export function createCommentator({ llm, dailyLimit, onLine, hasAudience, batchMs = 12000 }) {
  let queue = [], used = 0, day = '', busy = false;

  async function flush() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = 0; }
    if (busy || !queue.length || used >= dailyLimit) return;
    const batch = queue.splice(0, 8);
    busy = true;
    used++;
    try {
      const facts = batch.map((b) => ({
        seq: b.seq, striker: b.striker, bowler: b.bowler, runs: b.runs, extra: b.extraType, wicket: b.wicket,
      }));
      const reply = parseJson(await llm.complete(SYSTEM, JSON.stringify(facts), { timeoutMs: 8000, maxTokens: 900 }));
      for (const item of Array.isArray(reply) ? reply : []) {
        const ball = batch.find((b) => b.seq === item.seq);
        if (ball && isGrounded(item.line, ball)) onLine(ball, item.line.trim());
      }
    } finally {
      busy = false;
    }
  }

  const timer = llm.enabled ? setInterval(() => flush().catch((e) => console.warn(e.message)), batchMs) : null;
  timer?.unref();

  return {
    // Never awaited by the live feed. No audience means no LLM spend.
    add(ball) {
      if (!llm.enabled || !hasAudience(ball.matchId)) return;
      queue.push(ball);
      if (queue.length > 8) queue = queue.slice(-8); // prefer fresh balls over old ones
    },
    flush,
    stop: () => clearInterval(timer),
  };
}
