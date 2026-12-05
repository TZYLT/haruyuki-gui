/**
 * Vite config for the initial-check fixture entry.
 *
 * The entry lives under `fixtures/`, where Node's resolution would find no
 * `react`: the repository installs React into `packages/ui/node_modules`
 * (pnpm's isolated layout), so a bare `import "react"` from this directory
 * resolves to nothing. The alias below points every React specifier the entry
 * and the pages use at that one installation, which also keeps a second copy of
 * React out of the bundle.
 *
 * Only the specifiers this fixture graph can import are listed. A page that
 * gained `react-dom/server` (say) would fail loudly at build time instead of
 * silently resolving a second copy, which is the direction a fixture harness
 * wants: a build error names the missing alias, a duplicate React fails at run
 * time with hooks that belong to another dispatcher.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const uiModules = path.resolve(here, "../../../packages/ui/node_modules");
const react = path.join(uiModules, "react");
const reactDom = path.join(uiModules, "react-dom");

export default {
  resolve: {
    alias: [
      { find: /^react$/, replacement: path.join(react, "index.js") },
      { find: /^react\/jsx-runtime$/, replacement: path.join(react, "jsx-runtime.js") },
      { find: /^react\/jsx-dev-runtime$/, replacement: path.join(react, "jsx-dev-runtime.js") },
      { find: /^react-dom$/, replacement: path.join(reactDom, "index.js") },
      { find: /^react-dom\/client$/, replacement: path.join(reactDom, "client.js") },
    ],
  },
};
