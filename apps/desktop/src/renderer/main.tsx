/**
 * The renderer entry: the assembly order of the window.
 *
 * What this file owns
 *   Read the boot parameters (`boot.ts`), wrap every route in the display
 *   preferences provider, install the bridge subscriptions (`terminal-wiring.ts`),
 *   and mount `<Shell />`. The stores live in `stores.ts`, the boundaries in
 *   `boundaries.tsx`, the failure route in `runtime-gate-view.tsx`, and the shell tree
 *   in `shell.tsx`; a change inside one of them should not need to touch the order
 *   here.
 *
 * Why the bridge subscription is imported for its side effect
 *   The subscriptions, the router and the terminal page wiring have to be in place
 *   before the first render: a page that mounted against a half-wired shell would
 *   show its empty state and never learn that frames were already arriving. That is
 *   what the `./terminal-wiring.js` import between the others is for.
 *
 * Why the theme and density are applied in `boot.ts`
 *   Both arrive in the URL the main process loaded, and both have to be in place
 *   before the first paint so the window never flashes one setting and then moves.
 *   The renderer has no `process` (sandboxed, `contextIsolation: true`) and no access
 *   to the settings or preferences file, so deciding them here would be a second
 *   source of truth for a value the main process also needs for the window's
 *   background. A stored display preference rides in the same URL, and the provider
 *   below keeps a change made in a page applied and written back through the
 *   preferences channel.
 *
 * History
 *   This entry once mounted a sample page: it was the fixture that proved a page
 *   built from the shared component package renders inside the sandboxed renderer
 *   under the real CSP. The frame replaced it, and the sample page remains reachable
 *   on its own.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { boot, container, shellBridge } from "./boot.js";
import { DisplayPrefsHost } from "./display-prefs-host.js";
import { RenderMathHost } from "./render-math-host.js";
import { SystemReminderHost } from "./system-reminder-host.js";
// Imported for the side effect alone: the bridge subscriptions have to be installed
// before the first render, so no page definition ever sees a half-wired shell.
import "./terminal-wiring.js";
// Imported for the side effect alone: the workspace reads have to be installed
// before the frame mounts, so the file tree's two surfaces never ask a store that
// nobody gave a source.
import "./workspace-tree-wiring.js";
import { Shell } from "./shell.js";

createRoot(container).render(
  <StrictMode>
    {/*
     * The display preferences wrap every route: the theme and density the boot URL
     * resolved are the first paint, and this provider is what keeps a change from
     * one of the pages -- the gallery's switches -- applied to the document and
     * written to the preferences file. A route that mounted outside it would offer
     * controls that throw rather than switch.
     */}
    <DisplayPrefsHost
      bridge={shellBridge ?? null}
      initial={{ theme: boot.theme, themePreset: boot.themePreset, fontScale: boot.fontScale }}
    >
      {/*
       * The render-math preference wraps every route for the same reason: the
       * Markdown leaf sits below the block list, the reading layout and the
       * conversation page, so a prop would have to be forwarded by every layer
       * that does not read it. The boot URL's value is the first frame; the read
       * at open confirms it.
       */}
      <RenderMathHost bridge={shellBridge ?? null} initial={boot.renderMath}>
        <SystemReminderHost>
          <Shell />
        </SystemReminderHost>
      </RenderMathHost>
    </DisplayPrefsHost>
  </StrictMode>,
);
