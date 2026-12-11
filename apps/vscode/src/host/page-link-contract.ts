/**
 * What one page's link is built from.
 *
 * Why this is its own module
 *   `./page-link.ts` assembles one document's channels in a fixed order and is at
 *   its file-size ceiling. The dependencies are not part of that order: they are
 *   the assembly's lifetime objects, stated once so the composition root, the
 *   panel link factory and the tests all describe the same seam. Keeping them
 *   beside the assembly is how the assembly grew to the ceiling in the first
 *   place.
 *
 * Why the conversation feed is narrowed here
 *   The link reads four members of the feed: whether it settled, which pair it
 *   settled on, one history page and the settlements. Naming those four keeps a
 *   page from reaching into the rest of the feed's lifetime through a dependency
 *   it was handed.
 *
 * Why the document is a type of its own
 *   The factory takes the concrete panel, but only the two directions belong to
 *   the link: the document's `post` and the panel's own identity for disposal.
 *   Naming that shape once means the assembly, the factory and the tests cannot
 *   drift about what a page link receives.
 */

import type { MessageAttachments, ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView, PageId, SendOutcome } from "@haruyuki/ui";

import type { PanelCommandDispatch } from "../shared/panel-command-messages.js";
import type { ConversationFeed } from "./conversation-feed.js";
import type { CoreHost } from "./core-host.js";
import type { DraftActivation, PanelDraftSync } from "./draft-sync.js";
import type { ShellLog } from "./log.js";
import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import type { PanelModelSync } from "./model-sync.js";
import type { DisplayPrefsPublished, StatusMessage } from "./panel-messages.js";
import type { PanelLink } from "./panel.js";
import type { PagePosters } from "./page-posters.js";
import type { PanelReloadSync } from "./reload-sync.js";
import type { ScheduleRunOpenPorts } from "./schedule-run-open.js";
import type { SearchHitWiring } from "./search-hit-wiring.js";
import type { SearchScopeWiring } from "./search-scope-wiring.js";
import type { TopicPageSaveFile } from "./topic-page-export.js";
import type { WorkspaceActionFence } from "./workspace-conversation-action-fence.js";

/** The four members of the conversation feed one page's channels read. */
export type PageLinkConversation = Pick<
  ConversationFeed,
  "settled" | "identity" | "history" | "subscribe"
>;

/**
 * One document, as far as its link reads it.
 *
 * `Parameters<PanelLink["receive"]>[0]` is the panel host's own contract (the
 * raw message may be anything), and the webview is the one member this link
 * writes through.
 */
export type PageLinkDocument = Parameters<PanelLink["receive"]>[0] & {
  webview: { postMessage(message: unknown): void };
};

/** What the assembly hands over; none of it belongs to one page. */
export interface PageLinkDeps {
  /** The child every frame and reply travels through. */
  readonly core: CoreHost;
  /** Answers a history request with the conversation the shell settled on. */
  readonly conversation: PageLinkConversation;
  /** The preferences a display change writes into. */
  readonly prefs: { readonly set: (key: string, value: string) => void };
  /** The shell's diagnostic sink. */
  readonly log: ShellLog;
  /** The status posters, so this page's poster can be installed and dropped. */
  readonly statusPosters: PagePosters<StatusMessage>;
  /** The preference posters, same rule. */
  readonly prefsPosters: PagePosters<DisplayPrefsPublished>;
  /**
   * The links by page, then by instance, so this document's entry can be
   * registered and dropped without touching another document of the same page.
   */
  readonly links: Map<PageId, Map<string, PanelLink>>;
  /** Re-post the settled display preferences to every open document. */
  readonly publishDisplayPrefs: () => void;
  /** The last status any page heard, for the document that just appeared. */
  readonly lastStatus: () => StatusMessage | null;
  /** Record that a page heard a status, so a later page is told on arrival. */
  readonly rememberStatus: (message: StatusMessage) => void;
  /** The actions a page's button can ask for. */
  readonly handleAction: (action: string) => void;
  /**
   * The one dispatcher for the command actions a page may run.
   *
   * Injected by the composition root, which owns the session verbs and the
   * settings routes: this module checks the binding and the action whitelist, and
   * the dispatcher does the work. Absent means this build has no action route, and
   * every ask is refused with a sentence rather than left waiting.
   */
  readonly commands?: PanelCommandDispatch;
  /**
   * The chat half: send one message, stop a turn, and the draft it is typing.
   *
   * Absent means this build has no engine to talk to, and the page's own verbs
   * refuse; every branch above still posts an answer, so the reader sees why.
   */
  readonly draftSync?: PanelDraftSync;
  /**
   * The reload state shared by every document showing one conversation.
   *
   * Absent means this build has no shared receipt, and a reload then runs without
   * one: the page still gets its own reply, and no mirror is told about it.
   */
  readonly reloadSync?: PanelReloadSync;
  /**
   * The window's one model write table, when this page can change a model.
   *
   * Absent means this build exposes no model control: the page's transport offers
   * none, and nothing here answers a model message that could only half work.
   */
  readonly modelSync?: PanelModelSync;
  /**
   * The engine activation this document's link belongs to, or `null` once the
   * home it was opened against is no longer the one this host serves.
   *
   * The draft mirror files this document's text under the same activation, and
   * the three action paths read it as the answer to "may this document still
   * act": a document left over from an old home must not stop, answer or compact
   * anything in the engine that replaced it.
   *
   * Absent is the legacy single-home build, where every document is current.
   */
  readonly draftActivation?: () => DraftActivation | null;
  /**
   * The one fence every document of this window submits its actions through.
   *
   * Two documents can show one conversation, so one press of "stop", one answer
   * to one approval request and one compaction step are each a single action
   * however many buttons asked for it. The fence decides that before the command
   * is built.
   *
   * Absent is the legacy build: each path takes the route it had before two
   * documents could press the same action at once.
   */
  readonly actionFence?: WorkspaceActionFence;
  /**
   * The file write the topic page's export uses.
   *
   * The editor owns the save dialog, the modal confirmation and the filesystem,
   * so the topic link asks for a write through this port rather than reaching
   * for them. Injected by the composition root so a test can observe an export
   * without an editor; absent means this build uses the editor's own adapter.
   */
  readonly topicSaveFile?: TopicPageSaveFile;
  /**
   * The window's search-result opener and the pointer channel it publishes into.
   *
   * One value because the two are one decision: an opener without the channel would
   * prove a message and open a tab nobody can be moved in. Absent means this build
   * has no open route, and the search page answers every activation with a sentence.
   */
  readonly searchHits?: SearchHitWiring;
  /**
   * The window's search-scope policy, when this build has one.
   *
   * It travels beside the opener because they answer one question together: what a
   * search may cover, and which row of it may open. Absent, a search covers the
   * panel's own agent and a stated widening keeps its refusal.
   */
  readonly searchScope?: SearchScopeWiring;
  /** The memory page's reset backup location, when this build has one. */
  readonly memoryResetBackup?: MemoryResetBackupHost;
  /**
   * The schedule page's "open that run" destinations, when this build opens one.
   *
   * The panel frame owns navigation, so the page's verb only names what may be
   * opened; these ports are the two destinations and the agent the window shows.
   * Absent means the run-history panel draws no open control.
   */
  readonly scheduleOpen?: ScheduleRunOpenPorts;
  readonly writable?: () => boolean;
  /**
   * Whether this document is on screen right now.
   *
   * Read by the dream page's notification feed: a completion the reader is
   * already looking at is recorded and not announced. Absent means "not known",
   * which is treated as not visible -- a notice the reader can see the page for
   * is noise, but one they cannot see is the whole point.
   */
  readonly documentVisible?: () => boolean;
  /**
   * Feed one schedule listing to the notification half, when this build has one.
   *
   * The schedule page reads its listing on demand and nothing polls it, so the
   * reading that just completed is the only place a failed run can be noticed.
   * Absent means this build raises no notices for schedule runs.
   */
  readonly observeSchedule?: (tasks: readonly ScheduleTaskView[]) => void;
  /**
   * Feed one dream status reading to the notification half, when it has one.
   *
   * Same rule as {@link observeSchedule}: the dream page reads its status when
   * its direction is asked for, and that read is what proves a completion. The
   * third argument is whether this document is on screen, which the panel link
   * reads from its own panel: a completion the reader is looking at is recorded
   * and not announced. Absent means this build raises no notices for dream runs.
   */
  readonly observeDream?: (
    status: DreamStatusView | null,
    scope: DreamNoticeScope,
    visible: boolean,
  ) => void;
  readonly chat?: {
    send(
      text: string,
      attachments?: MessageAttachments,
    ): Promise<SendOutcome & { readonly attachmentStored?: boolean }>;
    stop(): void;
    readDraft(): Promise<string | null>;
    writeDraft(text: string): Promise<void>;
  };
}

/** The pair a dream completion is reported under. */
export interface DreamNoticeScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/** Checks the conversation-only dependencies added through a conditional spread. */
export type ConversationPageLinkDeps = Pick<
  PageLinkDeps,
  | "draftSync"
  | "draftActivation"
  | "actionFence"
  | "reloadSync"
  | "modelSync"
  | "writable"
  | "commands"
>;

/**
 * The two message readers this module needs, injected for the same reason.
 */
export interface PageLinkReaders {
  /** Read the announcement a document posts after every `boot`. */
  readonly announcementOf: (raw: unknown) => { appVersion: string; bridgeVersion: string } | null;
  /**
   * Apply one display-preference message the reader validated.
   *
   * Two messages of one family arrive here: a document asking for the settled
   * preference re-publishes it, and a document naming a change has it applied.
   * The pair lands in a file this host owns through a synchronous store, while
   * the formula switch lives in the editor's state and its write is confirmed
   * before it is answered -- which is why the two callbacks travel with the call:
   * the publish is what tells every open document, and the post is what answers
   * the one that asked.
   */
  readonly applyDisplayPrefsChange: (
    raw: unknown,
    prefs: PageLinkDeps["prefs"],
    publish: () => void,
    post: (message: DisplayPrefsPublished) => void,
    log: (code: string, detail?: Record<string, unknown>) => void,
  ) => void;
  /** Read the action a message names, when it names one. */
  readonly actionOf: (raw: unknown) => string | null;
}
