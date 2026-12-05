/**
 * The dock page registry the frame resolves page ids against.
 *
 * Why it is a module of its own
 *   Three consumers need the same registry: the frame that renders it, the top
 *   bar's "settings" check, and the terminal page registration. Building it inside
 *   the entry point made the entry the only place a page could be registered; a
 *   module keeps that list in one place as the catalogue grows.
 */

import { createDockPageRegistry, navPage, patternsPage, treePage } from "@haruyuki/ui";

import { desktopContextPage } from "./context-page-host.js";
import { desktopConversationPage } from "./conversation-page-host.js";
import { desktopSchedulePage, desktopSearchPage } from "./pending-page-host.js";
import { settingsPage } from "./settings-page-host.js";

/** The dock registry is fixed for the app's lifetime; samples stand in for real pages. */
export const frameRegistry = createDockPageRegistry();

// The samples are registered one by one rather than through
// `registerSamplePages`: the conversation page is the desktop's presentation of
// the shared page, so its definition already carries a zone and must be
// registered in the sample's place. Registering the shared page first and then
// the desktop one would throw on the duplicate id, and `registerSamplePages`
// cannot be told to skip one.
frameRegistry.register(navPage);
frameRegistry.register(desktopConversationPage);
frameRegistry.register(patternsPage);
frameRegistry.register(treePage);
frameRegistry.register(settingsPage);
// The context page is a real page, not a sample: it reads the engine's own report
// through the boundary in `context-page-host.tsx`. Registering it is what puts it
// in the page picker and lets any control open it by id.
frameRegistry.register(desktopContextPage);
// The two pages this build declares before it can fill them. Registering one is
// the whole entry point: the picker lists every registered main page, and a control
// opens an id the registry resolves. A page left unregistered would be a row that
// draws the unknown-page placeholder, so the body and the registration ship
// together.
frameRegistry.register(desktopSearchPage);
frameRegistry.register(desktopSchedulePage);
