# License and attribution notes

- AgentTrust Inspector and Demo Peer code in `inspector/`, `demo-peer/` and
  `tools/` was written for this project (original browser runtime, audit
  logic, UI and validators). No upstream runtime code is copied into either
  site in this Stage 1 local build.
- The design follows the public Open Agentic Web MVP spec and file formats
  from https://github.com/cognizant-ai-labs/agentic-web (Apache License 2.0;
  a local reference clone may exist in `_upstream-agentic-web/`, which is
  git-ignored and must not be published as part of this project).
- If the official reference runtime is adopted later, copy it unchanged with
  its license/attribution and re-run the official conformance checker before
  claiming conformance.
- No API keys are embedded anywhere in the published sites. The only
  key-shaped string in the repo is a labelled fake example inside
  `demo-peer/broken-sample/`, a teaching fixture that is not a credential.
