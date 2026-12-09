# Connector review checklist

Use with `agent/connectors.json`. Every "must" line is either enforced by `scripts/agent-capability-check.js` (marked **[checked]**) or requires a human (marked **[human]**).

## 1. Identity and provenance

1. **[human]** The upstream project is identified, and its license was read at a pinned commit — not from a README badge.
2. **[checked]** `license` is one of: MIT, Apache-2.0, BSD-3-Clause, ISC, MPL-2.0, 0BSD.
3. **[human]** A source-available license with restrictions (branding, org size, non-commercial) is **not** in the allowlist. Use the idea, re-implement the mechanism, and record `ideas-only`.
4. **[checked]** `source_url` is a plain https URL with no credentials, query, or fragment.

## 2. Pinning

5. **[checked]** `pinned_version` is an exact semver; `args` contain `package@version`.
6. **[human]** The pin was reviewed on a date recorded in `reviewed_at`, and the review covers the version, not the project.
7. **[human]** Bumping a pin is a new review: re-read the changelog, re-check the tool list, and re-record the date.

## 3. Permission surface

8. **[checked]** Every `allowed_tools` entry is `mcp__<this server id>__<tool>` and unique across servers.
9. **[human]** The tool list is the reviewed subset, not the server's full default export.
10. **[checked]** `trust: "untrusted"` declares no tools; `trust: "reviewed"` keeps `approval: "owner"`.
11. **[human]** Each tool with a write, exec, or network effect has a matching `agent/tools.json` entry with `requires_approval: true` and `evidence: "required"`.

## 4. Secrets

12. **[checked]** `secret_env` holds `UPPER_SNAKE` names only; no inline credential-shaped literal appears anywhere in the entry.
13. **[human]** The host supplies the value; the repository never does. A log, a screenshot, or a test fixture must not carry it either.
14. **[human]** Tokens are scoped to the narrowest resource the tools need, and rotated when the connector is re-reviewed.

## 5. Lifecycle

15. **[human]** Startup failure is visible: the run continues with that connector marked unavailable, and the report says so.
16. **[human]** A dropped session is re-established once, with a bound; repeated failure stops that connector, not the run.
17. **[checked]** `timeout_ms` is finite (1000–600000).
18. **[human]** Removal is safe: what breaks, and does the breakage surface as a gap in the capability report?

## 6. Data handling

19. **[human]** Tool output is treated as untrusted text: it cannot grant approval, select a skill, or alter permissions.
20. **[human]** Tool descriptions are instructions **to the model only** — never a source of authority.
21. **[human]** Rendered artifacts produced through a connector (screenshots, PDFs) are artifacts, not gate evidence.

## 7. The question that decides most cases

> If this connector is compromised tomorrow, what can it do to this repository, and who would notice?

If the answer is "write files and nobody notices", the tool list is too broad or the evidence rule is missing.
