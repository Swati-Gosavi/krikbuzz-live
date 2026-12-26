const env = process.env;

const provider = (prefix) =>
  env[`${prefix}_KEY`]
    ? { url: env[`${prefix}_URL`], key: env[`${prefix}_KEY`], model: env[`${prefix}_MODEL`] }
    : null;

export const config = {
  port: Number(env.PORT || 3000),
  jwtSecret: env.JWT_SECRET || 'dev-only-secret',
  dbPath: env.DB_PATH || 'data/krikbuzz.db',
  ballMs: Math.min(Number(env.BALL_MS || 2500), 2900),
  admin: { email: env.ADMIN_EMAIL || 'admin@krikbuzz.test', password: env.ADMIN_PASSWORD || 'admin12345' },
  fan: { email: env.FAN_EMAIL || 'fan@krikbuzz.test', password: env.FAN_PASSWORD || 'fan12345' },
  llm: [provider('LLM'), provider('LLM2')].filter((p) => p && p.url && p.model),
  commentaryDailyLimit: Number(env.COMMENTARY_DAILY_LIMIT || 300),
};

if (env.NODE_ENV === 'production' && !env.JWT_SECRET) throw new Error('JWT_SECRET is required in production');
