# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions with a leaderboard, moderated fan chat and "Ask the match". A simulator keeps match `demo` live forever.

No npm dependencies. Needs Node 22.13 or newer.

## Run it

```bash
cp .env.example .env              # optional: add an LLM key
node --env-file=.env server/index.js
# or, with built-in defaults:
npm start
```

Open http://localhost:3000.

```bash
npm test                                   # unit and contract tests
npm run load -- https://your-live-url 50   # 50-client realtime check (20 seconds)
```

## Test logins (demo data only)

| Role | Email | Password |
|---|---|---|
| Fan | fan@krikbuzz.test | fan12345 |
| Admin | admin@krikbuzz.test | admin12345 |

Override with `FAN_*` and `ADMIN_*` environment variables.

## API

| Method and path | Auth | Notes |
|---|---|---|
| `GET /api/health` | - | `{"status":"ok"}` |
| `POST /api/auth/signup`, `/login` | - | returns `{token, user}` |
| `GET /api/matches`, `/api/matches/:id` | - | list, full snapshot |
| `GET /api/matches/:id/balls?since=<seq>` | - | every ball after `seq` |
| `WS /ws?matchId=demo&since=<seq>` | - | replay, then live |
| `POST /api/matches/:id/predictions` | fan | `{innings, over, bucket}`; over is 1 to 20; 409 if locked or repeated |
| `GET /api/matches/:id/leaderboard` | - | |
| `POST /api/matches/:id/chat` | fan | 429 over 5 per 10 s, 422 if abusive |
| `POST /api/matches/:id/ask` | fan | `{question}` returns `{answer}` |
| `POST /api/matches/:id/simulate` | admin | `{balls: 1..120}` |

## Feature status

| Item | Status |
|---|---|
| M1 auth and roles | Done |
| M2 sequenced balls and scorecard | Done |
| M3 WebSocket fan-out and replay | Done |
| M4 predictions and leaderboard | Done |
| M5 chat, rate limit, moderation | Done. LLM check needs a key; a word list always runs |
| M6 commentary and Ask | Done. Every ball has an instant data-built line; an LLM rewrites lines while fans are watching and quota remains |
| M7 responsive UI, states, accessibility basics | Done |
| G1 Redis pub/sub across 2 instances | Not done |
| G2 innings summary | Partial: 3 highlights computed from data, not LLM-written |
| Bonus: offline scorecard (PWA) | Done |
| Bonus: voice "Ask the match" | Done (browsers with speech recognition) |
| Bonus: wicket notifications | Partial: shown while the app is open or in a background tab; no server Web Push |

## Realtime check

27 Dec, live site: 50/50 clients connected, 5/5 balls reached everyone, worst spread 632 ms.

## Known limits

- Storage is a SQLite file. On a host without a persistent disk, a redeploy or restart clears accounts, predictions and chat. The demo logins are recreated at startup.
- One server instance only.

## AI usage log

| Where | How AI was used |
|---|---|
| Design, server, web client, tests, docs | Generated with Claude (Anthropic) from the problem statement, 26 Dec 2026 |
| In the product | An LLM (Gemini, Groq as backup) for commentary, moderation and classifying Ask questions |
| Where AI is deliberately not used | Scores, statistics, prediction scoring and Ask answers are computed by code |
| My testing | I tested the live site, ran the 50-client check, and found repeated mic questions and old questions showing after switching accounts. Claude wrote the fixes and I uploaded them |
