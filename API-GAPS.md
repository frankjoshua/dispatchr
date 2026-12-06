# API gaps

What dispatchr needs from [rostr](https://github.com/frankjoshua/rostr) that its API (`openapi.yaml`
there, also served by every rostr server at `GET /openapi.yaml`) does not offer yet, with the
workaround in place. Each item is a proposal for rostr; dispatchr works around it until rostr ships it.
A gap keeps its number, and leaves this list when rostr closes it: 1 (a display label for where an agent
runs and for each channel), 8 (agents outside herdr, such as T3 Code threads) and 9 (what a host reports
of an agent's work) are closed.

## 2. No way to read the newest events first

- **What:** `GET /v1/events` only pages forward from `since`. To show the last N events (the feed, an
  agent's recent events), a client has to page the whole visible log from seq 0.
- **Why:** start-up time and traffic grow with the log (90 days by default) though the UI shows the
  last few hundred.
- **Shape wanted:** `GET /v1/events?before=<seq>&limit=N` returning the page that ends just before
  `before` (or the newest page without it), same `EventPage` shape plus `prev` to keep paging back;
  works with `agent=` and `space=`.
- **Workaround:** dispatchr pages from 0 (1000 per page) at start and keeps the newest 5000 in memory.

## 3. No "since when" on an agent's status

- **What:** `AgentView.status` has no timestamp. `/health` computes `running_since`/`missing_since`
  internally but the agent views do not expose them.
- **Why:** "working for 14 m", "missing for 2 h" is the first thing an observer asks.
- **Shape wanted:** `status_since: { type: [string, 'null'] }` on `AgentView` (time of the last status
  change, or of creation).
- **Workaround:** the `at` of the newest `status_changed` event for the agent in the loaded log; blank
  when there is none.

## 4. The event stream is held back behind a buffering proxy

- **What:** over HTTP/1.1, a TLS proxy in front of rostr may hold small SSE frames until a
  buffer fills (a fresh `GET /v1/stream?since=<last>` sends nothing for seconds; over HTTP/2, or once
  enough bytes are queued, the frames arrive at once). Vite's dev proxy speaks HTTP/1.1 only.
- **Why:** the map must react when an event happens, not when a buffer fills.
- **Shape wanted:** the stream response sets `X-Accel-Buffering: no` (honoured by nginx/openresty),
  and the deploy docs mention `proxy_buffering off` for `/v1/stream`.
- **Workaround:** the dev server forwards `/v1/stream` to an `https` rostr over HTTP/2
  (`vite.config.ts`).

## 5. Event payloads are untyped in the contract

- **What:** `Event.data` is `{ type: object }`, described in prose, with a schema for only a few types
  (`inference_changed`, an expired `agent_retired`, schedule events).
- **Why:** a client reads `instance_id`, `new`/`old`, `to`, `label`, `name`, `reason`, `continued`…
  from the payloads; a field renamed or left out of the prose is only found when it stops showing.
- **Shape wanted:** a `oneOf` (discriminated by `type`) of per-type data schemas, at least for
  `status_changed`, `launched`/`resumed`/`exited`/`renamed`, `address_changed`, `channel_*`,
  `agent_retired`, `agent_restored`, `session_recorded`, `node_*`.
- **Workaround:** dispatchr reads every payload field through guards (`src/data.ts`) and shows a
  generic line for anything it does not recognise.

## 6. Which session is current is not stated

- **What:** `AgentView.session_id` is null for most agents in practice, while
  `/v1/usage?by=session` shows the sessions they are spending in. Neither says which session is the
  agent's current one.
- **Why:** dispatchr shows the current session's spend; a finished session is cleared.
- **Shape wanted:** the session the node last saw where the agent runs on `AgentView` (e.g.
  `current_session`), or `current: true` on usage rows grouped `by=session`.
- **Workaround:** the recorded `session_id` when there is one, else the session with the newest usage
  hour: the last 7 days in one query for all agents, then the whole retention, per agent, for agents
  idle longer (`src/usage.ts`).

## 7. A viewer's settings cannot follow them across devices

- **What:** dispatchr's settings (badge rules, model-character assignments, theme, dimming, packing,
  sleepers) and the working loop's order live in each browser's storage. rostr has nowhere to keep
  a person's own preferences, and a viewer may only read.
- **Why:** people customize the game per person (which tokens show as badges, and how); doing it again
  on every device, and losing it with a cleared browser, defeats the point.
- **Shape wanted:** per-principal, per-app preferences: an opaque JSON document rostr never interprets,
  readable and writable only by its own principal, whatever their role (a viewer may write their own):

  ```yaml
  /v1/me/preferences/{app}:            # app: ^[a-z][a-z0-9_-]{0,31}$, e.g. dispatchr
    get:  → 200 { revision: integer, updated_at: string, value: object } | 404 (none saved yet)
    put:  body { value: object } (≤ 64 KiB as JSON), header If-Match: <revision> (absent: create only)
          → 200 { revision, updated_at, value } | 409 { revision, value } (someone saved first)
  ```

  Revisions make two devices safe: a client writes with the revision it last read, and a 409 returns
  the current document so it can merge or ask, never silently overwrite. Under a shared token every
  viewer shares one principal, so one document; per-person sign-in (Tailscale) gives each their own.
- **Workaround:** settings stay in the browser; ⚙ → Badges… exports and imports badge rules as JSON.
  Model-character assignments use the same browser-only fallback, explicitly approved for this
  feature, until rostr provides per-principal preferences.

## 10. An adopted or restored agent's first status is not in the log

- **What:** an agent rostr starts gets `status_changed` (missing → idle …) when its instance appears.
  One that is adopted or restored (`adopted`, `agent_restored`) is bound from the start and gets none:
  the log has its first `inference_changed` but not its first status. Every agent of a host that starts
  nothing (T3 Code) begins this way.
- **Why:** dispatchr follows status through the log: a run, which is how tall the agent's place stands,
  starts at the event that says working, and "working for 14 m" counts from it. A thread first seen at
  work, or reopened, has neither until its status next changes.
- **Shape wanted:** `status_changed {old: "missing", new, instance_id}` after `adopted` and
  `agent_restored`, as a started agent gets (`status_since` on `AgentView`, §3, would cover it too, and
  agents older than the log).
- **Workaround:** none. Such an agent shows its status without a time, and its place does not grow
  during that first stretch.

## 11. A usage answer over the page size is refused, with no way to read on

- **What:** `GET /v1/usage` answers 400 `bad_request` when the result would be more than 10000 rows,
  and says to narrow the request. There is no next page, and the error has no code of its own.
- **Why:** dispatchr shows each live agent's current session split by role, name and model. rostr can
  filter by space, agent or node, but not by "live agents" or "current sessions" (§6), so the split of
  every session there ever was, retired agents' too, has to be asked for; a fleet outgrows the page.
- **Shape wanted:** paging (`limit` with a cursor to continue from), or a way to ask for the current
  sessions only; and an error code of its own for the page limit, so a client can tell it from a
  malformed request.
- **Workaround:** when rostr refuses, dispatchr cuts the time range and adds the pieces up, since a row
  is a sum of hourly buckets (`usage.ts`). It remembers the cuts, so a page load pays for them once.
