/**
 * The dock page registry the frame resolves page ids against.
 *
 * Why it is a module of its own
 *   Three consumers need the same registry: the frame that renders it, the top
 *   bar's "settings" check, and the terminal page registration. Building it inside
 *   the entry point made the entry the only place a page could be registered; a
 *   module keeps that list in one place as the catalogue grows.
 */

import { createDockPageRegistry, navPage, patternsPage } from "@haruyuki/ui";

import { desktopContextPage } from "./context-page-host.js";
import { desktopConversationPage } from "./conversation-page-host.js";
import { DESKTOP_DOMAIN_PAGES } from "./pending-page-host.js";
import { settingsPage } from "./settings-page-host.js";

/** The dock registry is fixed for the app's lifetime; samples stand in for real pages. */
export const frameRegistry = createDockPageRegistry();

// The pages are registered one by one rather than through
// `registerSamplePages`: the conversation page is the desktop's presentation of
// the shared page, so its definition already carries a zone and must be
// registered in the sample's place. Registering the shared page first and then
// the desktop one would throw on the duplicate id, and `registerSamplePages`
// cannot be told to skip one.
//
// The shared `tree` sample is deliberately not registered. It never showed a real
// file tree in this shell, and a page picker row for a page the desktop cannot
// fill was a promise the app did not keep. A saved layout that still names the id
// keeps it: the id stays in the frozen catalogue, so the document remains valid
// and the frame draws its unknown-page placeholder where the sample used to be.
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
