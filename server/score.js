// Pure cricket rules. No I/O, so it is easy to test.
export const BUCKETS = ['0-5', '6-10', '11+'];

export const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

/** 10 for the right bucket, 3 for the bucket next to it, otherwise 0. */
export function scorePrediction(bucket, runs) {
  const distance = Math.abs(BUCKETS.indexOf(bucket) - BUCKETS.indexOf(bucketFor(runs)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

export const isLegal = (ball) => ball.extraType !== 'wide' && ball.extraType !== 'noball';

export const formatOvers = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

/** Totals for one innings, derived only from its deliveries. */
export function totals(balls) {
  let runs = 0, wickets = 0, legal = 0;
  for (const b of balls) {
    runs += b.runs + b.extras;
    if (b.wicket) wickets++;
    if (isLegal(b)) legal++;
  }
  return { runs, wickets, legal, overs: formatOvers(legal), runRate: legal ? Number(((runs * 6) / legal).toFixed(2)) : 0 };
}

export function scorecard(balls) {
  const batters = new Map(), bowlers = new Map();
  const bat = (name) => batters.get(name) || batters.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false }).get(name);
  const bowl = (name) => bowlers.get(name) || bowlers.set(name, { name, legal: 0, runs: 0, wickets: 0 }).get(name);
  for (const b of balls) {
    const s = bat(b.striker);
    bat(b.nonStriker);
    s.runs += b.runs;
    if (b.extraType !== 'wide') s.balls++;
    if (b.runs === 4) s.fours++;
    if (b.runs === 6) s.sixes++;
    const w = bowl(b.bowler);
    if (isLegal(b)) w.legal++;
    // byes and leg byes are not charged to the bowler
    w.runs += b.runs + (['wide', 'noball'].includes(b.extraType) ? b.extras : 0);
    if (b.wicket) {
      bat(b.wicket.player).out = true;
      if (b.wicket.type !== 'run out') w.wickets++;
    }
  }
  return {
    ...totals(balls),
    extras: balls.reduce((sum, b) => sum + b.extras, 0),
    batting: [...batters.values()],
    bowling: [...bowlers.values()].map((w) => ({ name: w.name, overs: formatOvers(w.legal), runs: w.runs, wickets: w.wickets })),
  };
}
