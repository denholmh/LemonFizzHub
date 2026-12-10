# Roster engine

Drafts shop rosters with Google OR-Tools' CP-SAT solver. The API sends it a self-contained problem
(one shop's open days, who can work when, the shifts they already have, and each business's fair
share of the hours) and gets back shifts, people, gaps it couldn't cover and each business's hours.
It has no database access and no secrets, and runs on the stack's private network only.

Design: [docs/04-rostering-and-ai.md](../../docs/04-rostering-and-ai.md).

## Its API

- `POST /solve` takes the problem as JSON. Sent with `Accept: application/x-ndjson`, it streams one
  JSON object a line: `progress` about once a second (seconds so far, drafts found, minutes the best
  draft leaves unfilled), `waiting` while other drafts have the solver, then one `result` or
  `error`. Otherwise it answers with the result alone. If it can't write a line (the API went away),
  it stops.
- `POST /stop` with `{"id": runId}` stops the streaming solve whose problem had that `runId`. The
  result is the best draft so far with `"stopped": true` (status `failed` if none was found yet).
- `GET /healthz`.

## Run it

```bash
pip install -r requirements.txt
```

```bash
python3 -m engine.server
```

It listens on port 8000 (`PORT`), which is the API's default `ENGINE_URL`. `pnpm services:up` also
starts it in Docker.

## Test it

```bash
python3 -m unittest discover -s tests -t .
```

The API's tests (`pnpm test`) start the engine with `python3` too, and skip the automatic-draft tests
when OR-Tools isn't installed (except in CI). `ENGINE_PYTHON` picks another interpreter, for example
a virtualenv's.

## Settings

| Variable                   | Default                       | Does                                                                    |
| -------------------------- | ----------------------------- | ----------------------------------------------------------------------- |
| `PORT`, `HOST`             | 8000, 0.0.0.0                 | Where it listens                                                        |
| `ENGINE_CONCURRENT_SOLVES` | 2                             | Drafts worked on at once; others wait                                   |
| `ENGINE_WORKERS`           | 8, or the CPU count if higher | Solver strategies run side by side; fewer than 8 gives less even shares |
| `LOG_LEVEL`                | INFO                          | Python logging level                                                    |
