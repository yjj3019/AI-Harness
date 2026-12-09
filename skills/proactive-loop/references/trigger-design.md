# Trigger design worksheet

Fill this in before adding an entry to `agent/triggers.json`. An entry that cannot answer every row is not ready.

| Question | Answer required | Why |
|---|---|---|
| Event source | `vendor.resource_event` — a named system event | Free text and polling loops are not sources |
| Exact match | The fields, the operator, and the value | A filter that cannot be read as a sentence is a bug |
| Negative case | One event that must **not** fire | Proves the filter discriminates |
| Stable identity | Which field survives a retry | `run_id`, `comment_id`, `alert_number` — never a time |
| Cooldown | Seconds, justified by the source's retry window | Shorter than the retry window means duplicates act |
| Hourly ceiling | Actions per hour, ≤ the global budget | Bounds the worst case, not the average |
| Action | `dispatch:<skill>` or `notify:<channel>` | Two effects need two triggers |
| Evidence | Where the artifact lands and who records it | A background run cannot self-certify |
| Approval need | Does the action touch a write, exec, or network tool? | If yes, assume no human is present |
| Escalation | `human-after:N` with N matching the loop limit | Repetition is a hand-off trigger |

## Duplicate sources to consider

- **Webhook retries** — the sender retries with a new delivery id. Dedupe on the payload's own identity, not the delivery.
- **Reconnect replay** — a client that reconnects may replay events from a cursor. Dedupe key must be durable across process restarts.
- **Two subscriptions** — a personal and a repository subscription may both deliver one event. The global budget catches the residue; a shared dedupe namespace catches the cause.

## Budget arithmetic

```
per-trigger max_actions_per_hour  ≤  budget.max_actions_per_hour
sum of realized actions per hour  ≤  budget.max_actions_per_hour
```

The manifest can only enforce the first line. The second is an operational fact: if the realized total reaches the cap, the loop is already misconfigured — one alert storm consumed the hour that a security trigger needed.

## Failure-mode table

| Observed behavior | Likely cause | Fix |
|---|---|---|
| Same issue commented twice | Dedupe key includes a delivery or timestamp | Use the event's own identity |
| Agent acts on unrelated PRs | Filter matches a field the source does not populate | Verify the field name against real deliveries |
| Nothing happens at night | Action requires approval that nobody grants | Split: notify at night, dispatch when a human is active |
| Channel flooded | No cooldown, or cooldown shorter than the retry window | Raise `cooldown_s` above the retry window |
| Agent claims a fix it did not verify | Evidence recorded by the actor, not the runner | Move the record to `phase-gate.js run` and read the log |
