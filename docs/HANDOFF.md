# HANDOFF.md - Session Hand-off State

## When to Hand Off

After a Phase fully passes, or when context degrades, update this file and start a new session. Read the applicable Phase instructions and the compound log in the new session. Do not resume mid-Phase from degraded context.

## Current State

Keep this block short: one current state, then open items. Chronology, failed attempts and per-run detail belong in `docs/HANDOFF-history-2026-11-20.md` (section "Moved from HANDOFF.md").

### State

- **Version / baseline**: `VERSION` 3.0.0. `main` is at merge commit `b8037ea` (PR #82, 2026-11-28), equal to `origin/main` after a fetch on 2026-11-29; no open pull request and no branch other than `main`. Tags stop at `v1.9.0`: 2.0.0, 3.0.0 and the later merges (PRs #69 to #82) have no tag, and PRs #70 to #82 did not raise `VERSION` (recorded in `docs/VERSIONING.md`). Check `git status` before work. `SESSION_LOG.md` is a local-only file kept out of the repo through `.git/info/exclude`; the tree hash covers untracked files, so keep such files out of the worktree while attesting.
- **CI platforms**: ubuntu-latest, windows-latest, macos-latest
- **Run 22 (2026-11-28, branch `fix/audit-hardening-20261128`, three coding iterations, final commit `86068a2`, merged as PR #82, `b8037ea`)**: full-source audit and hardening. `block-destructive.sh` (both hosts) resolves the command behind literal wrappers (`sudo`, `env`, `time`, `NAME=value` and others) and blocks `rm -rf .git`, `git clean -f`, `git push --mirror` and substitution downloads; `evidence-guard.sh` closes `docs/attestations/` to subagents; `secret-scan.js` reads every text file, has more token shapes, a mailbox check and a local never-committed term list (`.git/info/sensitive-terms.txt`, per machine; a finding prints the line number of the list, not the term); toolbroker compares the token in constant time and drains the body before a refusal; the three run-21 nits are fixed. Iteration 1: verify FAIL (the toolbroker Python suite was outside the bound command; it now runs from a node test) and review FAIL (a term-bearing path was printed on other finding lines). Iteration 2: review PASS with one regression (`sudo -uroot`), fixed in iteration 3. Phase `evidence-baseline` on Windows: 492 tests, 483 passed, 9 skipped (platform), 0 failed, hooks 680/680; verify (read proof), review PASS, compound recorded; `check` strict passed; the attestation is unsigned. **History**: `main` (277 commits) and 16 tags were rewritten once more (owner decision) to replace a real name and personal mailboxes in author, committer and tagger lines with the host's noreply identity; trees, dates and messages are identical, every commit id changed (run-21 `main` `ccfde5f` became `2c90539`), host signatures on merge commits are gone, the ruleset was disabled only for the ref updates and restored identical. Old ids in this file and in the history file refer to the pre-rewrite objects. The host still keeps the old objects under `refs/pull/*` (about 81 pull requests); only the host's support can purge them. Accepted lexical limits are listed in `docs/CHANGELOG.md`.
- **Deviations**: the orchestrator ran the test step itself (the subagent Bash timeout is shorter than the suite), implemented the changes directly instead of through the `coding` subagent, and wrote the compound-log entries itself where the subagent could not.
- **Tree-bound limit**: the attestation covers only that tree. Any later tracked change needs fresh evidence and replay; `main` moving after an attestation also voids it. The hosted `ci` workflow run on `main` at `b8037ea` completed with success (read 2026-11-29). Runs 10 to 21 are in `docs/HANDOFF-history-2026-11-20.md`.
- **Signing key custody (2026-11-23; signature optional since 2026-11-27)**: the private key is `~/.harness/attest-ed25519.pem` on the maintainer's machine (created with `phase-gate.js attest-keygen`; `Read(~/.harness/**)` is denied in settings and the guard refuses subagents to write or name it). **Removed 2026-11-28 (owner decision, the key was unused): the private key was deleted from this machine and the committed public key `.claude/attestation-public-key.pem` was removed; the path stays in the trust set and CODEOWNERS.** To sign again, run `attest-keygen` (a new key pair) and commit the new public key in a reviewed PR; the base commit will have no key, so that PR is the one-time introduction. CI reads the public key from the PR base commit (`ATTEST_KEY_BASE_SHA`); the first PR that introduces the key is trusted once with a warning. Server settings from the earlier step: ruleset `main-required-ci` requires `attestation summary` (10 checks); code-owner review stays off (single owner).

### Open

- Actual host permissions and live provider behavior remain distinct from fixtures, read signals, hashes and prompts. MCP, network and default-host enforcement are unverified; the sandbox canaries in `docs/eval-set/harness-pilot-results-2026-11-21.md` are scoped to the tested invocations.
- Evaluation pilot (`docs/eval-set/`): most cases and risk-profile comparisons are unverified; a proposed shared reporting rule was removed from the shared core after invented-context errors.
- The original verifier's Git checks did not finish on the earlier PR #71 attempts; the cause is unknown (a separate diagnostic child completed them).

### Next

1. Attest a Phase with `attest <id> --require-strict-evidence` (unsigned: there is no key pair since 2026-11-28 and CI does not pass `--require-signature`; to sign again see "Signing key custody" above). Owner decision pending: a version number and tag for the merges after 1.9.0 (`docs/CHANGELOG.md` lists them without a version). Remaining administrator choice: "Require review from Code Owners" needs a second owner or a bypass setting; until then a PR that edits `ci.yml` (for example to drop `--require-signature`) must be read by a person. Remaining design work: the `phase-gate.js` split, an OS-level sandbox, a scored instruction-conflict evaluation. Hook checks stay lexical (variables, `python -c`, `node -e` writers evade them).
2. Continue the evaluation only with fixed comparable cases, actual host enforcement and independent observation.
3. Verify old status in the history file against current evidence before relying on it.

## Mandatory Procedure

Update this state at a Phase boundary, preserve relevant evidence and unresolved items, and start a new session. Commit or publish only when separately authorized. In the new session read the host instructions, this file, the compound log and the relevant Phase section; continue from verified next actions.
