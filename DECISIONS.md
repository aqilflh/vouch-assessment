# Decisions — Vouch Night-Shift Handover

This file is updated alongside each commit. It records what was built, what was
skipped, how grounding and reconciliation work, and honest limits.

## Current status

- Commit 1: repository scaffold, sample data copied from the Vouch assessment
  repo (`data/events.json`, `data/night-logs.md`), timezone/cutoff/date
  validation with unit tests (6 passing locally), and project plan recorded.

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
- **Deployment**: personal VPS behind nginx with HTTPS for
  `hotels.aqilmfalah.com`, running in Docker (no host Node install needed).
  Secrets live outside the repo; `.llm-credentials` stays on the server.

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

## Known limits / unfinished work

- Prose generalization outside the sample and fallback quality will be
  documented as we test.
- Full section (hours 3–6, AI-assisted verification example, surprise) to be
  completed before submission.
