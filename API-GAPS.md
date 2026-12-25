# API gaps

No open gaps. dispatchr targets the [rostr API](https://github.com/frankjoshua/rostr/blob/main/openapi.yaml)
including the features shipped in `0bf41df`. The server publishes its contract at `GET /openapi.yaml`.

Closed numbers are not reused:

- **1, 8, 9, 10:** host and channel labels, T3 Code support, `NodeHost.reads`, and initial status events.
- **2, 3:** newest-first event pages with `prev`/`before`, the first page's `next` for SSE, and
  `AgentView.status_since` for the current interval even after log pruning.
- **4, 5:** non-buffered SSE and event payloads discriminated by `type`.
- **6, 11:** `AgentView.current_session` for billing and cursor-paged usage, including large single hours.
- **7:** revisioned personal settings at `GET` and `PUT /v1/me/preferences/dispatchr`.
- **12:** subscription limits per provider account at `GET /v1/limits`. Older servers answer 404 and the
  Limits panel says so.

For a new gap, describe what the viewer needs, why the current API cannot provide it, and the
proposed API shape. Resolve it in rostr rather than reaching into a host or database.
