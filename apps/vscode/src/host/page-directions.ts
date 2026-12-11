/**
 * The page directions one panel document owns, built for the page it shows.
 *
 * ## Why this is its own module
 *
 * `./page-link.ts` assembles one document's channels in a fixed order and is at its
 * file-size ceiling; the five page-specific builders had grown there as six
 * near-identical blocks, each repeating the same three ports. They are one decision
 * -- "which page is this document, and what may it ask for" -- so they live together
 * here, and the link keeps the order and the lifetime.
 *
 * ## What a direction is
 *
 * A page's own message family: its frames are answered by one object that knows the
 * page's requests, and every other page hands the frame nowhere. Each builder is
 * given this document's poster, the command route, the pair the host confirmed and
 * the settlement to follow. Nothing here navigates, reads or writes on its own.
 *
 * ## Why the conversation page has a direction of its own
 *
 * The conversation page owns no request family; it owns one inbound pointer -- the
 * message a search result was opened at. The channel that carries it is the window's,
 * created beside the controller, so this module only attaches the document to it for
 * the pair the document draws. A document that names no pair, or a build with no
 * pointer channel, attaches nothing.
 */

import type { CommandCall, CommandReply, ScheduleTaskView } from "@haruyuki/core";
import type { DreamStatusView, PageId } from "@haruyuki/ui";

import type { ConversationRevealDocument } from "./conversation-reveal.js";
import type { FramePort, TrustedBinding } from "./command-path.js";
import { createConcurrencyPageLink, type ConcurrencyPageLink } from "./concurrency-page-link.js";
import { createDreamPageLink, type DreamPageLink, type DreamPageScope } from "./dream-page-link.js";
import { createMemoryPageLink, type MemoryPageLink } from "./memory-page-link.js";
import { createQuotaPageLink, type QuotaPageLink } from "./quota-page-link.js";
import { createSchedulePageLink, type SchedulePageLink } from "./schedule-page-link.js";
import type { ScheduleRunOpenPorts } from "./schedule-run-open.js";
import { openSearchHit } from "./search-hit-open.js";
import type { SearchHitWiring } from "./search-hit-wiring.js";
import type { SearchScopeWiring } from "./search-scope-wiring.js";
import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import {
  createSearchPageLink,
  type SearchPageHitTriple,
  type SearchPageLink,
  type SearchPageOpenPort,
} from "./search-page-link.js";
import { createTopicPageLink, type TopicPageLink } from "./topic-page-link.js";
import { createVscodeTopicSaveFile, type TopicPageSaveFile } from "./topic-page-export.js";

/** Diagnostic sink: codes and ids, never a frame's text. */
export type PageDirectionLog = (code: string, detail?: Record<string, unknown>) => void;

/** What one document's directions are built from. */
export interface PageDirectionsDeps {
  /** The page this document draws. */
  readonly pageId: PageId;
  /** Post one frame into this document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The pair the host confirmed for this document, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /** Observe the conversation feed's settlements. */
  readonly onBindingChange: (listener: () => void) => () => void;
  /** The topic page's export write, when the build supplies its own adapter. */
  readonly saveFile?: TopicPageSaveFile;
  /** The window's search-result wiring and pointer channel, when it has one. */
  readonly searchHits?: SearchHitWiring;
  /** The window's search-scope policy, when this build has one. */
  readonly searchScope?: SearchScopeWiring;
  /**
   * The run-history panel's "open that run" destinations, when this build opens
   * one.
   *
   * One value rather than three ports: the two destinations and the agent the
   * window shows are one decision -- a hidden record may only open where that
   * agent's read-only reader is, and a conversation opens only through the one
   * panel verb this window has. Absent means the schedule page draws no open
   * control for a recorded run.
   */
  readonly scheduleOpen?: ScheduleRunOpenPorts;
  /** The memory page's reset backup location, when this build has one. */
  readonly memoryResetBackup?: MemoryResetBackupHost;
  /**
   * Carry one session request to the child, when this build has a route.
   *
   * The concurrent-work page reads its two lists by subscribing: the child's
   * session store is the only side that holds the engine's queue and run list,
   * and a subscription is how a page is told about a movement nobody asked for.
   * Absent leaves that page's direction unbuilt, and the page draws its
   * "nothing to read" state rather than a wait nothing can end.
   */
  readonly sessionRequest?: (payload: string) => boolean;
  /**
   * The link's shared frame subscription, when it has one.
   *
   * The same tap every other reading behind it uses: the concurrent-work page
   * reads its own selector answers and the engine's departure frames from the
   * one subscription the link already took before the child was started.
   */
  readonly frames?: Pick<FramePort, "onFrame">;
  /**
   * Observe the child's phases, when the window can report them.
   *
   * A restarted child has an empty subscription table, so the concurrent-work
   * page's three selectors have to be said again to it. The transition into
   * `ready` is that moment, and this link is the only one that subscribes for
   * itself rather than through the panel's session channel.
   */
  readonly onStatus?: (listener: (status: { readonly phase: string }) => void) => () => void;
  /**
   * Whether this document is on screen, when the window can say.
   *
   * Read by the dream page's notification feed: a completion the reader is
   * already looking at is recorded and not announced. Absent means "not known",
   * which is treated as not visible.
   */
  readonly visible?: () => boolean;
  /**
   * Feed one successful schedule listing to the notification half.
   *
   * The schedule page reads on demand and nothing polls it, so the listing that
   * just completed is the only reading that can prove a failed run. Absent means
   * this build raises no notices for schedule runs.
   */
  readonly observeSchedule?: (tasks: readonly ScheduleTaskView[]) => void;
  /**
   * Feed one dream status reading to the notification half, with the visibility
   * the document reported.
   *
   * Same rule as {@link observeSchedule}: the dream page reads its status when
   * its direction is asked for, and that read is what proves a completion.
   * Absent means this build raises no notices for dream runs.
   */
  readonly observeDream?: (
    status: DreamStatusView | null,
    scope: DreamPageScope,
    visible: boolean,
  ) => void;
  /** Diagnostic sink. */
  readonly log: PageDirectionLog;
}

/** The directions one document owns, each `null` when this page has no such family. */
export interface PageDirections {
  /** The search page's requests and opens. */
  readonly searchPage: SearchPageLink | null;
  /** The memory page's reads. */
  readonly memoryPage: MemoryPageLink | null;
  /** The topic page's list reads and marker writes. */
  readonly topicPage: TopicPageLink | null;
  /** The dream page's reads and writes. */
  readonly dreamPage: DreamPageLink | null;
  /** The schedule page's reads and writes. */
  readonly schedulePage: SchedulePageLink | null;
  /** The concurrent-work page's readings, its one write and its transcript read. */
  readonly concurrencyPage: ConcurrencyPageLink | null;
  /** The conversation page's inbound message pointer. */
  readonly revealPage: ConversationRevealDocument | null;
  /** The context page's plan quota and memory statistics. */
  readonly contextPage: QuotaPageLink | null;
}

/**
 * Compose the opener one search document calls with its own bound pair.
 *
 * The pair is read at open time, not captured: a search page opened before the
 * engine settled would otherwise keep searching an empty scope after it did.
 *
 * The scope gate runs inside the search link, before this opener is called: the
 * context a row belongs to is the document's own, so only the link that sent the
 * query can state it. This function therefore supplies the committed opener and
 * leaves the gate to the caller.
 *
 * @param wiring the window's open ports and pointer channel
 * @param binding this document's confirmed pair
 * @returns the port the page posts an activation to
 */
function searchHitOpenerOf(
  wiring: SearchHitWiring,
  binding: () => TrustedBinding | null,
): SearchPageOpenPort {
  return (hit: SearchPageHitTriple) => openSearchHit(hit, { ...wiring.ports, binding });
}

/**
 * Build the directions one page document owns.
 *
 * @param deps the page, the document's channel and the pair it shows
 * @returns the directions the page link drives and releases
 */
export function createPageDirections(deps: PageDirectionsDeps): PageDirections {
  const { pageId, post, invoke, binding, onBindingChange, log } = deps;
  const searchHitOpen =
    deps.searchHits === undefined ? null : searchHitOpenerOf(deps.searchHits, binding);

  // The search page's own direction. Built only for that page: its frames belong to
  // a different document family than every channel the link owns, and a conversation
  // page handing a message here would run a search nobody asked for.
  const searchPage: SearchPageLink | null =
    pageId === "search"
      ? createSearchPageLink({
          post,
          invoke,
          binding,
          log,
          ...(searchHitOpen === null ? {} : { openHit: searchHitOpen }),
          // A widening is granted only by the window's policy: absent, the search
          // page keeps its "not authorized" answer and nothing widens.
          ...(deps.searchScope === undefined
            ? {}
            : {
                scope: deps.searchScope,
                allowsAllAgents: () => deps.searchScope?.allowsAllAgents() === true,
              }),
        })
      : null;

  // The memory page's own direction. Built only for that page: its messages belong
  // to a different document family, and a conversation page handing one here would
  // read memory nobody asked for. The memory link owns the read rules and the stamp.
  const memoryPage: MemoryPageLink | null =
    pageId === "memory"
      ? createMemoryPageLink({
          post,
          invoke,
          binding,
          onBindingChange,
          log,
          ...(deps.memoryResetBackup === undefined ? {} : { backup: deps.memoryResetBackup }),
        })
      : null;

  // The context page's own direction: the account's plan quota and the agent's
  // memory statistics, both answered from this shell's command route.
  const contextPage: QuotaPageLink | null =
    pageId === "context" ? createQuotaPageLink({ post, invoke, binding, log }) : null;

  // The topic page's own direction: its request and answer frames, never the topic
  // capability address the link itself owns. The export write is the editor's, so
  // the build's own adapter is the fallback.
  const topicPage: TopicPageLink | null =
    pageId === "topics"
      ? createTopicPageLink({
          post,
          invoke,
          binding,
          onBindingChange,
          saveFile: deps.saveFile ?? createVscodeTopicSaveFile(),
          ...(deps.searchHits === undefined ? {} : { searchHits: deps.searchHits }),
          log,
        })
      : null;

  // The dream page's own direction: its frames are the page's own family, and a
  // conversation page handing one here would read or write a dream state nobody
  // asked for. The status reading is offered to the notification half on the way
  // out, stamped with the visibility this document reported.
  const dreamPage: DreamPageLink | null =
    pageId === "dream"
      ? createDreamPageLink({
          post,
          invoke,
          binding,
          onBindingChange,
          ...(deps.observeDream === undefined
            ? {}
            : {
                observeStatus: (status, scope) => {
                  deps.observeDream?.(status, scope, deps.visible?.() === true);
                },
              }),
          log,
        })
      : null;

  // The schedule page's own direction: the page's request and answer family, built
  // for that page alone. A conversation page handing one here would read or write
  // a schedule nobody asked for. A successful listing is offered to the
  // notification half: the page reads on demand, so that is the only proof a run
  // failed.
  const schedulePage: SchedulePageLink | null =
    pageId === "schedule"
      ? createSchedulePageLink({
          post,
          invoke,
          binding,
          onBindingChange,
          ...(deps.observeSchedule === undefined ? {} : { observe: deps.observeSchedule }),
          ...(deps.scheduleOpen === undefined ? {} : { openRun: deps.scheduleOpen }),
          log,
        })
      : null;

  // The conversation page's one inbound pointer. The channel is the window's, so
  // this attaches the document for the pair it draws; a document that names no pair
  // cannot tell another conversation's pointer from its own and attaches nothing.
  const revealPair = pageId === "conversation" ? binding() : null;
  const revealPage: ConversationRevealDocument | null =
    revealPair !== null && deps.searchHits !== undefined
      ? deps.searchHits.reveal.connect(revealPair, post)
      : null;

  // The concurrent-work page's own direction: the queue behind this conversation
  // and the runs delegated from it, both read by subscription, plus the one write
  // the page may send and its read-only transcript route. Built only for that
  // page: the family belongs to one document, and a conversation page handing a
  // frame here would remove a row nobody asked about. A build without a session
  // request route or a frame tap cannot read the two lists at all, so no
  // direction is built and the page keeps its "not wired" state rather than
  // offering a removal it could not follow.
  const concurrencyPage: ConcurrencyPageLink | null =
    pageId === "concurrency" && deps.sessionRequest !== undefined && deps.frames !== undefined
      ? createConcurrencyPageLink({
          post,
          invoke,
          binding,
          sessionRequest: deps.sessionRequest,
          frames: deps.frames,
          ...(deps.onStatus === undefined ? {} : { onStatus: deps.onStatus }),
          log,
          ...(onBindingChange === undefined ? {} : { onBindingChange }),
        })
      : null;

  return {
    searchPage,
    memoryPage,
    topicPage,
    dreamPage,
    schedulePage,
    concurrencyPage,
    revealPage,
    contextPage,
  };
}
