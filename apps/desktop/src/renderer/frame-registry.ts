/**
 * The dock page registry the frame resolves page ids against.
 *
 * Why it is a module of its own
 *   Three consumers need the same registry: the frame that renders it, the top
 *   bar's "settings" check, and the terminal page registration. Building it inside
 *   the entry point made the entry the only place a page could be registered; a
 *   module keeps that list in one place as the catalogue grows.
 */

import { DOCK_CAPABILITIES, createDockPageRegistry, navPage, patternsPage } from "@haruyuki/ui";

import { desktopConcurrencyPage } from "./concurrency-page-host.js";
import { desktopContextPage } from "./context-page-host.js";
import { desktopConversationPage } from "./conversation-page-host.js";
import { desktopFilesPage } from "./files-page-host.js";
import { DESKTOP_DOMAIN_PAGES } from "./pending-page-host.js";
import { settingsPage } from "./settings-page-host.js";
import { desktopViewerPage } from "./viewer-page-host.js";

/**
 * What this shell's frame can satisfy.
 *
 * The shared defaults deny the terminal and the file tree because the frame library
 * owns neither; this shell ships both as real pages, so both flags are raised here
 * rather than by a fallback registration. A page that declares `requires` is
 * therefore registered on its declaration, and a registry that lost a capability
 * would hide the entry rather than register a page whose requirement is a lie.
 */
const DESKTOP_CAPABILITIES = {
  ...DOCK_CAPABILITIES,
  terminal: true,
  fileTree: true,
} as const;

/** The dock registry is fixed for the app's lifetime; samples stand in for real pages. */
export const frameRegistry = createDockPageRegistry({ capabilities: DESKTOP_CAPABILITIES });

// The pages are registered one by one rather than through
// `registerSamplePages`: the conversation page is the desktop's presentation of
// the shared page, so its definition already carries a zone and must be
// registered in the sample's place. Registering the shared page first and then
// the desktop one would throw on the duplicate id, and `registerSamplePages`
// cannot be told to skip one.
//
// The shared `tree` sample is deliberately not registered: it drew invented rows
// and never showed a real file tree. The shell's own project tree takes that id
// instead (see the workspace surfaces below), so a saved layout that names the id
// now opens the real page rather than the unknown-page placeholder.
frameRegistry.register(navPage);
frameRegistry.register(desktopConversationPage);
frameRegistry.register(patternsPage);
frameRegistry.register(settingsPage);
// The context page is a real page, not a sample: it reads the engine's own report
// through the boundary in `context-page-host.tsx`. Registering it is what puts it
// in the page picker and lets any control open it by id.
frameRegistry.register(desktopContextPage);
// The domain pages: the shared bodies with this build's explicit not-wired ports.
// Registering one is the whole entry point: the picker lists every registered main
// page, and a control opens an id the registry resolves. A page left unregistered
// would be a row that draws the unknown-page placeholder, so the body and the
// registration ship together.
for (const page of DESKTOP_DOMAIN_PAGES) {
  frameRegistry.register(page);
}

// The workspace surfaces that replace the removed samples: the real project file
// tree, the file viewer it opens, and the concurrent-work page. Each is a main-area
// page placed by this shell, so the shared definition carries no zone and the dock
// would have no entry for it without this registration.
frameRegistry.register(desktopFilesPage);
frameRegistry.register(desktopViewerPage);
frameRegistry.register(desktopConcurrencyPage);
