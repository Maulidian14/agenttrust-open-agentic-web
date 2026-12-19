# AgentTrust — Open Agentic Web (Stage 1 local build)

Two static agent sites:

- `inspector/` — **AgentTrust Inspector**: `inspector_front` + `audit_agent` +
  `sandbox_agent`. Deterministic audit of any agent site's public files
  (manifest, CORS, front_man, agents, instructions, grounded capability,
  sly_data named fields, HTTPS router, embedded-key leak, peer policy),
  plain-language explanations, a consent-first peer sandbox, and Markdown
  report export (confirmed download).
- `demo-peer/` — **AgentTrust Demo Peer**: `peer_front` + `echo_task_agent`
  over a grounded task board (`list_tasks`, confirmed `claim_task` /
  `release_task`), plus an intentionally broken teaching sample under
  `broken-sample/` that does not affect the peer's own network.

Both sites are BYOK: default router `https://openrouter.ai/api/v1`, default
model `google/gemma-4-31b-it:free` (replaceable in the UI, e.g.
`openrouter/free`). No API key is embedded; a visitor's key goes only to
their configured router, never to an audit target or peer. `sly_data` is
deny-by-default with named fields only.

## Run locally

```shell
python3 tools/serve_local.py inspector 8080
python3 tools/serve_local.py demo-peer 8081
```

Open http://127.0.0.1:8080/ , set the Demo Peer base URL to
`http://127.0.0.1:8081/` for local sandbox/audit tests (different ports are
different origins), or keep the production placeholder
`https://agenttrust-peer.pages.dev/`.

## Validate locally

```shell
python3 tools/validate_local.py
node tools/test_audit.mjs
node --check inspector/site.js && node --check inspector/site-actions.js
node --check demo-peer/site.js && node --check demo-peer/site-actions.js
```

These are deterministic local checks mirroring the public Stage 1 file
criteria. They are **not** the official `conformance/check_site.mjs` and do
not claim an official PASS. Run the official checker against the deployed
HTTPS URLs before submitting.

## Deploy (not done in Stage 1)

Two Cloudflare Pages projects (one per folder) so each site is its own
origin. `_headers` in each folder sets `Access-Control-Allow-Origin: *` on
`agent-manifest.json`, `*.network.json`, `links.json`, `agent-mcp.json`,
and the sandbox-worker CSP; the bridge stays frameable (no
X-Frame-Options). Update `allowed_peers`, the peer tool URL in
`agenttrust_inspector.network.json`, `links.json`, and the Inspector's
default Demo Peer URL if the final `*.pages.dev` names differ, then verify
live with the official checker.

See `LICENSE-NOTES.md` for attribution. `_upstream-agentic-web/` is a local
reference clone only (git-ignored, never publish it).
