# Architecture

```mermaid
flowchart LR
  SIM[Simulator, every 2.5 s] --> M[Match service]
  M -->|1. store with seq| DB[(SQLite)]
  M -->|2. broadcast| HUB[WebSocket hub]
  HUB --> F[Fans, mobile web]
  M -.->|3. queue, not awaited| C[Commentary batcher]
  C -.-> LLM[LLM providers with failover]
  C -.->|rewritten line| HUB
  F -->|REST| API[HTTP API] --> DB
  API --> M
  API -.->|moderation, intent| LLM
```

One Node process. No framework and no dependencies.

## Data model

| Table | Columns | Key rule |
|---|---|---|
| users | email, name, password_hash, role | unique email; role is never taken from signup input |
| balls | match_id, seq, game, innings, data (JSON) | primary key (match_id, seq) |
| predictions | user_id, match_id, game, innings, over, bucket, runs, points | unique (user, match, game, innings, over) |
| chat | match_id, user_id, text, ts | |

`seq` only ever increases, even as the demo loops. `game` counts the loops, so predictions from one loop never collide with the next. The scorecard is always derived from balls, so it cannot drift from the feed.

## How a reconnecting fan catches up

The client remembers the last `seq` it saw and reconnects with `?since=`. In one synchronous block the server reads later balls, writes them to the socket, then adds the socket to the live room. Node runs that block without interruption, so no ball can be skipped or arrive out of order. The client also ignores any `seq` it already has. Reconnects use exponential backoff with jitter.

## How the AI is kept from inventing stats

- **Ask:** code maps the question to a fixed intent and computes the answer. If rules do not match, the LLM may only pick an intent name (and a player from the squad list). Its text is never shown. Anything else is refused.
- **Commentary:** the LLM sees only ball data. Its line is rejected if it contains an unsupported number or a false "four", "six" or "out". This check is a filter, not a proof: invented colour without numbers could pass.
- **Moderation:** the fan's message is passed as data, and only the word BLOCK has any effect. If the LLM is down, the word list still applies and other messages are allowed.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| SQLite (`node:sqlite`) | no service to run, synchronous reads make replay simple | one instance; needs a persistent disk |
| Own WebSocket server | small need (server to client), no dependency | less battle-tested than `ws`; no compression |
| Commentary batched every 12 s | free LLM tiers have small daily limits | AI line replaces the instant line a little later |
| Rate limits in memory | simple | reset on restart, not shared between instances |
| 50 games of history kept | bounded database | very old `since` values return only retained balls |

## What breaks first at 100,000 fans

1. **Fan-out on one process.** 100,000 socket writes per ball on one core, plus memory and open-file limits. Fix: many stateless hub instances behind a load balancer, with one simulator publishing to Redis pub/sub.
2. **Snapshot requests.** Every client refetches the match at each over and when Scorecard or Predict is open. Fix: cache the snapshot in memory and serve it through a CDN.
3. **Reconnect storms.** Replay queries hit the database together. Fix: keep the last few hundred balls in memory.
4. **SQLite writes** for predictions and chat. Fix: Postgres.
5. **LLM limits** on chat moderation. Fix: paid tier, a queue, and caching verdicts. Commentary cost does not grow with fans: one call serves everyone.
