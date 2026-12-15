# Contributing to dispatchr

Thanks for looking. dispatchr is small and opinionated; these are the rules it is built by.

## Set up

For local UI work without a server, see [Try it](README.md#try-it). To use your own rostr server,
follow [Run it](README.md#run-it).

For development, watch a rostr you can afford to break rather than a real one: start a server of your
own as rostr's README describes and point the dev server at it with `ROSTR_URL` and `ROSTR_TOKEN`.
rostr's test harness runs made-up computers and agents in containers without a network. For T3 Code,
run `test/harness/run t3` in a rostr checkout. A browser cannot reach the harness directly; capture
the API responses and serve them locally for browser checks.

Before opening a pull request:

```bash
npm test                 # the game rules' unit tests
npm run build            # type-checks, then builds the live site
npm run build:demo       # type-checks, then builds the static demo
```

## What dispatchr is

- **A pure rostr client.** The only write allowed is the viewer's own dispatchr preferences.
  Test it against a throwaway rostr, never a live account. The offline demo feeds fictional
  records through the same source interfaces. Neither mode talks to herdr, the agents or Buzz.
- **What the API lacks goes in [API-GAPS.md](API-GAPS.md)** (what, why, the shape wanted) as a
  proposal for rostr, with the workaround used here until rostr ships it.
- **Game mechanics are derived, never invented.** Height, light, sleep, badges and the working loop
  are all computed from rostr's data; nothing is stored elsewhere except the viewer's own settings.

## How the code is laid out

Data (`store`, `usage`) → game rules → engine (`map`, `world`, effects, camera) → presentation
(themes and their painters) and the DOM panels. Rules never draw; the engine never fetches.

- **Rules are pure modules with unit tests** (`presence.ts` and `presence.test.ts` are the model). A
  new rule comes with tests that would catch a real behaviour bug; a rule you touch that has none
  gets them.
- **60 fps on a phone.** Code that runs every frame allocates nothing it can keep. Measure a visual
  effect on a CPU-throttled phone viewport before sending it.
- **Nothing kept for the life of the tab may grow without bound.** People leave dispatchr open for
  days, often in the background, where the browser stops animation frames while events keep
  arriving.
- **Themes, effects and badges plug in** through small interfaces (`Painter`, settings), not by
  branching inside the renderer. Visual rules are the viewer's data, not code.
- **TypeScript is strict; no `any`.** Text from rostr reaches HTML only through `esc`, and a URL from
  rostr becomes a link only after an http(s) check.
- **Use the names in [GLOSSARY.md](GLOSSARY.md)** in code, docs and discussion.
- **No hostnames, tokens or people** in code, fixtures or screenshots: use made-up names.

`CLAUDE.md` holds the same rules for coding agents.

## Reporting a security problem

See [SECURITY.md](SECURITY.md).
