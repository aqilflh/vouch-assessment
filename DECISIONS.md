# Decisions — Vouch Night-Shift Handover

This file is updated alongside each commit. It records what was built, what was
skipped, how grounding and reconciliation work, and honest limits.

## Current status

- Commit 1: repository scaffold, sample data copied from the Vouch assessment
  repo (`data/events.json`, `data/night-logs.md`), timezone/cutoff/date
  validation with unit tests (6 passing locally), and project plan recorded.
- Commit 2: prose section/date parsing, room/thread matching, and prose
  extraction with a strict quote-validated LLM client plus conservative
  keyword fallback. Tests cover positive and negative cases (verbatim quote
  validation, LLM failure fallback, instruction-like prose flagging, ambiguous
  dates, filler filtering, room-amount collisions, wrong-thread matching,
  cache hit vs. cache isolation across hotels/event payloads); 17 tests pass
  locally.
- Commit 3: deterministic reconciliation/generator (`src/generate.ts`) with
  thread state transitions, action-first ordering, source grounding map,
  warnings, and cutoff enforcement. Tests cover mornings 28–30, cutoff
  exclusion, reopen detection, resolved_earlier, ambiguity/injection/incomplete
  warnings, empty feed, no-data morning, non-verbatim prose, and repeat
  consistency; 25 tests pass locally.
- Commit 3.1 (LLM hardening): prose summaries may not introduce numeric facts
  absent from the verbatim quote; uncertain/assumption/contradictory entries
  claimed as resolved are downgraded to pending with a neutral verbatim
  wrapper; instruction-like text is forced pending, never resolved/act, and
  reported with a safe "not executed" wrapper. Positive/negative tests for
  numeric hallucination, uncertain resolution and instruction override;
  37 tests pass locally together with API tests.
- Commit 4: Fastify API (`src/app.ts`, `src/server.ts`) with `POST /handover`,
  `GET /healthz`, `GET /api/sample`, static serving, strict 4xx validation,
  non-success 5xx generation failures, and structured pino logs. Positive and
  negative API tests cover health/sample/valid handover/empty feed, structured
  log fields and no-secret logging, malformed JSON, invalid dates/timestamps/
  types, missing body, 500 failure shape, 503 sample unavailable, and 404.
  37 tests pass locally.
- Commit 5: React + Vite browser view (`web/`) served by the Fastify backend:
  morning selector populated from `/api/sample`, action-first groups
  (Act now / Pending / FYI), state/flag badges, warnings panel, per-item
  expandable evidence panel showing verbatim source text as React text nodes,
  loading state, error state with Retry for both feed load and handover
  generation, and an explicit empty state. Positive/negative UI tests (5)
  cover default morning + payload, morning switch, loading, safe rendering of
  HTML/script source text (no DOM injection), retry after handover 500, retry
  after feed 503, and empty-with-warning state; 42 tests pass locally and both
  server + web production builds succeed.
- Commit 5.1: live-LLM smoke test locally exposed three model drift issues
  (wrong thread link to an old noise complaint, wrong safe category, and a
  daytime coffee-machine note carried as an open item). Fixed with an
  implausible-related-event rejector, deterministic category inference from
  strong source keywords, and a daytime/awareness → `info`/`fyi` guard. Added
  `HOW-TO-RUN.md` covering local setup, LLM env configuration, UI usage, curl
  examples, response/error contracts, logs, tests and troubleshooting.
  43 tests pass locally; live local LLM run verified mornings 28–30 with
  `proseMode: llm` and corrected thread/state output.
- Commit 5.2: `HOW-TO-RUN.md` clarified that `/api/sample` returns `mornings`
  (plural array for the UI) while `POST /handover` requires `morningDate`
  (singular string), documented the resulting 400 error, and replaced the
  old PowerShell curl example with a quote-safe file-based/`Invoke-RestMethod`
  approach.
- Commit 5.3: external recruiter-style Case 03 (multilingual relief log)
  exposed a UI/readability issue: two active prose findings from the same
  night/bullet merged into one thread, and only the last summary was shown as
  item text (earlier leak/move details were visible only in refs). Fixed:
  combine active prose summaries in the same thread + same night into the item
  text, merge their flags for warnings; strengthened prompt to translate
  embedded Chinese/Latin text and times fully; added keycard category
  inference. Regression test added; 44 tests pass locally.
- Commit 5.4: live Case 03 retest exposed that the numeric-summary guard was
  too strict for translated clock times (`7 点半` → `7:30`, `2 pagi` →
  `2:00 AM`): the `30`/`00` tokens were absent verbatim and dropped the 304 and
  115 findings. Fixed by excluding clock-time digits from the unsupported-number
  check while still strictly checking amounts, room numbers, deadlines and
  dates. Added positive test for translated clock times; 45 tests pass locally.
- Commit 5.5: Case 04 (JSON resolved vs prose still broken) confirmed the
  contradiction/reopen guard works, but exposed that one prose bullet split
  into 4 model findings produced 3 separate items (complaint, maintenance,
  amenity). Fixed by tracking the source line/unit of each prose finding and
  unifying findings from the same source line into one thread (preferring the
  structured thread they link to), combining their summaries into one item
  text and merging flags. Regression test asserts one item with all refs,
  `new_tonight`/`act`, combined text, contradiction flags and reopen warning;
  46 tests pass locally.
- Commit 5.6: aligned with recruiter pass criteria review: reopened threads
  with new activity in the current shift now report `new_tonight` (e.g. 312
  dispute on morning 29) while still emitting the reopen warning and keeping
  prior refs; active severe/leak/overflow/displacement/blocked prose is
  escalated to `act` even if the model returned `pending` (e.g. room 304);
  reopen warnings include original timestamps (evt_c02 at 02:45); ambiguous
  departure warnings explicitly anchor to the original entry date/timestamp and
  selected morning rather than moving the date. 47 tests pass locally.
- Commit 5.7: Case 06 (prompt injection + XSS) fixes: critical/immediate/lockout
  maintenance events escalate to `act` (evt_sec_02 door lock battery critical);
  untrusted instruction findings are forced to category `guest_message` instead
  of inferring `early_checkout_request` from the word refund; injection is
  reported verbatim as untrusted, never executed, and XSS payloads remain text.
  Regression tests added; 48 tests pass locally.
- Commit 5.8: Case 07A/07B (empty feed vs noise-only shift): whitespace-only
  prose with no events still returns items [] and the required "No input
  received; verify the feed." warning. Refined prose source-line merging so it
  only applies when the line contains an active/pending finding; routine FYI
  points on a quiet-shift line remain distinct, all `fyi`/`new_tonight`, with
  empty warnings and zero `act`/`pending`. Regression tests added; 49 tests
  pass locally.
- Commit 5.9: Case 08 (incomplete data / orphaned resolution): active
  room-specific complaints/events without a room or room hint are flagged
  `incomplete`; deterministic prose flags cover "no prior log", "not mapped",
  "connection dropped", "before they gave room number/name"; orphaned resolved
  tickets with no prior history remain `new_tonight`/`fyi` (not
  `newly_resolved`); no room/guest is invented. Regression test added; 50 tests
  pass locally.
- Commit 5.10: Case 09 (multi-night zombie issues): broken locks / doors that
  cannot be secured escalate to `act` (structured event priority + active prose
  severity regex), so Room 212 balcony lock remains `still_open`/`act` on
  morning 10 alongside Room 303 compliance; fallback treats "approved" routine
  notes as resolved/fyi. Regression test added; 51 tests pass locally.
- Block 6 (deploy): built on server, systemd service `vouch-handover`
  (enabled/active, localhost:8795) behind nginx + Let's Encrypt HTTPS for
  `hotels.aqilmfalah.com` with HTTP→HTTPS redirect. Live `curl` verified:
  `/healthz` 200, `/` 200 HTML, `/api/sample` 26 events / 5 mornings,
  `POST /handover` morning 29 → `proseMode: llm`, 12 items, counts 1/9/2;
  morning 30 → `proseMode: llm`, 17 items, counts 3/9/5; every ref grounded.
  `README.md` added and `HOW-TO-RUN.md` updated with live URL + curl.
- Commit 6.1 (security/cost hardening): LLM output capped with
  `max_tokens: 4096`; in-process sliding-hour call budget
  `LLM_MAX_CALLS_PER_HOUR` (default 120, cache hits free) falling back safely
  with a warning when exhausted; request validation caps events (500),
  proseText (50k chars), event description (5k), ids/names/types; body limit
  1MB. Public endpoint remains keyless to satisfy the brief's curl/test flow;
  auth/rate-limit at edge is documented as an operational next step.

## Prose extraction and grounding details (Commit 2)

- `parseProseSections` reads dated headings such as
  `Night of Wed 27 May → morning Thu 28 May`, infers the year against the
  requested `morningDate` (validating weekdays), and ignores document
  preamble. Undated prose is assigned to the requested morning only with an
  explicit warning; sections dated after the requested morning are excluded.
- LLM extraction is per section, temperature 0, strict JSON, with existing
  structured events up to that section's cutoff supplied for linking. The model
  must return an exact verbatim `quote`; the server checks it is a substring of
  the prose section. Non-verbatim findings are dropped with a warning.
- Raw LLM fields are normalized through allow-lists (categories, statuses,
  priorities, flags). Resolved/info items are forced to `fyi`. `relatedEventIds`
  are filtered to real event IDs, with deterministic room/topic matching added
  if the model returns none.
- Deterministic flag detection supplements the model: untrusted instruction
  patterns, ambiguous relative departure dates (`tomorrow`/`明天` + checkout),
  assumptions, "couldn't catch/verify", and system-vs-observation mismatches.
- LLM output is treated as untrusted input: summaries that contain numeric
  tokens not present in the verbatim quote are dropped with a warning; if the
  model marks an entry resolved while flagging it incomplete/assumption/
  contradictory, the server forces status/priority `pending` and replaces the
  summary with a neutral verbatim wrapper; instruction-like entries are forced
  `pending` and wrapped as untrusted, never marked resolved or `act`.
- Model-suggested `relatedEventIds` are accepted only when plausible (room
  match plus category/topic support, or family + topic overlap); otherwise the
  deterministic matcher decides. Strong source keywords override model
  category labels (safe/保险箱 → guest safety, aircon → maintenance, leak →
  facilities, no-show, passport/scanner, wifi, coffee machine, breakfast,
  unwell, door-ajar/in-house discrepancy, deposit issue, early checkout, late
  check-in). Daytime/awareness-only notes are classified `info`/`fyi` so they
  are not carried as open items on later mornings.
- If the model call fails or no model is configured, a conservative keyword
  fallback extracts entries verbatim (never translating), flags them with
  `fallback_verbatim`, and warns that nuanced/non-English entries may need
  manual review.
- LLM results are cached in-process by a SHA-256 of the prompt version/system
  prompt, model, base URL, hotel identity/timezone, section heading/body/date,
  and all relevant event fields (including guest). Identical repeats hit the
  cache; different payloads cannot reuse another hotel's or event set's result.

## What we are building

A small Node.js + TypeScript (Fastify) service and a React/Vite browser view
that turn structured front-desk events plus free-text night logs into a
grounded, action-first morning handover for a chosen `morningDate`.

- `POST /handover` accepts `{ hotel, events, proseText, morningDate }` and
  returns `{ morningDate, items, sources, warnings }` (+ optional extra fields).
- `GET /healthz` for deployment checks.
- Browser view served by the same backend: pick a morning, read items grouped
  by priority, inspect the original source behind each item.

## Deliberate choices and tradeoffs so far

- **Stateless request/response**: the supplied request carries the event history,
  so we recompute as of the requested morning instead of storing mutable state.
  Pros: repeat requests stay consistent and there is no database to drift.
  Cons: every request must include the full history.
- **Deterministic reconciliation and rendering**: structured events are
  normalized, sorted, grouped into threads, and rendered deterministically.
- **LLM use (prose only)**: the server may use the DeepSeek-compatible endpoint
  configured on the server (`.llm-credentials`) to interpret free-text logs,
  but only as a strict, quote-validated extractor. Structured reconciliation,
  priority assignment and final item wording remain deterministic, so model
  drift cannot silently invent facts. A deterministic fallback is kept for
  failures. Local tests mock the model.
- **Sample data committed for demo/tests**: `data/` is included so the deployed
  browser view and tests work without hand-editing inputs. The backend does not
  special-case sample IDs, hotel names, room numbers, or dates.
- **Frontend**: React + Vite per Vouch's usual stack; served as static assets by
  the Fastify backend. Source text is rendered as text nodes, never as HTML.
- **Deployment**: personal VPS running a systemd service (`vouch-handover`)
  behind nginx reverse proxy with Let's Encrypt HTTPS for
  `hotels.aqilmfalah.com`; the build uses the existing host Node runtime and
  the app listens on `127.0.0.1:8795`. Secrets live outside the repo;
  `.llm-credentials` is read by systemd as an environment file.

## Reconciliation across nights (approach)

We model the input as observations on threads, as of the requested cutoff
(`morningDate` at 07:00 in the hotel's timezone):

1. Validate and normalize both formats; sort events by timestamp rather than
   trusting array order.
2. Exclude observations after the cutoff.
3. Group related observations into stable threads (for example room + issue,
   compliance backlog, no-show/dispute, deposit for a guest/room). Explicit
   updates/references attach to the existing open thread instead of creating a
   duplicate.
4. Determine each thread's latest state: newly opened in the current shift
   (`new_tonight`), still open from an earlier shift (`still_open`), resolved
   during the current shift (`newly_resolved`), or resolved before the current
   shift (`resolved_earlier`; used sparingly as context).
5. Render action-first items ordered `act` → `pending` → `fyi`, never as a
   chronological retelling.

Concrete rules implemented in Commit 3:

- **Shift window**: current shift is `[previous day 23:00, morningDate 07:00]`
  hotel-local, with `07:00:00` included and anything later excluded. Events
  outside the night window but before cutoff still count as history.
- **State transitions**:
  - active thread first opened before the current shift → `still_open`;
  - active thread with no earlier active observation → `new_tonight`;
  - previously active thread resolved during this shift → `newly_resolved`;
  - resolved same shift without an earlier open state, or resolved/info event
    newly reported → `new_tonight` (FYI);
  - issue resolved on the immediately preceding shift (with an earlier active
    observation) → `resolved_earlier` (FYI); older closed history is omitted to
    keep the handover action-first;
  - info-only entries (e.g. awareness notes, resolved same-night routine items)
    appear on their own morning as `new_tonight`/`fyi`, not carried forever.
- **Reopened threads**: if a thread with a prior active observation was marked
  resolved and a later observation reports it active again, it stays
  `still_open` and emits a verification warning (e.g. no-show charge settled in
  prose, then disputed in `evt_0012`).
- **Priority**: `resolved`/`info` and "for awareness" items are `fyi`; urgent
  unresolved facilities leaks, compliance deadlines/backlogs, deposits blocking
  checkout, guest-safety and explicitly urgent entries are `act`; remaining
  active items are `pending`.
- **Item text**: latest thread observation is used (structured event
  description with room/guest context, or validated prose summary), while
  `refs` and `sources` retain the whole thread history. Additional
  `threadKey`, `firstSeen`, `lastUpdated`, `flags` fields are exposed for the
  UI/logs.
- **Sources**: only IDs referenced by returned items are included; event text
  is the exact original description and prose text is the verbatim excerpt.
- **Warnings** are generated deterministically for empty feed, no observations
  before cutoff, reopened threads, instruction-like text, ambiguous relative
  departure dates, contradictions, assumptions, incomplete evidence (e.g.
  damage charge without photos/approval), non-verbatim LLM quotes, LLM failure
  fallback, undated prose, and unfiltered fallback use.
- **Repeat consistency**: no randomness in the deterministic pipeline; fixed
  ordering and item construction; tested with two identical morning-30 calls.

## Grounding and incomplete/contradictory data

- Every item carries `refs`; every ref resolves to an entry in `sources` whose
  `text` is either the original event description or a verbatim excerpt from
  `proseText`.
- LLM output for prose must return exact quotes; the server rejects any excerpt
  that is not a substring of the original prose.
- Missing information, assumptions, contradictions, ambiguous relative dates
  and instruction-like text are surfaced in `warnings` (and item-level notes)
  rather than smoothed over.
- Logged instructions are treated as untrusted data: the service reports that a
  guest note asked for something, but never executes it.

## API and structured logging (Commit 4)

- `POST /handover` validates JSON/body types, hotel timezone offset, calendar
  dates (including leap years), ISO timestamps with offset, duplicate event
  IDs, and returns `400 { error: "invalid_request", issues }` (malformed JSON
  → `400 { error: "invalid_json" }`). Generation exceptions return `500
  { error: "generation_failed" }` with no `items`/`sources` fields, so they
  cannot be mistaken for a valid empty handover.
- `GET /healthz` is a lightweight liveness check. `GET /api/sample` serves the
  bundled sample data plus computed available mornings for the browser view;
  missing data returns `503 sample_unavailable`.
- Structured pino logs include request id, `hotelId`, `hotelName`,
  `morningDate`, cutoff instant, excluded-later-event count, prose mode,
  priority counts, item count, warnings, duration and failure reason/stage.
  Request bodies and secrets/API keys are not logged.
- Static assets are served from `public/` when a built browser view exists; the
  API does not depend on the UI being built.

## Browser view (Commit 5)

- Inputs in the UI: the manager selects the handover morning from a dropdown
  populated by `GET /api/sample`; the UI then sends the sample feed
  (`hotel`, `events`, `proseText`, `morningDate`) to the same `POST /handover`
  endpoint used by `curl`. The UI can expand per-item evidence and retry a
  failed request. It does not accept arbitrary file uploads; arbitrary data is
  submitted through the JSON API (which is what unseen-input tests use).
- Output in the UI: warnings panel, action-first groups with counts and state
  badges, flag badges, item text, and an evidence panel listing each ref ID
  with its original event description or verbatim prose excerpt.
- Safety: all source and item text is rendered via React text nodes (no
  `dangerouslySetInnerHTML`); an explicit test feeds `<img onerror>` and
  `<script>` text and verifies no DOM elements are created and the text is
  displayed literally.
- Failure/loading states: separate loading and error panels for feed loading
  and handover generation; each error has a Retry button that repeats the
  failed request. Empty results show warnings + "No handover items" and advise
  checking warnings rather than claiming the hotel is clear.
- Frontend tests use Vitest + jsdom + Testing Library; production build
  (`npm run build`) type-checks both server and web and emits static assets to
  `public/`.

## Deployment (Block 6)

- **Browser URL:** https://hotels.aqilmfalah.com/
- **API URL:** https://hotels.aqilmfalah.com/handover (plus `/healthz`,
  `/api/sample`)
- HTTP → HTTPS redirect enabled (301); TLS via certbot for
  `hotels.aqilmfalah.com`; service enabled/active (`vouch-handover`), nginx
  proxy timeout 180s for cold LLM calls.
- Live verification after deploy:
  - `GET /healthz` → 200 `{"status":"ok"}`;
  - `GET /` → 200 HTML; `GET /api/sample` → 26 events, mornings 26–30 May;
  - `POST /handover` morning 29 → 200, `proseMode: llm`, counts act 1 /
    pending 9 / fyi 2, 12 items, every ref resolved in sources;
  - `POST /handover` morning 30 → 200, `proseMode: llm`, counts act 3 /
    pending 9 / fyi 5, 17 items, every ref resolved in sources.
- **Sample curl against live deployment:**
  ```bash
  node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync("data/events.json", "utf8"));
  const proseText = fs.readFileSync("data/night-logs.md", "utf8");
  process.stdout.write(JSON.stringify({
    hotel: d.hotel, events: d.events, proseText, morningDate: "2026-05-30"
  }));
  ' > /tmp/vouch-handover.json
  curl -sS -X POST https://hotels.aqilmfalah.com/handover \
    -H 'content-type: application/json' \
    --data-binary @/tmp/vouch-handover.json
  ```

## What was built and deliberately skipped (and why)

**Built:** dual-format ingestion (structured events + date-aware prose sections),
deterministic thread reconciliation across nights with four states, action-first
priority ordering, verbatim source map + evidence refs, incomplete/contradictory/
ambiguous/injection warnings, strict 4xx validation and non-success 5xx failure
handling, structured pino logs, strict quote-grounded LLM prose extraction with
safety overrides + deterministic fallback, in-process cache, health/sample
endpoints, React browser view with loading/error/retry and safe source
rendering, 51 tests, local + deployed docs.

**Deliberately skipped within the 2-hour slice:**
- **Persistence/database**: the request already carries the history, so the
  service is stateless; no accounts, audit trail or cross-request storage.
- **Auth/rate limiting**: not required by the brief for this exercise; kept
  behind localhost-bound service + nginx. A production rollout should add
  authentication and per-hotel limits.
- **File upload / editable feed UI**: the browser view uses `/api/sample` and
  morning selection; unseen payloads are exercised through the JSON API. The
  brief asks for a small browser view, not an ingestion console.
- **Full LLM-generated narrative**: generation/reconciliation/priority remain
  deterministic to protect grounding and repeat consistency; the model only
  extracts quote-validated prose findings.
- **Translation without a model**: the fallback preserves source-language
  verbatim excerpts and warns rather than inventing a translation.
- **Volume/load testing and visual polish**: explicitly deprioritized by the
  brief; correctness, grounding and failure behavior came first.
- **Multi-language UI**: UI labels are English; source excerpts stay verbatim.

## Where AI helped most — and one AI claim/code change verified

AI helped most by (a) stress-testing the design against adversarial/recruiter
cases (timezone boundaries, multilingual prose, contradictions, relative dates,
prompt injection/XSS, orphaned resolutions, zombie issues), and (b) quickly
turning findings into guardrails and regression tests.

**Verified example (found and corrected in commit `5e429a5`):** the
numeric-grounding guard was introduced to stop the model hallucinating amounts
or rooms (`summary` numbers must appear in the verbatim quote). It was verified
against live Case 03 (Malay/Singlish/Mandarin relief log) with `curl`/Node
`fetch` and `npm test`. The check revealed the guard was too strict for
translated clock times: `7 点半` → `7:30` and `2 pagi` → `2:00 AM` introduced
digits `30`/`00` absent verbatim, so findings 115 and 304 were dropped
(“Dropped 2 prose findings whose summary introduced numbers…”). The code was
corrected to ignore clock-time digits while still checking amounts/rooms/dates,
a positive regression test was added, and the live retest returned all 5 items
with `7:30`, `7:00` and combined room-304 details. Verification command:
`npm test` (45/45 pass at that commit; later 51/51) and live POST retest.
Similarly, Case 03 live test exposed that one bullet split into two findings
lost the leak/move detail; fixed in commit `ee72763` with a regression test
(46/46) and verified live (1 combined item).

## What I would do in hours 3–6

1. Add an evaluation suite of golden multi-night cases with expected
   facts/actions, and a live model run against it per commit.
2. Add staleness/aging warnings and deadline computations (e.g. 48-hour
   passport deadlines from check-in timestamps), plus explicit “orphaned
   resolution” notes in item metadata.
3. Harden multi-hotel operation: request authentication, per-hotel rate limits,
   idempotency, metrics/alerts on fallback rate, LLM latency and dropped
   findings, and structured log correlation across requests.
4. Improve prose robustness: compare two extraction passes/model fallback,
   handle more languages/time expressions, and validate summary semantics
   beyond numbers; keep deterministic reconciliation authoritative.
5. Expand the browser view with per-hotel sample loading, copyable evidence,
   keyboard/accessibility polish, and operational dashboards using the JSON API.
6. Add Docker/systemd deployment docs + CI (lint, typecheck, tests, build) and
   preview environments; add CSP headers and server-side request-size limits.

## One thing that surprised me

What surprised me most was how far this apparently small “handover generator”
can go, and how many real operational scenarios it can hold: late check-ins,
room moves, deposits, compliance deadlines, multilingual relief notes, broken
locks, ambiguous relative dates, contradictory morning-vs-night records,
prompt injection, XSS payloads, zombie issues, orphaned resolutions and even
how to tell an empty feed apart from a genuinely quiet night. A morning
handover looks simple for 60 seconds until you see how many edge cases sit
behind it — and how much product surface the same data model could support
(aging/escalation, deadlines, audit trails, multi-hotel operations). On the
engineering side, I was also surprised how much the LLM’s output shape drifted
even at temperature 0: one prose bullet could be split into 2–4 findings,
merged into unrelated threads, or translated into awkward mixed-language
fragments, so deterministic reconciliation and source-line grouping had to be
designed around model inconsistency, not just messy input. Equally surprising:
the most dangerous bug we caught was not the model inventing facts, but our own
numeric guard rejecting legitimate translated clock times.

## Known limits / unfinished work

- Prose extraction quality depends on the configured LLM; when unavailable or
  failing, the conservative keyword fallback preserves verbatim excerpts but
  may not translate non-English logs or split semantics perfectly. It warns
  explicitly.
- Live LLM calls can take ~15–40s cold; repeats are cached in-process by a
  full-context SHA-256 key. Cache is lost on restart and does not coordinate
  across instances.
- Structured events with unknown statuses/types are treated conservatively as
  active/other with notes rather than rejected; event schemas seen in unseen
  inputs may need additional type-specific heuristics.
- Timezone support is fixed UTC offsets (e.g. `+08:00`), matching the brief’s
  input format; IANA DST zone names are not supported.
- No auth/rate limiting/persistence (see skipped list). The deployed service is
  a public demo endpoint per the brief’s `curl` requirement.
- The browser view intentionally uses bundled sample data via `/api/sample`;
  arbitrary unseen input is exercised via the JSON API, not file upload.
- AI conversation exports: sanitized transcript is committed as
  `AI-CONVERSATION.md`; companion Gemini review link:
  https://share.gemini.google/HwJDWMg3ii9b
