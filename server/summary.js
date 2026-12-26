// End-of-innings summary. Highlights are computed; nothing here is invented.
import { scorecard } from './score.js';

export function inningsSummary(balls) {
  const card = scorecard(balls);
  const last = balls.at(-1);
  const bat = [...card.batting].sort((a, b) => b.runs - a.runs)[0];
  const bowl = [...card.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const overs = new Map();
  for (const b of balls) overs.set(b.over, (overs.get(b.over) || 0) + b.runs + b.extras);
  const [bigOver, bigRuns] = [...overs].sort((a, b) => b[1] - a[1])[0];
  return {
    innings: last.innings,
    headline: `${last.battingTeam} finish ${card.runs}/${card.wickets} in ${card.overs} overs`,
    highlights: [
      `${bat.name} top-scored with ${bat.runs} off ${bat.balls}`,
      `${bowl.name} returned ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs`,
      `Biggest over: number ${bigOver}, ${bigRuns} runs`,
    ],
  };
}
