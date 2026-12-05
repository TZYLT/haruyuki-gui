# Initial-check fixture entry

A browser entry that mounts the real shared page bodies with local fixture data,
so each page's states can be captured as images without an engine, a socket or a
running shell.

```
fixtures/page/initial-check/
  index.html        the document; one viewport-sized host box, nothing else
  vite.config.mjs   points React at the copy installed under packages/ui
  data.ts           synthetic readings, one per state the pages draw
  scenarios.tsx     the page bodies, mounted with that data
  main.tsx          reads ?scenario=<page>:<arm> and mounts one of them
```

The harness that drives it is `scripts/ui-e2e/initial-check.mjs`, and the list of
images it captures is `scripts/ui-e2e/initial-check-scenarios.mjs` -- imported by
both the harness and `main.tsx`, so the page the harness opens and the file name
it writes cannot describe different states. The measurement, focus and capture
helpers live in `scripts/ui-e2e/initial-check-checks.mjs`, and the Markdown report
is rendered by `scripts/ui-e2e/initial-check-report.mjs`.

The search arms are not handed a finished result: the harness tabs to the page's
own query field, types the query from the matrix and presses Enter, so a search
image shows the words the reader typed beside the result they produced instead of
a result set next to an empty field.

```bash
node scripts/ui-e2e/initial-check.mjs --out _research/ui-initial-check
```

That writes one PNG per scenario plus `REPORT.md` and `manifest.json` into the
output directory. `--headful` watches the run, `--edge <path>` names a
Chromium-family browser outside the standard install locations, and
`--only <page>` captures one page while iterating.

## Why the React alias

The entry lives below `fixtures/`, where Node's resolution finds no `react`: the
workspace installs React into `packages/ui/node_modules` (pnpm's isolated
layout). `vite.config.mjs` aliases the specifiers this graph can import at that
one installation. A page that gained a new React entry point would fail at build
time with a missing alias, which is the loud failure a fixture harness wants
rather than a second React copy failing later with hooks that belong to another
dispatcher.

## What it is not

Not a demo page, not a storybook, and not part of the product build: nothing
imports it except the harness. The pages are mounted exactly as a shell mounts
them -- same components, same stylesheets, same tokens -- and the injected values
are the only thing this directory decides.
