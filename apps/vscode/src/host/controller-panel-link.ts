/**
 * One panel document's link, built for the page it shows.
 *
 * ## Why this is its own module
 *
 * A page link is four things assembled in a fixed order: the settings page's own
 * narrow link, the home-scoped feed a page reads through, the conversation-shaped
 * dependencies the shared page contract declares, and the chat half a conversation
 * page sends with. Keeping that assembly beside the whole window's composition made
 * the window file the one place every feature also grows, so the assembly lives here
 * and the composition root only decides once which pieces exist.
 *
 * ## Why every dependency is a thunk
 *
 * The window's home, its activation and its current child can all move while a page
 * is open. A captured value would let a document keep reading the engine it was
 * opened against, which is exactly the case the home-scoped feed exists to refuse.
 * The functions are read at the moment they are asked, never when the link is built.
 *
 * ## What is not owned here
 *
 * Nothing navigates, starts the child, writes a setting or reads history by itself:
 * each of those belongs to the composition root, and this module only wires a
 * document's ports to them.
 */

import type { CoreStatusSnapshot } from "../core/ipc.js";
import type { PageId } from "@haruyuki/ui";

import type { ControllerChats } from "./controller-chats.js";
import { controllerConversationCommands } from "./controller-conversation-commands.js";
import type { ControllerEditor, ControllerOptions } from "./controller-contract.js";
import type { CoreHost } from "./core-host.js";
import type { DraftActivation, PanelDraftSync } from "./draft-sync.js";
import { createConversationFeed, type ConversationFeed } from "./conversation-feed.js";
import { withConversationSettings } from "./conversation-settings-link.js";
import { createHomeScopedChat, createHomeScopedFeed } from "./home-scoped-chat.js";
import type { ShellLog } from "./log.js";
import type { PanelModelSync } from "./model-sync.js";
import {
  actionOf,
  applyDisplayPrefsChange,
  bridgeAnnouncementOf,
  displayPrefsChangeOf,
  isDisplayPrefsRequest,
  type DisplayPrefsPublished,
  type StatusMessage,
} from "./panel-messages.js";
import { createPageLink, type ConversationPageLinkDeps, type PageLinkDeps } from "./page-link.js";
import type { ScheduleRunOpenPorts } from "./schedule-run-open.js";
import type { PagePosters } from "./page-posters.js";
import { pageTargetOf, type PageTarget } from "./page-target.js";
import type { PanelLink, PanelLinkFactory } from "./panel.js";
import type { PanelReloadSync } from "./reload-sync.js";
import type { SearchHitWiring } from "./search-hit-wiring.js";
import type { SearchScopeWiring } from "./search-scope-wiring.js";
import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import { canonicalHomeKey } from "./settings-first-tier.js";
import { createSettingsLink, type SettingsPanelDeps } from "./settings-panel.js";
import type { PanelModCommandWiring } from "./panel-mod-command-wiring.js";
import type { WorkspaceActionFence } from "./workspace-conversation-action-fence.js";

/** What the window hands the factory; every thunk is read when its page asks. */
export interface ControllerPanelLinkOptions {
  /** The child every command and frame travels through. */
  readonly core: CoreHost;
  /** The window's own conversation feed, for pages that follow it. */
  readonly conversation: ConversationFeed;
  /** The display preferences a page reads. */
  readonly prefs: PageLinkDeps["prefs"];
  /** The shell's diagnostic sink. */
  readonly log: ShellLog;
  /** The status posters, so this page's poster can be installed and dropped. */
  readonly statusPosters: PagePosters<StatusMessage>;
  /** The preference posters, same rule. */
  readonly prefsPosters: PagePosters<DisplayPrefsPublished>;
  /** The link map every document is filed in. */
  readonly links: Map<PageId, Map<string, PanelLink>>;
  /** Re-post the settled display preferences to every open document. */
  readonly publishDisplayPrefs: () => void;
  /** The last status any page heard, for the document that just appeared. */
  readonly lastStatus: () => StatusMessage | null;
  /** Record that a page heard a status, so a later page is told on arrival. */
  readonly rememberStatus: (message: StatusMessage) => void;
  /** The actions a page's button can ask for. */
  readonly handleAction: (action: string) => void;
  /** The home the running child serves, read at every open. */
  readonly servedHome: () => string;
  /** The activation a history read belongs to; the settings coordinator owns it. */
  readonly generation: () => number;
  /** The draft mirror a conversation document talks to. */
  readonly draftSync: PanelDraftSync;
  /** The activation a conversation document's draft belongs to, or `null`. */
  readonly draftActivation: () => DraftActivation | null;
  /** The window's one action fence. */
  readonly actionFence: WorkspaceActionFence;
  /** The shared reload receipt. */
  readonly reloadSync: PanelReloadSync;
  /** The window's mod-command wiring, joined with the conversation's own. */
  readonly modCommands: PanelModCommandWiring;
  /** The window's one model write table. */
  readonly modelSync: PanelModelSync;
  /** The window's chats, one per bound pair. */
  readonly chats: ControllerChats;
  /** The window's own conversation command handler. */
  readonly conversationCommands: ControllerOptions["conversationCommands"];
  /** The child's last status snapshot, for the `/clear` proof. */
  readonly lastCoreStatus: () => CoreStatusSnapshot | undefined;
  /** The window's search-result opener and pointer channel, when it has one. */
  readonly searchHits?: SearchHitWiring;
  /** The schedule page's "open that run" destinations, when this build opens one. */
  readonly scheduleOpen?: ScheduleRunOpenPorts;
  /** The window's search-scope policy, when this build has one. */
  readonly searchScope?: SearchScopeWiring;
  /** The memory page's reset backup location, when this build has one. */
  readonly memoryResetBackup?: MemoryResetBackupHost;
  /** The settings page's deps, shared by the settings link and the settings family. */
  readonly settingsDeps: SettingsPanelDeps;
  /** The editor surfaces the settings page and the page's dialogs reach. */
  readonly editor: ControllerEditor | undefined;
  /** Say the settings page's subject again, before its first action. */
  readonly notifySettings: () => void;
  /** The notification half's pull-only feeds, when this build raises notices. */
  readonly notificationFeeds?: ControllerOptions["notificationFeeds"];
}

type SettingsConcrete = Parameters<typeof createSettingsLink>[1];

/**
 * Wrap the settings link so display preferences and announcements reach it.
 *
 * The settings page speaks its own narrow link without status fault overlays,
 * so it still needs the display-preference poster and message handler that
 * sibling panels get from `createPageLink`.
 */
function withSettingsDisplayPrefs(
  inner: PanelLink,
  concrete: SettingsConcrete,
  pageId: PageId,
  instanceKey: string | null,
  options: Pick<
    ControllerPanelLinkOptions,
    "prefs" | "prefsPosters" | "publishDisplayPrefs" | "log"
  >,
): PanelLink {
  let disposed = false;

  const post = (message: DisplayPrefsPublished): void => {
    if (disposed) return;

    try {
      concrete.webview.postMessage(message);
    } catch {
      // A closed panel refuses the message; there is nothing left to update.
    }
  };

  options.prefsPosters.set(pageId, instanceKey, post);

  return {
    receive(raw: unknown): void {
      if (disposed) return;

      if (bridgeAnnouncementOf(raw) !== null) {
        options.publishDisplayPrefs();
        return;
      }

      if (isDisplayPrefsRequest(raw) || displayPrefsChangeOf(raw) !== null) {
        applyDisplayPrefsChange(
          raw,
          options.prefs,
          options.publishDisplayPrefs,
          post,
          (code, detail) => options.log.event(code, detail),
        );
        return;
      }

      inner.receive(raw);
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      options.prefsPosters.drop(pageId, instanceKey, post);
      inner.dispose();
    },
  };
}

/**
 * Build the factory that produces one document's link.
 *
 * @param options the window's shared pieces, all injected
 * @returns the factory the panel host calls for every document it creates
 */
export function createControllerPanelLink(options: ControllerPanelLinkOptions): PanelLinkFactory {
  const { core, conversation, prefs, log, servedHome, generation } = options;

  return (concrete, pageId, instanceKey, params): PanelLink => {
    // The settings page speaks its own narrow family; every other page keeps the
    // conversation-shaped link it has always had.
    if (pageId === "settings") {
      // A page opened over an already-settled conversation needs the child to hold
      // the same pair before its first settings action arrives.
      options.notifySettings();

      return withSettingsDisplayPrefs(
        createSettingsLink(options.settingsDeps, concrete, options.editor),
        concrete,
        pageId,
        instanceKey,
        options,
      );
    }

    const pageHome = servedHome();
    // A params record that names only a conversation still binds the page to it,
    // taking the agent from the window's served pair -- see `./page-target.js`.
    // Passing no target is what shared the window's feed with a page that named
    // another conversation, so its figures came from the wrong one.
    const target: PageTarget | null = pageTargetOf(params, conversation.identity);
    const pane = target === null ? null : { home: pageHome, ...target };
    const feed =
      target === null
        ? conversation
        : createHomeScopedFeed(
            servedHome,
            pageHome,
            createConversationFeed({
              target,
              invoke: (call) => core.invoke(call),
              generation,
              log: (code, detail) => log.event(code, detail),
            }),
          );

    const conversationLink = createPageLink(
      {
        core,
        conversation: feed,
        prefs,
        log,
        statusPosters: options.statusPosters,
        prefsPosters: options.prefsPosters,
        links: options.links,
        publishDisplayPrefs: options.publishDisplayPrefs,
        lastStatus: options.lastStatus,
        rememberStatus: options.rememberStatus,
        handleAction: options.handleAction,
        ...(pageId !== "conversation"
          ? {}
          : ({
              draftSync: options.draftSync,
              draftActivation: () =>
                canonicalHomeKey(pageHome) === canonicalHomeKey(servedHome())
                  ? options.draftActivation()
                  : null,
              actionFence: options.actionFence,
              reloadSync: options.reloadSync,
              commands: options.modCommands.join(
                controllerConversationCommands({
                  core,
                  conversation: feed,
                  status: options.lastCoreStatus,
                  current: options.conversationCommands,
                }),
              ),
              modelSync: options.modelSync,
              writable: () => concrete.active !== false,
            } satisfies ConversationPageLinkDeps)),
        chat: createHomeScopedChat(servedHome, pageHome, {
          send: (text, attachments) => options.chats.chatFor(target).send(text, attachments),
          stop: () => options.chats.chatFor(target).stop(),
          readDraft: () => options.chats.chatFor(target).readDraft(),
          writeDraft: (text) => options.chats.chatFor(target).writeDraft(text),
        }),
        ...(options.searchHits === undefined ? {} : { searchHits: options.searchHits }),
        ...(options.scheduleOpen === undefined ? {} : { scheduleOpen: options.scheduleOpen }),
        ...(options.searchScope === undefined ? {} : { searchScope: options.searchScope }),
        ...(options.memoryResetBackup === undefined
          ? {}
          : { memoryResetBackup: options.memoryResetBackup }),
        // A page the reader is looking at is not news when its own read proves a
        // completion: the panel is the only thing that knows whether the document
        // is on screen, so the visibility is read from it here.
        documentVisible: () => concrete.visible === true,
        ...(options.notificationFeeds?.schedule === undefined
          ? {}
          : { observeSchedule: options.notificationFeeds.schedule }),
        ...(options.notificationFeeds?.dream === undefined
          ? {}
          : { observeDream: options.notificationFeeds.dream }),
      },
      {
        announcementOf: bridgeAnnouncementOf,
        applyDisplayPrefsChange,
        actionOf,
      },
      concrete as never,
      pageId,
      instanceKey,
    );

    // A conversation document asks the settings family too, under the page's link.
    return withConversationSettings(
      conversationLink,
      options.settingsDeps,
      concrete,
      options.editor,
      pane,
    );
  };
}
