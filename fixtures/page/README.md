# Pattern gallery screenshots

Thirty PNGs of the pattern gallery (`packages/ui/src/examples/patterns.html`),
captured by `scripts/ui-e2e/shots.mjs`: one whole-page image plus one image per
state column (empty, loading, success, error), for each of the six theme and
density combinations.

## How they were made

```bash
node scripts/ui-e2e/shots.mjs --out fixtures/page/shots
```

- Browser: Microsoft Edge, headless, driven through `playwright-core`. No
  browser is downloaded; the Edge installed on the machine is used.
- Viewport 1280x900, device scale factor 1, so one image pixel is one CSS pixel.
- Animations and transitions are frozen, the page is checked to have painted the
  state its file name claims, and every image is captured twice and must be
  byte-identical between the two captures before it is written.

`manifest.json` records the exact browser version, the viewport, the scale and
the number of images. The comparison uses that version: a browser update changes
text rendering and compositing, so images taken with another version are not
comparable and the comparison refuses to judge instead of reporting thirty false
differences.

## Comparing

```bash
node scripts/ui-e2e/shots.mjs --out <temp dir> --baseline fixtures/page/shots
node scripts/ui-e2e/shots.mjs --out <temp dir> --baseline fixtures/page/shots --report <dir>
```

Images are paired by file name, never by order, and compared as bytes: the
result is `same`, `different`, `missing` or `extra` per file. Exit codes are 0
for identical, 1 for any difference, and 2 when the comparison could not run (no
browser, missing or unreadable baseline, or a browser version that differs from
the recorded one). `--report` copies each differing pair into a directory for a
person to look at; the baseline itself is only ever read.

This is a per-machine reference, not a cross-platform guarantee. The bytes come
from one Edge version on one operating system; another machine is expected to
produce different bytes for reasons that are not this repository's code. Run the
capture on the machine you intend to compare on, and re-record the baseline
there when the browser version changes.
