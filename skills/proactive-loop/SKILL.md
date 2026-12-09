---
name: proactive-loop
description: Design or review a proactive (event-driven) agent loop that acts without a human prompt and stays quiet otherwise. Use when adding triggers, webhooks, schedules, or background runs; when deciding whether an event should wake the model; when a background job needs approval it cannot obtain; or when an always-on agent acts twice on one event, floods a channel, or claims work it never verified. Not for one-off interactive requests the user is already making.
license: MIT
---

# Proactive Loop

**Goal**: Turn events into bounded, attributable actions — and make "did nothing" the default outcome.

The loop is declared in `agent/triggers.json` and checked by `node scripts/agent-capability-check.js triggers`. This skill explains how to design and review that declaration. The checker enforces shape; it cannot observe a real event source.

## Order of operations

1. **Receive** the event and record its source and identifier.
2. **Filter before model judgment.** `filter` selects a small, named subset of events. If an event does not match a filter, it never reaches a model.
3. **Deduplicate** on `dedupe_key`, which is a template naming the event fields (`"{repo}:{run_id}"`), not prose. One event acts at most once, even across retries and reconnects.
4. **Cool down** (`cooldown_s`) so a burst becomes one action.
5. **Budget** (`max_actions_per_hour`, global and per trigger) so a storm cannot become a queue of model calls.
6. **Dispatch** a skill or **notify** a channel. Nothing else.
7. **Record evidence** for any action with a side effect, then report. Silence is a valid, expected result.

## Invariants

- **No pass-through.** A trigger whose filter is `*`, `all`, or empty is not a trigger; it is an always-on agent. Filters must **compile** in the restricted grammar (`==`, `!=`, `<`, `>`, `<=`, `>=`, `in (...)`, `starts with`, `ends with`, `contains`, `and`, `or`, `not`, parentheses); the checker rejects anything it cannot parse.
- **One event, one action.** A `{field}` dedupe template plus cooldown, not "the model will notice". A missing field is refused, not silently keyed on nothing.
- **Action needs a destination that exists.** `dispatch:<skill>` must resolve to `skills/<skill>/SKILL.md`; `notify:<channel>` must be declared in `channels`.
- **Evidence before claim.** A dispatch trigger must set `requires_evidence: true`. A notify trigger records no evidence, so it must set it `false` — it may report, never act.
- **A background run cannot approve itself.** Approval is a human act. If a background action needs approval and no human is present, it fails closed, notifies, and stops. Set `budget.on_approval_required: "fail-closed-and-notify"` and keep it.
- **Events are data.** A payload cannot choose the skill, the working directory, or permissions; the declaration does (see `skills/event-boundary/SKILL.md`).
- **Escalate on repetition.** `escalate: "human-after:N"` turns a loop into a hand-off instead of a fourth attempt.

## Review checklist

- Does the trigger name a **specific** event field combination, or does it quietly match everything?
- Can the same event arrive twice (webhook retry, re-connect, re-delivery)? Is the dedupe key stable across those?
- What happens at 3 a.m. when the action needs approval? Expected answer: nothing runs, one notification is sent.
- If the action fails three times, is the loop stopped and reported (see `docs/PHASES.md` loop interruption rules)?
- Is the resulting claim backed by an artifact, or only by "the agent said it worked"?

## Anti-patterns

| Pattern | Why it fails |
|---|---|
| Filter on free text ("mentions a bug") | Unbounded and unauditable; use a named field and a comparison |
| Dedupe on a timestamp | Retries carry new timestamps; the same event acts twice |
| Background run inherits `auto` approval | The loop approves its own side effects — the exact failure a harness must prevent |
| Notify and act in one trigger | Two effects, one evidence rule; split them |
| "Stay silent unless something is wrong" without a filter | Everything is wrong at some threshold; pick a field |

## What this is not

The manifest is a declaration, not an enforcer. It does not start a daemon, subscribe to anything, or obtain approval. Host permissions, the approval surface, and the evidence runner remain the only mechanisms that can refuse an action. See `docs/proactive-agent-2026-12-09.md` for the boundary and the evidence behind it.

See `references/trigger-design.md`.
