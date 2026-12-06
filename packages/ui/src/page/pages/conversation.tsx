/**
 * The conversation page.
 *
 * The page draws one of the feed's five states, the blocks that are arriving, and
 * the box they are typed into. Those three are one screen to the reader, so they
 * are composed here; what each of them *is* lives in its own module (the feed, the
 * live store, the composer) and this file only decides their order.
 *
 * Why the page keeps the scroll (`scroll="page"`)
 *   A conversation is the page that owns its own scrolling and its bottom
 *   anchoring, so the surface must not add a second scroller above it. The
 *   surface still gives the body a bounded box; the section below fills that box
 *   and scrolls its own content, which is what lets a future composer sit against
 *   the bottom instead of floating at the end of the text.
 *
 * Why every state is drawn inside the surface
 *   Loading, empty and error are still the conversation page: a host that swapped
 *   the whole page out for a bare spinner would lose the page's heading and its
 *   scroll policy, and a user would see the page move when a result arrived.
 *
 * Why one body is shared by every host
 *   Two shells mount this page: the desktop dock and the editor panel. Both
 *   read the same conversation, so they draw the same body: the reading column
 *   with its own gutter and bubble contrast, the context reading under the
 *   composer it describes, and no repeated title band (a tab already names the
 *   page). A per-host drawing was a second presentation to keep in step, and
 *   the two drifted; the page therefore has no presentation switch left.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";

import type { ApprovalEntity, SubagentEntity } from "@haruyuki/protocol";
import type { CompactionPhase } from "@haruyuki/core/compaction";

import { contextChip } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import {
  useCompactionRequest,
  useConversationCompaction,
  useNumberedCompaction,
} from "./conversation-compaction.js";
import { PageSurface } from "../PageSurface.js";
import { Composer, returnFocusToComposer } from "../composer/index.js";
import { CompactionPanel } from "../compaction/index.js";
import { useConversationTransport } from "../conversation-transport.js";
import { useConversationFeed } from "../conversation-feed.js";
// The bar is imported from its own module rather than the message barrel: the
// barrel is that layer's public surface and it does not publish this component
// yet, and widening it from here would make one page's need the whole layer's
// contract.
import { ApprovalBar, type ApprovalAnswer } from "../message/approval-bar.js";
import { compactionCutsFor, dividersFor, groupByMessage } from "../message/grouping.js";
import { withExpanded, type ExpandedMessageIds } from "../message/index.js";
import type { PageDefinition, PageProps } from "../types.js";
import { ConversationCommandFeedback } from "./conversation-command-feedback.js";
import { conversationCommandReason } from "./conversation-command-routing.js";
import {
  ConversationFiles,
  sendWithConversationFiles,
  useConversationFiles,
} from "./conversation-files.js";
import { useConversationLive } from "./conversation-live.js";
import { ConversationModelPicker } from "./conversation-model-picker.js";
import { contextPageParams } from "./conversation-local-actions.js";
import { ConversationReadingLayout } from "./conversation-reading-layout.js";
import type { WorkflowRunsReading, WorkflowRunsScope } from "./conversation-workflow-runs.js";
import { ConversationWorkflowRuns } from "./conversation-workflow-runs-section.js";
import { QueuedLine } from "./queued-line.js";
import { SystemReminders, type ConversationReminder } from "./system-reminder.js";
import { createToolCallLookup, NO_TOOL_CALLS } from "./tool-call-lookup.js";

/** The footer's one column: bars, panel, feedback, composer, context reading. */
const FOOTER_STACK: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
};
const noModelChangeSubscription = () => () => undefined;
const noModelWrite = () => false;

/**
 * The class of the page's one heading, drawn as the standard visually hidden box.
 *
 * A dock tab and the window's top bar already carry the page title, so a visible
 * title band above the reading area printed the same words a third time. Dropping
 * the heading altogether would leave the page with no heading at all, though, and
 * a host that mounts a page without a tab still needs a document outline. The
 * standard visually hidden box keeps one heading without drawing it.
 *
 * The box is a stylesheet rule rather than an inline style because hiding it
 * takes `overflow: hidden`, and a page source may not declare its own scrolling:
 * the page-source scan in `pages.test.ts` reads a scroll declaration on a page as
 * the page deciding where it lives. `conversation-reading-layout.css` carries the
 * rule, next to the pane it hides the heading above.
 */
const SCREEN_READER_TITLE_CLASS = "hz-conversation__screen-reader-title";

/**
 * How much of a conversation id a tab title carries.
 *
 * Eight characters is enough to tell two engine ids apart in a tab strip and
 * short enough that the title still reads as a title beside a neighbouring tab.
 */
const SHORT_ID_LENGTH = 8;

/**
 * The mark a split view of a conversation adds to its title.
 *
 * A glyph rather than a word: it means the same thing in every locale, so the
 * second view is distinguishable without a catalogue key that only this line
 * would ever use.
 */
const SPLIT_MARK = "⧉";

/**
 * The identity of the tab that follows the window's conversation.
 *
 * A tab opened without params does not name a conversation; it shows whichever one
 * the window is bound to, and that is one instance, not "no instance". The value is
 * not shaped like an engine id, so it cannot collide with one, and it is never
 * persisted: the document stores what the opener named, and the shell marks a
 * window tab when it fills the pair in.
 */
const WINDOW_INSTANCE_KEY = "\u0000window";

/**
 * The tail of a conversation id, which is what a tab has room to show.
 *
 * Engine ids share a prefix within a family; the tail is the part that differs,
 * so that is the part a reader comparing two tabs can actually use.
 *
 * @param conversationId the full id
 * @returns its last {@link SHORT_ID_LENGTH} characters
 */
function shortConversationId(conversationId: string): string {
  return conversationId.slice(-SHORT_ID_LENGTH);
}

/**
 * Build the title one instance shows in its tab.
 *
 * A selected conversation can supply its title. Other views use the tail of
 * their conversation id. The split mark distinguishes two views of one conversation.
 *
 * @param title the localized page title
 * @param label the conversation title or abbreviated id
 * @param split whether this instance is the split view
 * @returns the tab title
 */
function conversationTabTitle(title: string, label: string, split: boolean): string {
  const base = `${title} · ${label}`;

  return split ? `${base} ${SPLIT_MARK}` : base;
}

/**
 * The params the page reads back from the host's document.
 *
 * `conversationId` is the conversation this instance draws. On a tab that follows
 * the window it is the pair the shell stamped there, not the tab's identity; an
 * opener that names its own conversation leaves `followsWindow` unset and pins the
 * tab to that id. `split` (and the opener's `splitOf`) name a second view of the
 * same conversation, so the host's identity rules can tell "open it again" from
 * "open it beside".
 */
export type ConversationPageParams = {
  /** The conversation this instance shows; absent means "the window's". */
  readonly conversationId?: string;
  /** The agent that conversation belongs to, carried beside it for the host. */
  readonly agentId?: string;
  /**
   * This tab follows the window rather than naming a conversation of its own.
   *
   * Written by the shell beside the pair it stamps into a tab that named none, and
   * stripped before the document is saved, so it never outlives the window that
   * derived it. It is what keeps the tab's identity "the window's view" even though
   * the pair beside it is a concrete conversation: without it, the tab the shell
   * restored and a fresh "whatever the window shows" request would look like two
   * different instances, and the request would open a duplicate.
   */
  readonly followsWindow?: boolean;
  /**
   * A host's request to open this conversation's compaction panel.
   *
   * The panel is this page's own state, so a page that cannot start a compaction
   * asks for one through the only channel the page contract has. The desktop
   * shell strips the key before a document is saved, so a restored tab never
   * replays a request nobody made.
   */
  readonly compaction?: "preview";
  readonly title?: string;
  /** This instance is the split view of its conversation. */
  readonly split?: boolean;
  /**
   * Which split view of the conversation this is, when the opener names one.
   *
   * An unnamed split has no stable name to anchor a second identity to, so it
   * carries the conversation's own identity instead of inventing one.
   */
  readonly splitOf?: string;
};

/**
 * What the page needs in order to answer a waiting request.
 *
 * Deliberately a prop pair rather than something the page digs up for itself.
 * The page has no approval channel today -- not through `PageProps`, not through
 * the feed context, not through the transport -- and inventing one here (a
 * module-level cache, a guess from the blocks' `awaiting_approval` status, a
 * count read off some other store) would make the bars report requests the page
 * was never handed. So the host supplies the set and the verb, and the default
 * below is "none", which draws nothing and claims nothing.
 *
 * `onAnswerApproval` is part of the pair on purpose. A bar whose answers go
 * nowhere is worse than no bar: it offers a control, accepts the press, and the
 * turn stays blocked with no sign that anything was ignored. When either half is
 * missing the page draws no bar and lets the composer carry the honest "this turn
 * is waiting for approval" sentence instead.
 */
export type ConversationPageProps = PageProps<ConversationPageParams> & {
  /**
   * The approval requests this conversation is waiting on, as the engine
   * reported them.
   *
   * Passing the whole set is allowed and expected: each entry is checked for
   * `state === "pending"` before it becomes a bar, so a request that has been
   * decided or has expired draws nothing.
   */
  readonly pendingApprovals?: readonly ApprovalEntity[];
  /** Send the reader's answer back to the engine. */
  readonly onAnswerApproval?: (answer: ApprovalAnswer) => void;
  /**
   * How many turns the engine is holding for this conversation.
   *
   * The same seam as the approval pair above, for the same reason: the page has
   * no queue channel of its own, so the host reads `view.queuedCount` from the
   * store and hands the number over. A page that counted something itself -- the
   * frames it saw, the blocks it holds -- would report a figure that could
   * disagree with the engine's.
   *
   * Absent means "not known", which the line treats as nothing waiting: a page
   * mounted without a host queue draws no line rather than a guessed zero.
   */
  readonly queuedCount?: number;
  /**
   * The reminders the newest turn carried, when the reader's preference is on.
   *
   * Absent means the host read the preference as off, or that turn carried none:
   * the page draws nothing and was never handed the text to draw.
   */
  readonly reminders?: readonly ConversationReminder[];
  /**
   * The workflow runs the engine retains for this conversation, as the host read
   * them.
   *
   * The host reads the engine's retained-run list for the pair this page draws
   * and hands the decoded reading over: each run's status, description and
   * counters, plus the window a finished run stays listed for. Absent means the
   * host has not been answered yet -- the strip then draws nothing rather than
   * claiming no run is going. An empty reading is an answer, and the strip draws
   * the engine's empty window instead of silence.
   */
  readonly workflowRuns?: WorkflowRunsReading | null;
  /**
   * The sentence a failed workflow-run read stated, when the read failed.
   *
   * The read layer keeps the engine's own words when it refused, and its own
   * classified sentence otherwise. Absent means no failure to report; a page that
   * passes the sentence draws it under the strip's heading instead of leaving a
   * blank that a reader would take for "no runs".
   */
  readonly workflowRunsFailure?: string | null;
  /** The context reading the host pushed; absent when it has none. */
  readonly contextView?: Parameters<typeof contextChip>[0];
  /**
   * The subagent runs the engine attached to this conversation.
   *
   * Absent means the host has not been answered yet, which is why it is not
   * defaulted to `[]`: an empty list is a claim ("nothing was delegated") and a
   * missing one is not.
   */
  readonly subagents?: readonly SubagentEntity[];
  /**
   * Where each topic the engine named ends, as the host read it.
   *
   * The page does not fetch this: which blocks a conversation has is a property
   * of the wire, and a page that asked would need a socket. The host reads it
   * and hands over the boundaries; absent means not known yet, so no divider is
   * drawn.
   */
  readonly topicBoundaries?: readonly { boundaryMessageId: string; title: string | null }[];
  /**
   * Open one run's read-only transcript.
   *
   * The pair (this and {@link TranscriptControl}) exists because the page does
   * not fetch a transcript and does not own the open/closed state: both are the
   * host's, so the page cannot invent a panel that has nothing behind it.
   */
  readonly onOpenTranscript?: (subagentId: string) => void;
  /** The transcript panel to draw, when the host has one open. */
  readonly transcript?: ReactElement | null;
};

/**
 * Render the conversation page.
 *
 * The pending flag is local rather than part of the feed: "a page already asked
 * for the next page" is a fact about this control, not about the conversation,
 * and putting it in the context would make every page that reads history carry a
 * second consumer's loading state.
 *
 * @param props the page contract, plus the approval pair documented above
 * @returns the conversation page
 */
function ConversationPage(props: ConversationPageProps) {
  const t = useT();
  const commandReasonText = useCallback(
    (reason: string) => conversationCommandReason(reason, t),
    [t],
  );
  const feed = useConversationFeed();
  const transport = useConversationTransport();
  const modelWriting = useSyncExternalStore(
    transport.model?.subscribe ?? noModelChangeSubscription,
    transport.model?.isWriting ?? noModelWrite,
    noModelWrite,
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [modelRequest, setModelRequest] = useState<{ readonly complete: () => void } | null>(null);
  const openModelPicker = useCallback((complete: () => void) => setModelRequest({ complete }), []);

  /*
   * The conversation this instance reads.
   *
   * The params win when the host put a pair there, because a host may open a
   * second view of another conversation; without one the page follows the
   * window, which is the only conversation a shell without a per-instance
   * transport can show. The fallback is why a page opened by a host that has not
   * learned the pair yet draws its normal states instead of an empty one.
   */
  const paramsConversationId =
    typeof props.params?.conversationId === "string" && props.params.conversationId !== ""
      ? props.params.conversationId
      : null;
  const conversationId = paramsConversationId ?? transport.conversationId;
  /*
   * The owner this instance's params name, when they name one.
   *
   * A pane opened on another conversation carries that conversation's pair, and
   * the pair is what a prepare needs: the engine resolves the implicit
   * conversation from the owner, so a prepare that named one pane's conversation
   * and the window's agent would ask the wrong question. `null` here means the
   * params say nothing, which is the ordinary single-pane case -- the shell's own
   * pair then answers, and a page never has to know it.
   */
  const paramsAgentId =
    typeof props.params?.agentId === "string" && props.params.agentId !== ""
      ? props.params.agentId
      : null;
  const split = props.params?.split === true;

  /*
   * The tab's default title is the catalogue's; this effect is the only thing
   * that makes two instances distinguishable, and it fires only when the facts
   * it reads change. `setTitle` is deliberately not a dependency: the host hands
   * a fresh closure on every render, and re-running on those would re-title the
   * tab for no new information.
   */
  useEffect(() => {
    // A host that renders the page without a tab has no sink for a title; the
    // page still draws, so the sink is checked rather than assumed. The frame
    // always supplies one, and it is what makes two instances distinguishable.
    if (conversationId === null || typeof props.setTitle !== "function") return;

    const label = props.params?.title ?? shortConversationId(conversationId);
    props.setTitle(conversationTabTitle(t("page.conversation.title"), label, split));
  }, [conversationId, props.params?.title, split, t]);

  /** The element the conversation scrolls in, so the follow logic can watch it. */
  const scroller = useRef<HTMLElement | null>(null);

  /**
   * The box, so the page can hand the keyboard back.
   *
   * A ref rather than a query: the page must not depend on how the composer
   * marks its textarea up, and it must work for a composer that is drawn by a
   * host without any test hooks at all.
   */
  const composerInput = useRef<HTMLTextAreaElement | null>(null);

  /*
   * The long answers this pane has opened.
   *
   * Per page instance, because two panes of one conversation are two readers:
   * opening a folded answer in one must not unfold it in the other. The set is
   * the whole state -- the renderer asks it a pure question on every frame, so a
   * streaming answer crossing the line threshold needs nothing stored per
   * message beyond the reader's own choice.
   */
  const [expandedMessages, setExpandedMessages] = useState<ExpandedMessageIds>(() => new Set());

  /**
   * Record one answer's disclosure choice.
   *
   * The set is copied rather than mutated, which is what makes the choice a
   * value React can compare and what keeps two panes' sets from ever being the
   * same object.
   *
   * @param messageId the message the reader opened or closed
   * @param expanded whether they want it open
   */
  const onToggleExpanded = useCallback((messageId: string, expanded: boolean) => {
    setExpandedMessages((current) => withExpanded(current, messageId, expanded));
  }, []);

  // One compaction surface per mounted page. It is created before the live hook
  // because that hook needs its two derived answers -- "start" and "busy" -- and
  // passing them the other way round would make the page hold state the hook
  // already publishes.
  const compaction = useConversationCompaction(transport.compact, conversationId, paramsAgentId);
  const numberedCompaction = useNumberedCompaction(
    transport.compact,
    compaction,
    transport.commands?.scopeKey ?? transport.reload?.scopeKey ?? conversationId,
  );

  // A host may open this page asking for its compaction panel; the request is
  // answered once, so a re-render or a frame arriving never asks again.
  useCompactionRequest(props.params?.compaction, compaction.prepare);

  /**
   * The newest authoritative read a commit asked for, or 0 before any landed.
   *
   * The number is the request's own sequence, not a count: a second read that
   * starts before the first one settles makes the first stale, and a value the
   * live merge has not seen yet is the only thing that can apply a snapshot.
   */
  const readSeq = useRef(0);
  const [authoritativeRead, setAuthoritativeRead] = useState(0);

  /** The feed as of this render, so a promise can compare against what is new. */
  const feedNow = useRef(feed);

  feedNow.current = feed;

  // A page can be switched to another conversation; the sequence and the
  // generation describe the previous one and are reset with it.
  useEffect(() => {
    readSeq.current = 0;
    setAuthoritativeRead(0);
  }, [conversationId]);

  const owner = paramsAgentId ?? transport.agentId ?? null;
  const files = useConversationFiles(transport.files, owner, conversationId);
  const hasAttachments = files.state.attachments.length > 0;
  const live = useConversationLive(
    {
      conversationId,
      agentId: owner,
      hasAttachments,
      hasPendingApproval:
        props.pendingApprovals?.some((approval) => approval.state === "pending") === true,
      ...(props.queuedCount === undefined ? {} : { queuedCount: props.queuedCount }),
      send: (text) =>
        sendWithConversationFiles(
          transport.send,
          files.files,
          files.key,
          text,
          t("page.conversation.files.confirmBeforeSending"),
        ),
      ...(transport.draftKeyOf === undefined ? {} : { draftKeyOf: transport.draftKeyOf }),
      ...(files.files === undefined ? {} : { attachments: files.files.memory }),
      stop: transport.stop,
      readDraft: transport.readDraft,
      writeDraft: transport.writeDraft,
      ...(transport.liveDrafts === undefined ? {} : { liveDrafts: transport.liveDrafts }),
      ...(transport.reload === undefined ? {} : { reload: transport.reload }),
      ...(transport.commands === undefined ? {} : { commands: transport.commands }),
      ...(transport.contextLimit === undefined ? {} : { contextLimit: transport.contextLimit }),
      // The reading commands' one host verb. A page that opened another page
      // itself would be a second navigation policy beside the host's.
      openPage: props.openPage,
      ...(transport.model === undefined ? {} : { openModelPicker }),
      active: props.active,
      scrollRef: scroller,
      // The word asks for a preview. The compaction surface is created above this
      // call so the hook can hand it in: one store per page, alive as long as the
      // page is, because a preview belongs to the reader looking at it.
      onCompaction: compaction.prepare,
      ...(numberedCompaction === undefined ? {} : { onNumberedCompaction: numberedCompaction }),
      compactionBusy: compaction.busy,
      // The commit's own start arms the snapshot: a message that finishes while
      // the engine is writing is newer than the fold and must survive it. Only an
      // executed commit publishes a read generation, below.
      ...(compaction.phase.kind === "committing" ? { compactionCommitting: compaction.phase } : {}),
      ...(authoritativeRead === 0 ? {} : { compactionRead: authoritativeRead }),
    },
    feed.blocks,
  );

  const { pendingApprovals, onAnswerApproval, queuedCount, workflowRuns, workflowRunsFailure } =
    props;
  const { subagents, topicBoundaries, onOpenTranscript, transcript } = props;

  /*
   * Re-read the history once a compaction has landed.
   *
   * A commit folds messages on disk and the engine pushes nothing afterwards --
   * not a content frame, not a topic frame -- so a page that waited to be told
   * would keep drawing a stream that no longer exists until the reader reloaded
   * the whole window. The receipt is the only signal there is, which is why this
   * effect watches it rather than a transport event.
   *
   * "Exactly once" is the receipt object, not the phase name. The store publishes
   * one phase instance per transition and drops a repeat, so holding the receipt
   * here and comparing by identity is enough to keep a re-render, a changed verb
   * or an unrelated frame from asking again; the next compaction produces a
   * different receipt and is read then.
   *
   * A commit that executed nothing wrote nothing, so there is nothing to re-read:
   * the reader gets one request fewer and, more to the point, cannot be shown an
   * error about a refresh of history that did not change.
   */
  const reloadedFrom = useRef<CompactionPhase | null>(null);

  useEffect(() => {
    const phase = compaction.phase;

    if (phase.kind !== "receipt" || reloadedFrom.current === phase) return;

    reloadedFrom.current = phase;

    if (!phase.receipt.executed) return;

    // The feed owns the failure: it never rejects, and a refusal arrives as the
    // error state the page already draws, with the blocks that were read kept
    // beside it.
    const read = feedNow.current;
    const before = read.blocks.map((block) => block.id).join("\u0000");
    const seq = readSeq.current + 1;

    readSeq.current = seq;

    void feed.reload().then(() => {
      // A newer read started while this one was in flight: it owns the answer.
      if (seq !== readSeq.current) return;

      const now = feedNow.current;

      // A failed read left the list as it was; the snapshot stays armed so the
      // retry's answer is the one that applies it.
      if (now.status === "error") return;

      // The feed can answer without asking -- one request at a time -- and a
      // fresh array of the same blocks is not a new page.
      if (now.blocks.map((block) => block.id).join("\u0000") === before) return;

      setAuthoritativeRead(seq);
    });
  }, [compaction.phase, feed.reload]);

  /*
   * Give the keyboard back when the compaction surface leaves.
   *
   * The panel is drawn above the box and every way out of it -- cancel, closing
   * a receipt, closing a failure -- unmounts the control the reader just used.
   * The browser then has nothing focused and drops the focus to the body, so the
   * next keystroke lands there and the box in front of the reader appears not to
   * accept input until they click it. Because clicking cures it, the fault reads
   * as intermittent rather than as a lost focus, which is what made it hard to
   * name.
   *
   * "The surface left" is read from the phase rather than from a callback on the
   * three ways out: the store publishes `idle` for all of them, and a second
   * signal would be a second place to keep in step. Nothing else may move the
   * focus -- not a turn that starts or ends, not a re-render -- so the effect
   * acts only on the transition into `idle` and never on `busy` or on the
   * guards' own changes.
   *
   * The guards themselves live with the box, because they are about the box:
   * a running turn or a pane another instance owns refuses the keyboard, and a
   * reader with text selected is reading, not typing.
   */
  const wasCompacting = useRef(false);

  useEffect(() => {
    const showing = compaction.phase.kind !== "idle";
    const left = wasCompacting.current && !showing;

    wasCompacting.current = showing;

    if (!left) return;

    returnFocusToComposer(composerInput.current, {
      streaming: live.streaming,
      locked: live.locked,
    });
  }, [compaction.phase, live.locked, live.streaming]);

  // Only a request the engine is still listening for is a bar. Filtering here
  // rather than relying on the bar's own early return keeps this list -- and the
  // notice below, whose honesty rests on it -- about requests that are still
  // open, not about entries that were handed over and then drawn as nothing.
  const waiting = (pendingApprovals ?? []).filter((approval) => approval.state === "pending");

  // A bar with nowhere to send its answer is not a bar. Until the host supplies
  // the verb, the page draws none and says so in the composer instead; a control
  // that swallowed the reader's answer would leave the turn blocked with nothing
  // on screen admitting the press went nowhere.
  const answerable = onAnswerApproval !== undefined && waiting.length > 0;

  // The lookup is built from `live.blocks`: the list this page is drawing, with
  // the live turn merged into the history. That is the whole source -- nothing is
  // read from a store, a status field or the DOM.
  //
  // No memo. The merged list is assembled fresh on every render of this page, so
  // a memo keyed on it would never hit and would only make the dependency look
  // expensive. Scanning a few hundred blocks is cheaper than the render it
  // happens in.
  const isToolCallVisible = createToolCallLookup(live.blocks);

  // The topic dividers this page can honestly draw. `dividersFor` pairs each
  // named block with the group it ends at; a boundary whose message is not on
  // this page is skipped there rather than clamped to an edge here.
  //
  // Both halves are computed from `live.blocks`, so a divider moves with the
  // content instead of being pinned to an index. No memo: the grouped list is
  // rebuilt on every render anyway, and a memo keyed on it would never hit.
  const topicDividers =
    topicBoundaries === undefined ? [] : dividersFor(topicBoundaries, groupByMessage(live.blocks));
  const dividerBefore = new Map(
    topicDividers.map((divider) => [divider.beforeMessageId, divider.title]),
  );

  // Where a compaction folded the history, read from the summary rows already in
  // the blocks. The commit receipt is deliberately not consulted: it describes
  // one act, and a mark that must survive a refresh, a restart and a second pane
  // cannot be derived from a value only one pane saw once.
  const compactionCuts = new Set(compactionCutsFor(live.blocks).map((cut) => cut.beforeMessageId));

  const bars =
    answerable && onAnswerApproval !== undefined
      ? waiting.map((approval) => (
          <ApprovalBar
            key={approval.requestId}
            approval={approval}
            onAnswer={onAnswerApproval}
            isToolCallVisible={isToolCallVisible}
          />
        ))
      : null;

  // A request the engine is holding the turn for is a notice in its own right,
  // even though nothing posts the controller's `awaiting-approval` code today:
  // the approvals arrive as a prop, so the page is the one that knows a turn is
  // blocked on an answer.
  //
  // The sentence does not depend on whether a bar was drawn, and that is the
  // point rather than an oversight. It states one fact -- the turn is waiting for
  // approval -- and points at no control, so it is equally true with a bar above
  // the box and with none: it cannot invite the reader to answer something that
  // has nothing on screen to answer with. A sentence that named the control would
  // have to be branchable, and the branch where nothing was drawn would be the
  // lie worth avoiding.
  const noticeCode = live.composer.notice ?? (waiting.length > 0 ? "awaiting-approval" : null);

  // A ref as well as the state: two clicks can arrive before React commits the
  // disabled attribute, and the ref is the check that closes that window. The
  // state is only what paints the pending control.
  const pending = useRef(false);

  const requestOlder = useCallback((): void => {
    if (pending.current) return;

    pending.current = true;
    setLoadingOlder(true);

    void (async () => {
      try {
        await feed.loadOlder();
      } catch {
        // The feed promises not to reject and owns the error state. A throw here
        // would be a host bug, and letting it escape a click handler would turn
        // it into an unhandled rejection instead of the visible state next door.
      } finally {
        pending.current = false;
        setLoadingOlder(false);
      }
    })();
  }, [feed.loadOlder]);

  // The context reading's one control: the chip opens the page its figure is
  // read from. The params name the pair -- the conversation and the agent that
  // owns it -- for the same reason the `/context` command's do: two panes ask
  // for two tabs, and two agents' implicit `default` conversations share one
  // id, so the owner is the half that tells them apart. A pane that follows the
  // window names the window's pair through the transport; a pane whose params
  // pin a conversation but no owner carries only the id, and the host resolves
  // that as a legacy scope rather than filling the owner in. With no host verb
  // the chip keeps its reading and offers no button that would do nothing.
  const contextAgentId =
    paramsConversationId === null ? (transport.agentId ?? null) : paramsAgentId;
  const openContextPage =
    typeof props.openPage === "function"
      ? (): void => {
          props.openPage("context", contextPageParams(conversationId, contextAgentId));
        }
      : undefined;

  // The context reading's one element, drawn in the row under the composer it
  // describes. `contextChip` answers `undefined` when the host has no figure, so
  // the row is not grown around nothing.
  const contextReading = contextChip(props.contextView, openContextPage);

  // The pair the workflow strip may draw for. Both halves are needed: the engine
  // attributes a run to an agent *and* a conversation, and a page that could name
  // only one would be guessing at the other. `null` means the page names no pair,
  // which the strip treats as "nothing to draw" rather than as an empty reading.
  const workflowConversation: WorkflowRunsScope | null =
    contextAgentId === null || conversationId === null
      ? null
      : { agentId: contextAgentId, conversationId };
  const workflowStrip =
    workflowRuns === undefined && workflowRunsFailure === undefined ? null : (
      <ConversationWorkflowRuns
        {...(workflowRuns === undefined ? {} : { reading: workflowRuns })}
        conversation={workflowConversation}
        {...(workflowRunsFailure === undefined ? {} : { failure: workflowRunsFailure })}
      />
    );

  // The newest turn's reminders, drawn only because the host read the preference
  // on: the page never asks for the text, so an absent prop is the whole gate.
  const reminderBlocks =
    props.reminders === undefined || props.reminders.length === 0 ? null : (
      <SystemReminders reminders={props.reminders} show />
    );

  // The same facts go to the one pane every host draws. The values are one
  // object rather than an inline prop list because the pane's props and the
  // page's own state have to stay in step as the page grows.
  const readingProps = {
    status: feed.status,
    error: feed.error,
    hasMore: feed.hasMore,
    blocks: live.blocks,
    dividerBefore,
    compactionCuts,
    expandedMessageIds: expandedMessages,
    onToggleExpanded,
    loadingOlder,
    onLoadOlder: requestOlder,
    ...(subagents === undefined ? {} : { subagents }),
    ...(onOpenTranscript === undefined ? {} : { onOpenTranscript }),
    following: live.following,
    onJumpToLatest: live.jumpToLatest,
    scrollerRef: scroller,
  };

  return (
    <PageSurface
      // The surface draws no title band here: a dock tab and an editor tab
      // already name the page, and the context reading lives in the footer under
      // the composer it describes. Omitting the props rather than hiding the
      // rows keeps the surface's slots honest.
      scroll="page"
      // The composer is the surface's footer, not part of the body: it has to stay
      // put while the conversation scrolls under it. Passing it as a child put it
      // inside the scrolling box, where a long conversation pushed it out of sight
      // -- which is the one control the page exists for.
      //
      // The bars go in the same footer, above the box and in the engine's order,
      // because that is where the answer is typed: a request that blocks the turn
      // and a box that cannot be used without answering it belong in one place.
      // One bar per request -- two waiting requests are two questions, and a single
      // merged strip would hide one of them behind the other.
      //
      // The queued line sits between the bars and the box, and nowhere else. It is
      // the answer to "did my message go anywhere?" -- the question a reader has
      // while a turn is running -- so it belongs next to the control they just
      // used. It is not in the reading order of the conversation: it describes
      // turns that have not started, so putting it among the blocks would file it
      // after messages it precedes. And it is drawn above the box rather than
      // inside it, so a long conversation cannot push it out of sight -- the same
      // reason the composer is in the footer.
      footer={
        <div style={FOOTER_STACK}>
          {bars}
          {/* Spread rather than pass `undefined`: the prop type is optional, not
              optional-and-undefined, so a caller without an answer omits it
              instead of handing over a value the component would have to
              interpret. */}
          <QueuedLine {...(queuedCount === undefined ? {} : { count: queuedCount })} />
          {/* The workflow strip sits with the queued line: both answer "is the work
              I started still going?", which is the question the reader has while
              the box is busy. It draws itself only when it has something the
              engine reported, and it never offers a control. */}
          {workflowStrip}
          {reminderBlocks}
          {/* The compaction panel sits directly above the box, and below the bars:
              a preview is a decision about this conversation's history, so it
              belongs next to the control that asked for it, and a waiting request
              still has to be answered before the reader can act on the preview. */}
          <CompactionPanel
            phase={compaction.phase}
            preselectIndex={compaction.preselectedBlockIndex}
            onConfirm={compaction.commit}
            onCancel={compaction.cancel}
            onRetry={compaction.prepare}
            onReprepare={compaction.prepare}
            /* The same rule the box follows, for the same reason. Two panes of
               one conversation each hold a store, but the engine keeps one
               pending preview per conversation: whichever pane spends the handle
               first wins, and the other is answered `prepare-expired` for an act
               it did not perform. The unfocused pane therefore reads the preview
               without being able to commit it, exactly as it mirrors the draft
               without being able to type into it. */
            locked={props.active === false}
          />
          <ConversationCommandFeedback live={live} />
          <ConversationFiles
            state={files}
            locked={live.locked || live.composer.state === "sending"}
            toolbar={(attachment: ReactNode) => (
              <div className="hz-conversation-toolbar">
                {attachment}
                {transport.model === undefined ? null : (
                  <ConversationModelPicker
                    key={JSON.stringify([owner, conversationId])}
                    model={transport.model}
                    legacy={conversationId === "default"}
                    request={modelRequest}
                    locked={
                      live.locked ||
                      modelWriting ||
                      live.composer.state === "sending" ||
                      live.composer.state === "streaming"
                    }
                  />
                )}
                {contextReading === undefined && live.contextLimitReceipt === null ? null : (
                  <div
                    className="hz-conversation-toolbar__context"
                    data-testid="conversation-context"
                  >
                    {contextReading}
                    {live.contextLimitReceipt === null ? null : (
                      <span role="status">{live.contextLimitReceipt}</span>
                    )}
                  </div>
                )}
              </div>
            )}
          >
            <Composer
              hasAttachments={hasAttachments}
              sendDisabled={modelWriting}
              inputRef={composerInput}
              value={live.draft}
              onChange={live.setDraft}
              onSend={live.submit}
              onStop={live.composer.stop}
              state={live.composer.state}
              error={live.composer.error}
              notice={noticeText(noticeCode, t)}
              locked={live.locked}
              commandSupport={{ reload: live.reloadSupport }}
              commandReadiness={live.commandReadiness}
              {...(transport.commands?.runtimeWords === undefined
                ? {}
                : { runtimeCommandWords: transport.commands.runtimeWords })}
              commandReasonText={commandReasonText}
              commandMenuLabel={t("page.composer.commandMenu")}
              commandDescriptions={live.commandDescriptions}
              openCommandMenuSignal={live.openCommandMenuSignal}
            />
          </ConversationFiles>
        </div>
      }
    >
      {/* The page's one heading, drawn for the accessibility tree only: a dock or
          editor tab already prints the title, so a visible band would be the same
          words a second time. */}
      <h1 className={SCREEN_READER_TITLE_CLASS}>{t("page.conversation.title")}</h1>
      {/* The reading pane owns one scroller and the control that returns to the
          newest message: the page hands it the states, the blocks and the follow
          decision, and decides nothing about how they are laid out. The scroller
          ref is the follower's own handle on that box, which is why it is passed
          through rather than queried from here.

          Every host draws this same pane; there is no second conversation body
          to choose between. */}
      <ConversationReadingLayout {...readingProps} />
      {/* The transcript sits outside the scroller on purpose: it is a panel over
          the conversation, so the reading position underneath must not move while
          it is open -- closing it returns the reader exactly where they were. The
          page renders whatever the host hands it and owns no open/closed state,
          because the transcript's data and the choice of run are both the host's. */}
      {transcript ?? null}
    </PageSurface>
  );
}

/**
 * The sentence for a notice code.
 *
 * The codes are the state machine's, the words are the page's: keeping them apart
 * is what lets one state machine serve two shells whose phrasing may differ.
 *
 * @param notice the code, or `null`
 * @param t the translator
 * @returns the sentence, or `null` when there is no notice
 */
function noticeText(
  notice: ReturnType<typeof useConversationLive>["composer"]["notice"],
  t: ReturnType<typeof useT>,
): string | null {
  switch (notice) {
    case "queued":
      // The message was accepted; it is waiting for its turn to start. Telling
      // the reader to "try again" describes a failure that did not happen.
      return t("page.conversation.queued");
    case "stopped":
      return t("page.composer.stopped");
    case "stopping":
      return t("page.composer.streaming");
    case "awaiting-approval":
      // The wait is not a failure, so it must not borrow a failure's sentence.
      // "Try again in a moment" invited the reader to resend a message the engine
      // is holding on purpose, and the resend would have been refused -- the one
      // thing the sentence promised was the thing it could not deliver.
      //
      // What is left is the fact: the turn is waiting for approval. It is the same
      // wording the pending tool card and each bar use, which is deliberate -- one
      // state, one phrase, whichever layer draws it.
      //
      // It is also the reason no second sentence is needed for a host that supplied
      // no answer verb: this one describes the wait and stops there. It points at
      // no control, so it cannot promise one that is not on screen. A page that
      // wanted to say "answer it below" would need a key of its own, and saying it
      // in the branch where nothing was drawn is precisely the lie to avoid.
      return t("component.message.toolAwaitingApproval");
    default:
      return null;
  }
}

/** Registration for the main conversation page. */
export const conversationPage: PageDefinition<ConversationPageParams> = {
  id: "conversation",
  titleKey: "page.conversation.title",
  icon: "info",
  allowMultiple: true,
  /**
   * Identify one instance: the window's view, one conversation, or one named split.
   *
   * Why every params shape names an instance
   *   A tab that names no conversation follows the window, which is one
   *   conversation at a time; two "whatever the window shows" requests are the same
   *   instance, not two. Returning `null` here made the host open a duplicate on
   *   every such request, and the contract pairs a null key with
   *   `allowMultiple: false`, which this page cannot declare. The window's key is
   *   marked so it cannot collide with an engine id.
   *
   * Why a split only changes the key when it is named
   *   The suffix exists to tell a second view of one conversation from the first,
   *   and only `splitOf` gives that view a stable name. An unnamed split has none,
   *   and inventing a sequence number would hand the same tab a different identity
   *   after a restart. It therefore carries the conversation's identity, so a
   *   reopen focuses it; an opener that wants a second pane names it.
   *
   * @param params the page's own params, without the tab's routing key
   * @returns the instance key; never null, because every params shape names either
   *   a conversation or the window's view
   */
  instanceKey: (params) => {
    const named =
      typeof params.conversationId === "string" && params.conversationId !== ""
        ? params.conversationId
        : null;
    const base = params.followsWindow === true || named === null ? WINDOW_INSTANCE_KEY : named;
    const splitOf =
      params.split === true && typeof params.splitOf === "string" && params.splitOf !== ""
        ? params.splitOf
        : null;

    return splitOf === null ? base : `${base}#split-${splitOf}`;
  },
  component: ConversationPage,
};
