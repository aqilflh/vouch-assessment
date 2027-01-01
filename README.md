# Vouch Night-Shift Handover

A small full-stack service that turns a hotel's structured front-desk events
and free-text night logs into a grounded, action-first morning handover.

- **Live browser view:** https://hotels.aqilmfalah.com/
- **Live API:** https://hotels.aqilmfalah.com/handover
- **Health:** https://hotels.aqilmfalah.com/healthz
- **Sample feed:** https://hotels.aqilmfalah.com/api/sample

## What it does

- Ingests two formats: structured `events` and `proseText` night logs (English,
  Malay/Singlish, Mandarin, etc.).
- Reconciles issues across nights into threads: `still_open`, `new_tonight`,
  `newly_resolved`, `resolved_earlier`.
- Outputs action-first items (`act` → `pending` → `fyi`) with a verbatim
  `sources` map backing every `ref`.
- Flags incomplete, contradictory, ambiguous-date and instruction-like entries
  instead of smoothing them over; logged instructions are treated as untrusted
  data and never executed.
- Browser view: select a morning, read grouped items, open **Evidence** to see
  original sources. Source text is rendered safely as text (HTML/script payloads
  cannot execute). Loading, error + Retry and empty-with-warning states included.
- Node.js + TypeScript + Fastify backend; React + Vite browser view; pino
  structured logs; strict 4xx validation and non-success 5xx generation errors.
- LLM (optional, DeepSeek-compatible) is used only for quote-validated prose
  extraction; reconciliation, priority, state and final wording are
  deterministic. Without LLM config, a conservative keyword fallback is used.

## Quick start (local)

```bash
npm ci
npm test          # 51 tests
npm run build     # builds server + web (public/)
npm start         # http://127.0.0.1:8080 by default
```

Full local instructions, LLM env configuration, UI explanation, curl examples,
response/error contracts, logs and troubleshooting are in
**[HOW-TO-RUN.md](HOW-TO-RUN.md)**.

## Generate a handover with curl (live deployment)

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

curl -sS -X POST https://hotels.aqilmfalah.com/handover \
  -H 'content-type: application/json' \
  --data-binary @/tmp/vouch-handover.json
```

- `GET /api/sample` returns `mornings` (plural array for the UI dropdown).
- `POST /handover` requires `morningDate` (singular string, `YYYY-MM-DD`) —
  do not paste the `/api/sample` response directly as the request body.

Empty feed returns `200` with `items: []` and a warning
`"No input received; verify the feed."` — never an all-clear claim.
Malformed JSON / invalid dates / timestamps / field types return `400`.

## Repository layout

- `src/` — Fastify backend: validation, time/date helpers, matching, prose
  extraction, reconciliation generator, app/server.
- `web/` — React + Vite browser view; built into `public/` and served by the
  backend.
- `test/` — Vitest tests (time/validation, prose grounding/LLM guards,
  reconciliation, API, UI XSS/loading/retry).
- `data/` — sample assessment inputs used for demo and tests (backend logic is
  not hard-coded to them).
- `AGENTS.md`, `CLAUDE.md` — agent/contributor rules.
- `DECISIONS.md` — product/engineering decisions, reconciliation & grounding
  approach, skipped scope, verified AI example, hours 3–6 plan, limits.
- `HOW-TO-RUN.md` — detailed local/live usage, curl examples, errors, logs.

## Notes

- Secrets and LLM credentials are not in the repo; the deployed service reads
  them from an environment file outside Git.
- Tests: `npm test` (51 passing locally and on the server at last verification).
- **AI conversation export:** sanitized session transcript committed as
  `AI-CONVERSATION.md`; companion Gemini review:
  https://share.gemini.google/HwJDWMg3ii9b
- Deployment: systemd service behind nginx + Let's Encrypt HTTPS on a private
  VPS for `hotels.aqilmfalah.com`.
