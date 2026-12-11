/**
 * The pages this panel can draw.
 *
 * The panel shows one page at a time, and the editor is the dock, so the set here
 * is not "every page a layout document might name" but "the pages this webview
 * has a body for". Every entry is the shared page layer's own definition: the
 * panel contributes the host, never a second copy of a page.
 *
 * Why the registry is built once per module instance
 *
 *   `register` throws on a duplicate id, which is the right rule for the layer:
 *   two bootstraps in one registry means the panel mounted twice, and swallowing
 *   it would leave a broken mount looking correct. This module therefore owns the
 *   call site rather than the rule -- it builds the registry on the first request
 *   and hands the same one out afterwards, so a hot reload that re-runs a module
 *   asking for it cannot register a second time.
 *
 * Why only these pages
 *
 *   A page is registered when this shell can name a body for it. The navigation
 *   rail, the file tree and the viewer are declared in the shared catalogue but
 *   have no body here yet; registering one would put an id in the panel's picker
 *   that draws nothing. Registering a page is therefore a statement about this
 *   build, not about the catalogue. The domain pages qualify because the shared
 *   layer exports a definition for each of them; a page whose transport this
 *   shell has not wired yet draws the catalogue's "not wired in this build"
 *   statement, which is the same honest page the desktop shell draws.
 *
 *   The order is not repeated here. {@link PANEL_PAGE_DECLARATIONS} is the one
 *   list the extension host reads too -- it labels the picker rows and titles the
 *   editor tabs -- so a page added there appears in all three places at once and
 *   a page missing from the map below is a compile error rather than a picker row
 *   that opens a tab drawing the unknown-page placeholder.
 *
 * Why the context page carries no wrapper here
 *
 *   Its body reads the figures from a provider, and a body drawn without one
 *   throws rather than inventing zeroes. The provider is mounted by the panel
 *   around the page host (`./context-page-host.js`), because the reading belongs
 *   to the conversation the document is showing rather than to the page's
 *   definition; this registry contributes the shared definition itself, with its
 *   id, title and instance rule unchanged.
 *
 * Why the search page carries one
 *
 *   The shared body owns a state and no transport: it hands a query to whoever
 *   mounted it. This shell's mount is `withSearchPageContainer`, which draws the
 *   shared body over the panel's own channel and applies the answers the host
 *   posts. Registering the shared definition here would mount a search field
 *   wired to nothing, so the wrapper is what makes the page reachable; the id,
 *   title and instance rule still come from the shared definition, exactly as
 *   the settings page's wrapper keeps them.
 *
 * Why the memory page carries one too
 *
 *   Memory has the same gap for the same reason: the shared body draws a folder,
 *   a reader and a history from an injection it is handed, and the definition
 *   this build ships mounts it with a disconnected link and no verbs. The
 *   wrapper supplies the panel's channel, the scope the host states and the
 *   three reads, so a reader reaches the engine's memory folder instead of the
 *   build's "wired to nothing" sentence. The id, title and single-instance rule
 *   again stay the shared definition's.
 *
 * Why the topic page carries one too
 *
 *   The shared definition names the page and draws the body with no source; the
 *   list it shows is a reading of one conversation, and this shell's panel is
 *   the side that may ask for it. The wrapper supplies the panel's channel, so a
 *   reader sees the conversation's topics rather than the catalogue's "no topic
 *   source" statement, and the id, title and single-instance rule still come
 *   from the shared definition.
 *
 * Why the dream page carries one too
 *
 *   Dream has the same gap: the shared body draws a status, a settings reading
 *   and a note queue from verbs it is handed, and the shared definition mounts
 *   it with none. The wrapper supplies the panel's channel and the pair the host
 *   confirmed, so a reader reaches the engine's dream state instead of a column
 *   of unknowns, and no request leaves the document before that pair is stated.
 *
 * Why the conversation page carries one too
 *
 *   The shared definition mounts the conversation body with no way to be told "scroll
 *   to this message", so a search result could only ever open the conversation at its
 *   newest page. The wrapper supplies the panel's half of the pointer the host proved:
 *   it listens for the one message that names the message, pages the page's own feed
 *   until that message is drawn, and marks and focuses its turn. The id, title and
 *   instance rule stay the shared definition's.
 *
 * Why the schedule page carries one too
 *
 *   The shared definition mounts the schedule body with one port that can only
 *   fail, so a reader sees "not wired in this build" over a page whose whole
 *   purpose is to list, create and change tasks. The wrapper supplies this
 *   document's channel, so the body reaches the host's confirmed conversation:
 *   the host reads, writes, and reads back after every write, while the document
 *   owns only the pending calls and the shape checks. The id, title and
 *   single-instance rule again stay the shared definition's.
 *
 * Why the concurrent-work page carries one too
 *
 *   The shared definition mounts the body with an injection it is handed and
 *   none is supplied, so a reader would get the catalogue's "nothing to read"
 *   state over a page whose whole purpose is the queue behind the conversation
 *   and the runs delegated from it. The wrapper supplies this document's channel
 *   and the sentences the catalogue carries, so the body reaches the host's
 *   confirmed conversation: the host subscribes to the engine's queue and run
 *   list, answers the one command the page may send, and forwards the engine's
 *   reason a queued row left. The id, title and single-instance rule stay the
 *   shared definition's.
 *
 * Module scope is the right lifetime because a webview document is one panel
 * session: a reload gets a fresh module instance and a fresh registry, which is
 * the rule the panel's transport follows too. Nothing here outlives the panel.
 */

import {
  concurrencyPage,
  contextPage,
  conversationPage,
  createPageRegistry,
  dreamPage,
  memoryPage,
  patternsPage,
  schedulePage,
  searchPage,
  settingsPage,
  topicsPage,
  type PageDefinition,
  type PageRegistry,
} from "@haruyuki/ui";

import { PANEL_PAGE_DECLARATIONS, type PanelPageId } from "../shared/panel-pages.js";
import { SETTINGS_PAGE_AVAILABLE } from "../shared/settings-panel.js";
import { withConcurrencyPageContainer } from "./concurrency-page-container.js";
import { withConversationRevealHost } from "./conversation-reveal-host.js";
import { withDreamPageContainer } from "./dream-page-container.js";
import { withMemoryPageContainer } from "./memory-page-container.js";
import { withSchedulePageContainer } from "./schedule-page-container.js";
import { withSearchPageContainer } from "./search-page-container.js";
import { withSettingsHome } from "./settings-page-host.js";
import { withTopicPageContainer } from "./topic-page-container.js";

/** Built on the first request; `null` until then so a failure is not cached. */
let registry: PageRegistry | null = null;

/**
 * The registry every consumer in this webview shares.
 *
 * @returns the panel's registry, with its pages registered
 */
export function createRegistry(): PageRegistry {
  if (registry !== null) return registry;

  const next = createPageRegistry();

  for (const page of PANEL_PAGES) {
    next.register(page);
  }

  // The settings page is conditional: its entry exists only when the host has
  // the page to open. It is therefore registered here rather than in the
  // unconditional list a picker reads. The wrapper adds this shell's home
  // section above the shared body; the shared body's actions arrive with the
  // host's action binding.
  if (SETTINGS_PAGE_AVAILABLE) {
    // The shared definition declares no params; the registry's generic record is
    // wider. The page reads its subject from the injection, not from params, and
    // the wrapper keeps that contract.
    next.register(withSettingsHome(settingsPage as PageDefinition));
  }

  registry = next;

  return registry;
}

/**
 * The pages every build draws, in the order a picker should list them.
 *
 * Registration order is the reading order the registry preserves, so the
 * conversation -- the page a user comes for -- comes first and the gallery,
 * which is a reference sheet, after it; the context page follows it because it
 * reads one conversation. The settings page is not here: it is registered by
 * {@link createRegistry} only when this host has a page to open, so a build
 * without one does not advertise a tab it cannot draw.
 *
 * The declarations are the source of the ids, and this map is the source of the
 * bodies. Typing it as a total record over the declared ids is what makes the two
 * lists impossible to grow apart: a new declaration without a body does not
 * compile, and a removed one leaves an excess property.
 */
const PANEL_PAGE_DEFINITIONS: Readonly<Record<PanelPageId, PageDefinition>> = {
  conversation: withConversationRevealHost(conversationPage),
  patterns: patternsPage,
  context: contextPage,
  search: withSearchPageContainer(searchPage),
  schedule: withSchedulePageContainer(schedulePage),
  memory: withMemoryPageContainer(memoryPage),
  topics: withTopicPageContainer(topicsPage),
  dream: withDreamPageContainer(dreamPage),
  concurrency: withConcurrencyPageContainer(concurrencyPage),
};

/** The pages every build draws, in declaration order. */
export const PANEL_PAGES: readonly PageDefinition[] = PANEL_PAGE_DECLARATIONS.map(
  (page) => PANEL_PAGE_DEFINITIONS[page.id],
);
