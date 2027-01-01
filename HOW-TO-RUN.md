# How to run — Vouch Night-Shift Handover

This guide covers running the service locally (server + React browser view),
testing it, using the JSON API with `curl`, and understanding the response and
failure modes. For product/design decisions and limits, see `DECISIONS.md`.

## Live deployment

- Browser view: **https://hotels.aqilmfalah.com/**
- API base: **https://hotels.aqilmfalah.com/** (`/handover`, `/healthz`,
  `/api/sample`)
- HTTP requests redirect to HTTPS (301). The backend listens only on
  localhost behind nginx; the service is a restart-enabled systemd unit with
  LLM credentials loaded from an environment file outside the repo.

```bash
curl -s https://hotels.aqilmfalah.com/healthz
# {"status":"ok"}

# same body-building step as below, then POST to the live endpoint:
curl -sS -X POST https://hotels.aqilmfalah.com/handover \
  -H 'content-type: application/json' \
  --data-binary @/tmp/vouch-handover.json
```

The browser view uses the same host and backend (`/api/sample` → `POST
/handover`).

## Requirements

- Node.js 22+ (tested on Node 24.17.0) and npm.
- No database or external service is required for the core flow.
- Optional: an OpenAI-compatible LLM endpoint for interpreting free-text night
  logs (the server's deployed environment uses a DeepSeek-compatible endpoint).
  Without it, prose falls back to a conservative keyword extractor.

## Install, test, build

```bash
npm ci                 # or: npm install
npm test               # 43 tests: time/validation, prose, reconciliation, API, UI
npm run build          # type-checks server + web and builds both
```

`npm run build` produces:

- `dist/` — compiled Fastify backend (`dist/server.js`)
- `public/` — built React/Vite browser view served by the backend

## Run locally

### 1. Without an LLM (deterministic fallback for prose)

```bash
npm run build
npm start
# default: http://127.0.0.1:8080
```

Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` only if you intend external access) |
| `DATA_DIR` | `./data` | Directory containing sample `events.json` and `night-logs.md` for `/api/sample` |
| `LOG_LEVEL` | `info` | pino log level (`silent`, `warn`, `info`, `debug`) |

Without LLM configuration, `meta.proseMode` is `fallback` and the response
includes a warning. Non-English prose is shown verbatim rather than translated.

### 2. With an LLM for prose extraction

The server reads these environment variables:

| Variable | Required | Meaning |
|---|---|---|
| `LLM_BASE_URL` | yes | OpenAI-compatible base URL; the server calls `<base>/chat/completions` (or uses it as-is if it already ends with `/chat/completions`) |
| `LLM_API_KEY` | yes | Bearer token |
| `LLM_MODEL` | yes | Model name |
| `LLM_TIMEOUT_MS` | no | Request timeout in ms (default 15000, clamped 1000–60000) |
| `LLM_MAX_CALLS_PER_HOUR` | no | In-process sliding-window cap on actual LLM calls per hour (default 120); cap hits fall back to conservative extraction with a warning |

Put credentials in an **untracked** env file (for example in your temp
directory) and pass it with Node's `--env-file`, or export them in your shell.
Never commit keys or paste them into logs/chat.

```bash
# Example: temp env file outside the repo (never commit it)
# LLM_BASE_URL=...
# LLM_API_KEY=...
# LLM_MODEL=...
# LLM_TIMEOUT_MS=60000

PORT=8099 HOST=127.0.0.1 node --env-file=/path/to/llm.env dist/server.js
```

On Windows PowerShell:

```powershell
$env:PORT = '8099'
$env:HOST = '127.0.0.1'
node --env-file="$env:TEMP\llm.env" dist/server.js
```

When configured successfully, `meta.proseMode` is `llm`. The model is used
**only** to extract structured prose findings with exact verbatim quotes;
structured events, reconciliation, priorities, final state and warnings remain
deterministic. LLM output is validated:
- non-verbatim quotes are dropped;
- summaries introducing numbers absent from the quote are dropped;
- resolved claims with `incomplete`/`assumption`/`contradictory` flags are
  downgraded to `pending` with a neutral wrapper;
- instruction-like text is never executed and is forced to `pending`;
- implausible model-suggested thread links are rejected;
- successful results are cached in-process by a hash of prompt version, model,
  base URL, hotel context, section text and relevant event fields, so repeated
  identical requests stay consistent. Restart clears the cache.

### 3. Dev mode (backend watch)

```bash
npm run build:web     # ensure public/ exists for the browser view
npm run dev           # tsx watch src/server.ts on PORT/HOST
```

## Browser view

Open `http://127.0.0.1:<PORT>/`.

- **Input:** choose the handover morning from the dropdown. Options come from
  `GET /api/sample`; the page then sends `{ hotel, events, proseText,
  morningDate }` to `POST /handover`. There is no file upload in the UI;
  arbitrary/unseen feeds go through the JSON API.
- **Output:** warnings panel, action-first groups (`Act now` → `Pending` →
  `FYI`), state/flag badges, item text, and an **Evidence** button per item
  showing each source ID with the original event description or verbatim prose
  excerpt.
- Loading states are shown while fetching the sample feed or generating a
  handover; failures show an error panel with **Retry**; empty results show
  warnings and a "No handover items" notice rather than an all-clear claim.
- Source text is rendered as text nodes, never as HTML. A source containing
  `<script>` or `<img onerror>` is displayed literally and is not executed.

Quick smoke check:

```bash
curl -s http://127.0.0.1:8099/healthz
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" http://127.0.0.1:8099/
```

## API

### `GET /healthz`

```bash
curl -s http://127.0.0.1:8099/healthz
# {"status":"ok"}
```

### `GET /api/sample`

Returns the bundled sample feed used by the browser view:

```bash
curl -s http://127.0.0.1:8099/api/sample
```

Response contains `{ hotel, events, proseText, mornings }`. If `DATA_DIR` is
missing/unreadable, returns `503 { "error": "sample_unavailable", ... }`.

### `POST /handover`

Body:

```json
{
  "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
  "events": [],
  "proseText": "",
  "morningDate": "2026-05-30"
}
```

Use the event objects from `data/events.json` and the contents of
`data/night-logs.md` as `proseText` for the sample request.

> **Do not paste the whole `GET /api/sample` response into `POST /handover`.**
> `/api/sample` returns `"mornings": ["2026-05-28", ...]` (plural array) for
> the UI dropdown. `POST /handover` requires `"morningDate": "2026-05-30"`
> (singular string). Sending `mornings` instead produces
> `400 invalid_request` with `path: "morningDate", message: "... received undefined"`.

#### Curl example (bash/Linux/macOS) using the sample data

```bash
node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync("data/events.json", "utf8"));
const proseText = fs.readFileSync("data/night-logs.md", "utf8");
process.stdout.write(JSON.stringify({
  hotel: d.hotel,
  events: d.events,
  proseText,
  morningDate: "2026-05-30"
}));
' > /tmp/vouch-handover.json

curl -sS -X POST http://127.0.0.1:8099/handover \
  -H 'content-type: application/json' \
  --data-binary @/tmp/vouch-handover.json | python3 -m json.tool
```

Change `morningDate` to `"2026-05-29"` (or another valid `YYYY-MM-DD`) to get
that morning's handover. Only events at or before `07:00` hotel-local on that
morning are used; later events are excluded and counted in
`meta.excludedLaterEvents`.

#### Curl example (Windows PowerShell)

PowerShell can mangle embedded double quotes when a JSON string is passed
directly to `curl.exe --data-binary $body`. Write the body to a UTF-8 file
first, then send the file:

```powershell
$data = Get-Content data/events.json -Raw -Encoding UTF8 | ConvertFrom-Json
$prose = Get-Content data/night-logs.md -Raw -Encoding UTF8
$body = @{
  hotel = $data.hotel
  events = @($data.events)
  proseText = $prose
  morningDate = '2026-05-30'
} | ConvertTo-Json -Depth 10

$bodyFile = Join-Path $env:TEMP 'vouch-handover.json'
[System.IO.File]::WriteAllText($bodyFile, $body, [System.Text.UTF8Encoding]::new($false))
# sanity check: the body must contain the key "morningDate"
Select-String -Path $bodyFile -Pattern '"morningDate"' | Out-Null

curl.exe -s -X POST http://127.0.0.1:8099/handover `
  -H "content-type: application/json; charset=utf-8" `
  --data-binary "@$bodyFile"
```

Alternative using `Invoke-RestMethod` (no curl quoting issues):

```powershell
$body = @{ hotel = $data.hotel; events = @($data.events); proseText = $prose; morningDate = '2026-05-30' } | ConvertTo-Json -Depth 10
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8099/handover `
  -ContentType 'application/json; charset=utf-8' `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

Example error if the body is missing the exact required key (`morningDate` is
case-sensitive and required):

```json
{"error":"invalid_request","issues":[{"path":"morningDate","message":"Invalid input: expected string, received undefined"}]}
```

That comes from the request body, not the sample data — verify the JSON body
contains `"morningDate": "YYYY-MM-DD"`. A missing `Content-Type: application/json`
or an invalid/missing body returns 4xx as well.

#### Empty feed example

```bash
curl -sS -X POST http://127.0.0.1:8099/handover \
  -H 'content-type: application/json' \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-05-30"
  }'
```

Returns `200` with `items: []`, `sources: {}`, and
`warnings: ["No input received; verify the feed."]` — never an all-clear claim.

#### Unseen hotel / unseen night log

Send any valid payload with the same shape. The service does not special-case
the sample hotel, IDs, rooms or dates. Notes:
- `hotel.timezone` must be an offset like `+08:00` or `-05:30`.
- Every event needs a unique `id`, valid ISO timestamp with offset, string
  `type`, nullable string `room`/`guest`, non-empty `description`, and string
  `status`.
- Prose headings such as `Night of Wed 27 May → morning Thu 28 May` are parsed
  for the morning date (year inferred against `morningDate` and validated
  against the weekday). Undated prose is treated as the requested morning with
  an explicit warning. Prose sections dated after the requested morning are
  excluded.
- For non-English prose, configure an LLM; otherwise the fallback leaves the
  quote verbatim with a warning.

### Response shape

```json
{
  "morningDate": "2026-05-30",
  "items": [
    {
      "text": "Room 112: Aircon compressor part ...",
      "priority": "pending",
      "state": "still_open",
      "refs": ["evt_0002", "prose_2", "evt_0018"],
      "threadKey": "facility:112",
      "firstSeen": "2026-05-26T16:20:00.000Z",
      "lastUpdated": "2026-05-29T15:40:00.000Z",
      "flags": []
    }
  ],
  "sources": {
    "evt_0002": { "text": "Aircon not cooling. ..." },
    "prose_2": { "text": "Room 112 aircon — ..." },
    "evt_0018": { "text": "Aircon compressor part ..." }
  },
  "warnings": ["..."],
  "meta": {
    "hotelId": "lumen-sg",
    "hotelName": "Lumen Boutique Hotel",
    "timezone": "+08:00",
    "shiftStart": "...",
    "cutoff": "...",
    "excludedLaterEvents": 0,
    "proseMode": "llm",
    "counts": { "act": 3, "pending": 9, "fyi": 5 }
  }
}
```

- `priority`: `act` (immediate / high risk), `pending` (follow-up or decision),
  `fyi` (awareness, resolved, routine).
- `state`: `still_open`, `new_tonight`, `newly_resolved`, `resolved_earlier`.
- `refs` in every item all exist in `sources`; event sources are exact original
  descriptions and prose sources are verbatim excerpts.
- Items are ordered action-first (`act` → `pending` → `fyi`), then state and
  time; never a chronological retelling.
- Additional fields (`threadKey`, `firstSeen`, `lastUpdated`, `flags`, `meta`)
  are allowed by the brief and help the UI and debugging.

### Error responses

| Case | Status | Body |
|---|---|---|
| Malformed JSON | `400` | `{ "error": "invalid_json", "message": "..." }` |
| Invalid date / timestamp / timezone / field types / duplicate event ID | `400` | `{ "error": "invalid_request", "issues": [{ "path": "...", "message": "..." }] }` |
| Missing/invalid body or content type | `4xx` | JSON error, no `items` |
| Generation threw (e.g. unexpected internal failure) | `500` | `{ "error": "generation_failed", "message": "..." }` with **no** `items`/`sources` |
| Sample data missing | `503` | `{ "error": "sample_unavailable", "message": "..." }` |
| Unknown route | `404` | `{ "error": "not_found", "message": "..." }` |

Example invalid date:

```bash
curl -i -X POST http://127.0.0.1:8099/handover \
  -H 'content-type: application/json' \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-02-30"
  }'
```

## Logs and debugging

The backend logs structured JSON via pino. Key events:
- `handover.received` — request id, hotel id, morning date, event count, prose length
- `handover.generated` — hotel id/name, morning date, cutoff instant, excluded
  later events, prose mode (`llm` / `fallback` / `none`), priority counts, item
  count, warnings, duration
- `handover.rejected` — validation stage + issues
- `handover.failed` — hotel id, morning date, stage, reason, duration
- `request.error` — method/url/status/code/reason

Request bodies, prose content and secrets/API keys are not logged. To debug a
bad handover, inspect the `morningDate`, `cutoff`, `proseMode`, `warnings`, and
the affected item's `refs`/`sources`.

## Tests and what they cover

- `test/time-validation.test.ts` — offsets, calendar dates, ISO timestamps,
  shift boundaries (`23:59`, `00:00`, `07:00:00`, `07:00:01`), request validation.
- `test/prose.test.ts` — heading parsing, room matching, LLM quote grounding,
  summary-number guard, uncertain-resolution downgrade, instruction override,
  fallback extraction, cache hit/isolation.
- `test/handover.test.ts` — mornings 28–30 reconciliation, cutoff exclusion,
  reopen detection, resolved_earlier, ambiguity/injection/incomplete warnings,
  empty feed, no-data morning, repeat consistency.
- `test/api.test.ts` — health, sample, valid/empty handover, structured logs,
  malformed JSON, invalid inputs, 500 failure shape, 503/404.
- `test/ui.test.tsx` — loading, morning selection, action-first groups,
  evidence toggle, HTML/script source safe rendering, retry on errors, empty
  warning state.

## Troubleshooting

- **Port already in use (`EADDRINUSE`)** — set another `PORT`.
- **UI shows “Couldn’t load the hotel feed”** — `/api/sample` returned non-2xx;
  ensure `data/events.json` + `data/night-logs.md` exist under `DATA_DIR`.
- **`proseMode: fallback` instead of `llm`** — LLM env vars missing, call
  failed, or timeout; warning text explains. Check server logs and credential
  env names. The response is still grounded, but non-English prose is verbatim.
- **Handover has warnings about dropped prose findings** — the model returned a
  non-verbatim quote or invented numbers; guardrails dropped them rather than
  serving unsupported facts.
- **`400 invalid_request` with `path: "morningDate"`** — the JSON body lacked
  the exact required key `morningDate` (case-sensitive) or it was not a valid
  `YYYY-MM-DD`. The most common cause is pasting the `GET /api/sample` response
  (which has `mornings`, plural array) into `POST /handover`; replace it with
  `"morningDate": "2026-05-30"`. If building inline JSON in PowerShell, use the
  file-based example above because quote-stripping can corrupt the body.
- **`Couldn’t generate the handover` in UI** — non-2xx from `POST /handover`;
  use the error text/status and server log (`handover.failed`) to diagnose.
