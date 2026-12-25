# dispatchr

A game-like place to watch your coding agents work. Each computer is an island, each agent a
building with its character out front, and what they are doing right now is something you can see:
who is working and for how long, who is blocked and waiting on you, who just finished.

## Try it

[Try the live demo](https://frankjoshua.github.io/dispatchr/) in your browser.

To run it yourself, use [Node.js](https://nodejs.org/) 22.12+, 24, or 26+ and npm from the checkout:

```bash
npm ci && npm run demo
```

Open **http://localhost:5180**. Watch the fictional org below work, block, finish and spend.
No rostr server, token or `.env` needed. Use **Settings → Theme** to change the look.

![dispatchr's Cubicles theme: two office floors of a made-up org, departments as carpeted areas, each agent a cubicle with its worker, name plates and merge-request badges over the desks, the units list on the right and the event log on the left](docs/cubicles.webp)

*A made-up org: two computers, three spaces, teams with their leads. The Cubicles theme; Neon city,
Farm and Lab show the same agents another way.*

| Neon city | Farm | Lab |
|---|---|---|
| ![The same org as a neon city: towers on floating islands](docs/neon.webp) | ![The same org as a farm: barns, fields and farmers](docs/farm.webp) | ![The same org as a lab: instrument columns and scientists](docs/lab.webp) |

dispatchr is a client of [rostr](https://github.com/frankjoshua/rostr), a registry for long-running
coding agents (Claude Code, Codex, Pi, omp) on one or more computers: in
[herdr](https://github.com/herdrdev/herdr) terminal panes, or as threads in
[T3 Code](https://github.com/pingdotgg/t3code). rostr knows which agents exist, where, and what each
is doing; dispatchr reads all of it through rostr's REST API and event stream and draws it. It never
talks to herdr, T3 Code or the agents itself.

Status: v0. dispatchr observes agents and schedules. Its only write is to your own dispatchr settings.

## Run it

To watch real agents, you also need access to a running [rostr](https://github.com/frankjoshua/rostr)
server with at least one enrolled computer and visible agents. If you don't have one, use the demo above.

1. Run `npm ci` in the checkout (skip this if you already ran the demo).
2. Run `cp .env.example .env`, then **edit `.env`** and fill in one of the two configurations below.
   The blank template cannot start the live app.
3. Stop the demo if it's running, then run `npm run dev` and open **http://localhost:5180** in your browser.

Two ways to reach rostr, never both:

- **Direct, as yourself:** Set `VITE_ROSTR_URL` to the full rostr URL (including `https://`) served
  to your tailnet. Leave `ROSTR_URL` and `ROSTR_TOKEN` blank. Open dispatchr in a browser that can
  reach that tailnet. rostr must include the exact dispatchr origin, `http://localhost:5180` by
  default, in its server-side `ROSTR_CORS_ORIGINS`. Each viewer sees what their own grants allow;
  **Settings** shows who rostr takes you for.
- **Through a token:** Leave `VITE_ROSTR_URL` blank and set `ROSTR_URL` to the full rostr URL as seen
  from the machine running `npm run dev`. Set `ROSTR_TOKEN` to a bearer token from that server;
  a viewer token is enough. The dev server proxies `GET /v1/*` with that token, so no CORS setting
  is needed and everyone using dispatchr sees what the token sees. The proxy rejects writes, so
  preferences stay in the browser. rostr disables buffering on `/v1/stream`.

To open it from other devices on a tailnet, put the dev server behind `tailscale serve`
(`tailscale serve --bg --https=<port> http://127.0.0.1:5180`), add the machine's tailnet name to
`DISPATCHR_ALLOWED_HOSTS` in `.env` (Vite refuses Host names it does not know), and, in the direct
mode, that `https://` origin to rostr's `ROSTR_CORS_ORIGINS`.

`npm run check` type-checks; `npm test` runs the game rules' unit tests without needing a server or
`.env`; `npm run build` writes a static `dist/` with no token in it.

## Serve it

`deploy/` builds the site into a small nginx container (`deploy/docker-compose.yml`, on
`127.0.0.1:${DISPATCHR_PORT:-8790}`). The site holds no token: the browser reaches rostr itself. The
container sends a Content-Security-Policy that lets the page talk only to itself and to the rostr
address it was built with.

- **Its own tailnet name** (`https://dispatchr.<tailnet>.ts.net/`): add `deploy/tailscale.yml`, a
  Tailscale container that joins the tailnet as its own device and serves the site, with no Tailscale
  needed on the host: `docker compose -f deploy/docker-compose.yml -f deploy/tailscale.yml up -d --build`.
  Approve the device once at the login URL in `docker logs dispatchr-tailscale` within 15 minutes (or
  set `TS_AUTHKEY`); the login is kept and reused on restarts.
  Build with `VITE_ROSTR_URL` set to rostr's tailnet address, and add
  `https://dispatchr.<tailnet>.ts.net` to rostr's `ROSTR_CORS_ORIGINS`.
- **A path beside rostr** (no second device): build with `DISPATCHR_BASE=/map/` and add the path on
  rostr's host, `tailscale serve --bg --set-path /map http://127.0.0.1:8790`. Same origin as rostr, so
  no CORS origin is needed.

Either way every viewer is who Tailscale says they are and sees only their own grants.

To host the fictional org instead, run `npm run build:demo` and serve the contents of `dist-demo/`
as a static site. The same output works at `/` or under a subdirectory, with no rostr configuration.

## What you see

[docs/guide.md](docs/guide.md) describes every part in full; [GLOSSARY.md](GLOSSARY.md) names them.
In short:

- **The map.** Computers are islands, spaces are districts, teams are fenced blocks around their
  lead, and each agent is a place (a tower, a crop plot, an instrument column, a cubicle) with its
  character. A working agent's place grows the longer its current run goes on and its character
  carries work to the computer's base; a blocked one waves at you; one rostr reports asleep goes
  home; a missing one leaves a ghost. Recently active agents are bright,
  the rest dim. Packing hides long-quiet agents from the map and units list, not from search.
- **Live.** Every rostr event plays on the map as it happens (launches beam in, status changes ring,
  spend flies into the roof as embers, coins, drops or banknotes).
- **Badges.** Where an agent runs reports tokens for it (a merge request's state, a
  task's title); you decide in ⚙ → Badges… which become badges over its place, with what icon, colour
  and urgency. Artifacts an agent published and schedules that target it show as counts you can open.
- **Selecting and opening.** Tap an agent on the map or in the units list to select it. Double-tap
  on the map or in the units list to open its web terminal or T3 Code thread.
  In search, choose the name to open it or **Select** to stay on the map. **Show info** opens the
  unit card: team, folder, session, model and effort, channels, spend and recent events.
- **Inbox.** The left panel sorts agents the way T3 Code's sidebar does. Agents waiting on you
  (done, blocked or carrying an alarm badge) come first. Below them are folding Working, Snoozed and
  Settled shelves. Click a row to open the agent and fly to it.
- **Panels.** The inbox on the left; the units list, Spend, Upcoming (rostr's schedule inventory)
  and Limits (how much of each AI subscription is used, and when it resets) on the right; tabs on a phone.
- **Themes.** Neon city, Farm, Lab and Cubicles: the same data, drawn by a different painter.
- **Model characters.** In ⚙ → Model characters…, preview and assign any of eight characters to
  model names or wildcard patterns. Unrecognized models get a consistent character by tier or family.
  Cubicles also shows effort through posture and a desk block.
- **Service markers.** The letter on a name plate or units-list row identifies the AI service,
  independently of the character. **Filter → Services** and **Spend → By Service** use the same grouping.
- **Yours.** In direct mode your theme, display options, filters, folds, badge rules and character
  assignments follow your rostr identity. The demo and token proxy use browser
  storage only. See [Settings](docs/guide.md) for migration and conflict handling.

### Keys

| Key | Does |
|---|---|
| `/`, `Ctrl+K`, `⌘K` | Search agents; Enter opens the highlighted agent's web terminal or thread |
| `.` `,` | Next and previous agent in the inbox |
| `>` | Next agent waiting on you |
| `F` | Fit the map to the agents |
| `I` | Show or hide the selected agent's unit card |
| `[` `]` | Fold the left and right panels |
| `Esc` | Close what is open; with nothing open, clear the selection |

## Layout

Data → game rules → engine → presentation and panels. Rules never draw; the engine never fetches.

- **Data:** `src/api.ts` and `src/http.ts` (REST, SSE over fetch) · `src/events.ts` (wire event guards) ·
  `src/store.ts` (snapshot, event history, live
  stream) · `src/usage.ts` (current-session spend, live deltas) · `src/schedule-store.ts` and
  `src/schedule-types.ts` (schedule inventory) · `src/limits-store.ts` · `src/types.ts`, `src/data.ts` (API shapes and guards) ·
  `src/settings.ts`, `src/character-settings.ts`, `src/filter.ts` (viewer choices) ·
  `src/preferences.ts`, `src/preference-api.ts`, `src/storage.ts` (sync and local cache).
- **Game rules** (pure, unit-tested): `src/presence.ts` and `src/recency.ts` (packing, light,
  ordering) · `src/runs.ts` and `src/stack.ts` (a run's working time and the height it gives) ·
  `src/teams.ts` (team nesting) · `src/badges.ts` (badge rules) · `src/attention.ts` and `src/inbox.ts`
  (who needs you, and the inbox's sections) · `src/nameplate.ts` (short names) · `src/search.ts` ·
  `src/inference.ts` (model cast and effort tier) · `src/service.ts` (service markers and aliases) ·
  `src/hosts.ts` (host capabilities) · `src/artifacts.ts` · `src/schedule-rules.ts`
  (evidence-aware timing) · `src/limits.ts` (pace and time left) · `src/presence-state.ts` (applies the rules to the stores for the map and
  panels).
- **Engine:** `src/map.ts` (canvas renderer, camera, input, event effects) · `src/world.ts` (where
  islands, districts and places go) · `src/effects.ts` (bounded effect queues) · `src/framing.ts`
  (Fit's camera) · `src/shapes.ts` (what each place covers, so taps land on what is drawn) ·
  `src/drawing.ts` (shared drawing primitives) · `src/sprites.ts` (art in `public/art/`).
- **Presentation:** `src/theme.ts` (themes and palettes) · `src/painters.ts` (what a painted theme
  draws) · `src/farm.ts`, `src/lab.ts`, `src/cubicles.ts` and their matching stylesheets (the painted
  themes) · `src/map.ts` (Neon city) · `src/style.css` (base and shared styles) · `src/icons.ts`
  (badge icons) · `src/format.ts` (colours by meaning, event wording).
- **Panels:** `src/ui.ts` (top bar, lists, unit menu and card) · `src/dom.ts` (live controls) ·
  `src/inbox-panel.ts` · `src/spend.ts` ·
  `src/schedule-panel.ts` (Upcoming) · `src/limits-panel.ts` · `src/artifact-panel.ts` · `src/badge-editor.ts` ·
  `src/legend.ts` · `src/model-character-editor.ts` · `src/tabs.ts` (shared and own tabs for links).
- `src/main.ts` plugs in the HTTP adapter or the offline demo source (`src/demo.ts`);
  `vite.config.ts` is the dev proxy; `deploy/` the container.

## Contract with rostr

- API: rostr's `openapi.yaml` (also served by every rostr server at `GET /openapi.yaml`). dispatchr
  reads `/v1/me`, `/v1/nodes`, `/v1/agents`, `/v1/spaces`, `/v1/events`, `/v1/usage`, `/v1/schedules`, `/v1/limits`
  and `/v1/stream`. It uses `GET` and `PUT /v1/me/preferences/dispatchr` for personal settings.
  Use rostr `0bf41df` or newer; see [API-GAPS.md](API-GAPS.md).
- Auth: the viewer's own Tailscale identity at rostr's tailnet address (direct mode), or a bearer
  token the dev server adds (proxy mode). `GET /v1/me` says which.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the rules the code is built by; report security problems as
[SECURITY.md](SECURITY.md) says.

## Licence

[MIT](LICENSE). The sprites and textures in `public/art/` were generated for dispatchr with an image
model ([public/art/README.md](public/art/README.md) says how) and come under the same licence. The
fonts are under the SIL Open Font License: Rubik in `public/fonts/` with its notice, the others from
the `@fontsource` packages.
