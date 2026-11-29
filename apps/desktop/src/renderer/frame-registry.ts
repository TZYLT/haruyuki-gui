/**
 * The dock page registry the frame resolves page ids against.
 *
 * Why it is a module of its own
 *   Three consumers need the same registry: the frame that renders it, the top
 *   bar's "settings" check, and the terminal page registration. Building it inside
 *   the entry point made the entry the only place a page could be registered; a
 *   module keeps that list in one place as the catalogue grows.
 */

import { createDockPageRegistry, registerSamplePages } from "@haruyuki/ui";

import { settingsPage } from "./settings-page-host.js";

/** The dock registry is fixed for the app's lifetime; samples stand in for real pages. */
export const frameRegistry = createDockPageRegistry();

registerSamplePages(frameRegistry);
frameRegistry.register(settingsPage);
