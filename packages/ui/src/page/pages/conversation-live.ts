/**
 * The conversation page's live half.
 *
 * Why this is a hook rather than more JSX in the page
 *   The page already draws five feed states and owns the "load older" control;
 *   adding a composer, a live turn and the follow logic inline would make one
 *   function that reads as three different screens. This file owns the one thing
 *   the live half actually is: what to send, what is arriving, and where the
 *   reader is looking.
 *
 * Why the blocks are merged here rather than in the page
 *   Two sources describe one conversation: the feed holds pages read from the
 *   engine, and the live store holds the turn that is still arriving. The page
 *   must draw them as one list, and deciding the merge point -- live blocks after
 *   history, a live block replaced in place -- is a rule, so it lives where it
 *   can be tested without a component.
 *
 * Why the draft is read before the first paint and written on a delay
 *   A page that mounted with an empty box and filled it a moment later would show
 *   the reader their own text appearing twice. Writing on every keystroke would
 *   put a file write behind each one.
 *
 * Why the draft lives in the shared store
 *   The same conversation can be open in two panels, and there is one unsent
 *   sentence, not two. A page-local `useState` gave each panel its own copy: one
 *   panel showed a draft the other did not, and which one the send button used
 *   depended on which panel the reader happened to press. The store is keyed by
 *   conversation, so a keystroke in one panel is visible in the other on the next
 *   frame, and the page only decides what to draw.
 *
 * Why only the focused panel may write
 *   Two writers on one text either have to merge two cursors (a guess about
 *   where the other one was) or overwrite each other (typing eats typing). One
 *   writer is the only arrangement that cannot lose a keystroke silently. The
 *   other panels stay readable, and when focus moves the new one starts writing
 *   at the next keystroke; there is nothing to confirm, because the reader's act
 *   of moving focus is the decision.
 *
 * Why the box is not seeded while the read is in flight
 *   The read is asynchronous. Seeding the store with the box's current text
 *   would mark the conversation as known and make the stored draft lose -- so a
 *   reader who did nothing would still lose their sentence. The store's own
 *   `hydrate` writes only into an unread slot, and the composer sketches the
 *   unread state rather than pretending it is empty.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import type { Block } from "@haruyuki/protocol";
import { useT } from "../../i18n/index.js";

import type { CommandSupport } from "../conversation-commands.js";
import { readConversationCommand } from "../conversation-command-tree.js";
import type {
  ContextLimitTransport,
  ConversationCommandTransport,
  ReloadTransport,
} from "../conversation-transport.js";
import {
  createDraftShare,
  useOptionalDraftShare,
  type DraftShare,
  type DraftValue,
} from "../drafts/index.js";
import {
  useWorkspaceDraft,
  type AttachmentMemoryPort,
  type DraftKeyOf,
} from "../drafts/workspace-drafts.js";
import { createScrollFollower, type ScrollFollower } from "../scroll-follow.js";
import { mergeBlocks } from "./conversation-history-live.js";
import { lostRound } from "./conversation-live-round.js";
import { useComposerState, type ComposerController, type SendOutcome } from "../use-composer.js";
import { useLiveFeed, type LiveFeedReading } from "../live-feed.js";
import { unionOf } from "../live-commit-boundary.js";

import { useConversationCommandBook } from "./conversation-command-book.js";
import { useConversationCommandRun, useConversationReload } from "./conversation-command-run.js";
import { stripConversationSecretValue } from "./conversation-settings-commands.js";
import { localConversationCommand, opensCommandHelp } from "./conversation-command-routing.js";
import { useCommandDescriptions } from "./conversation-local-actions.js";
import { useLocalActionCall } from "./conversation-local-call.js";
import { useConversationRetirement } from "./conversation-live-retirement.js";
import {
  useConversationSystemPromptEdit,
  type SystemPromptEdit,
} from "./conversation-system-prompt-edit.js";
/** How long a keystroke waits before the draft is written, in milliseconds. */
export { DRAFT_WRITE_DELAY_MS } from "../drafts/workspace-drafts.js";

/**
 * The store key a page uses before it has a conversation to key a draft by.
 *
 * It is not a conversation id and never goes to disk: a page whose conversation
 * has not been created yet still accepts text, and that text is handed to the
 * conversation when it appears. The value is not shaped like an engine id on
 * purpose, so it cannot collide with one.
 */
export { UNCONNECTED_DRAFT_KEY } from "../drafts/draft-scope.js";

/**
 * A subscriber that never fires.
 *
 * The fallback for a host that keeps one conversation: it supplies no `read` and
 * no `subscribe`, and its own boundary already re-renders this page whenever that
 * one conversation changes. `useSyncExternalStore` requires a stable function, so
 * this is a module constant rather than an inline arrow.
 *
 * @returns an unsubscribe that has nothing to do
 */
function subscribeToNothing(): () => void {
  return () => undefined;
}

/** What the page must supply from its transport. */
export interface ConversationLiveOptions {
  /** The conversation whose draft and turns these are, or `null` before one exists. */
  readonly conversationId: string | null;
  /** Send one message. Never throws: a throw becomes a failed outcome. */
  readonly send: (text: string) => Promise<SendOutcome>;
  readonly hasAttachments?: boolean;
  readonly hasPendingApproval?: boolean;
  /**
   * How many turns the engine is holding for this conversation, when the host
   * has an answer.
   *
   * This is the queued notice's terminal and the only reading that can withdraw
   * it: the notice claims the engine is holding this message, and the queue is
   * the engine's statement about exactly that. Absent means "not known", which
   * withdraws nothing -- never zero, because a zero read before the engine spoke
   * would be a departure the page invented.
   */
  readonly queuedCount?: number;
  /** Ask the engine to stop the running turn. */
  readonly stop: () => void;
  /** Read a stored draft; `null` when the conversation has none. */
  readonly readDraft: (conversationId: string) => Promise<string | null>;
  /** Write one conversation's draft; the caller debounces. */
  readonly writeDraft: (conversationId: string, text: string) => Promise<void>;
  readonly liveDrafts?: boolean;
  /**
   * The agent that owns the conversation, when the host can name it.
   *
   * The engine gives every agent its own implicit conversation called `default`,
   * so the conversation id alone does not identify a draft: two agents' `default`
   * boxes would share one text. The pair is the store key, and this option is the
   * owner half of it.
   *
   * Omitted or `null` is not an error: it means the host has not named an owner,
   * and the page keys the draft by the conversation alone -- exactly the key the
   * editor's panel has always used. Scoping is therefore on once a host passes
   * this, and identical to the old behaviour until then.
   */
  readonly agentId?: string | null;
  /**
   * The host's on-disk key for a draft pair, when it stores them under one.
   *
   * The page still calls only {@link ConversationLiveOptions.readDraft} and
   * {@link ConversationLiveOptions.writeDraft}, with one string; this mapping
   * decides that string. Omitted means the conversation id, which is the file
   * layout every shell had before the pair existed, so a host that says nothing
   * sees no change. A host that scopes its own keys -- the desktop's unowned
   * `default` is the case -- injects its mapping here rather than teaching this
   * page a disk format.
   */
  readonly draftKeyOf?: DraftKeyOf;
  /**
   * The attachment memory to hold while a view of this conversation is open.
   *
   * The attachments themselves belong to another module, whose `retain` is an
   * idempotent retained-set. This page counts the views of the pair and calls
   * `retain` when the first one opens and `release` when the last one closes, so
   * two panels of one conversation share the memory and closing one does not
   * clear what the other is showing. Omitted is a no-op, which is what a host
   * without attachment memory passes.
   */
  readonly attachments?: AttachmentMemoryPort;
  /**
   * Whether this instance is the focused one, from the page's `active` prop.
   *
   * Only the focused instance writes. Absent means the page has not been taught
   * to pass it; the box then stays writable, because locking an instance on a
   * missing fact would make every page that has not been updated read-only.
   */
  readonly active?: boolean;
  /**
   * Whether a compaction of this conversation is in flight.
   *
   * Derived by the caller from the compaction phase, not owned here: the page
   * must not learn the store's vocabulary. While true the box is read-only for
   * the same reason an unfocused one is -- the reader should not send a message
   * into the history that is being compacted -- and it says nothing, because
   * the panel above the composer is already saying what is happening.
   */
  readonly compactionBusy?: boolean;
  /**
   * Ask for a compaction of this conversation, when the page is wired to one.
   *
   * The page only reports that the reader typed the command. Finding the
   * conversation's owner, calling the command layer and drawing the panel all
   * belong to the host: this page knows a conversation id and nothing else.
   * Absent means the entry is not wired yet; the command then sends nothing
   * rather than falling back to a message the engine would read as prose.
   */
  readonly onCompaction?: () => void;
  readonly onNumberedCompaction?: (number: number, complete: () => void) => Promise<string | null>;
  /**
   * The page contract's own verb for opening another page, when the host wired
   * it.
   *
   * `/context` and `/usage` are local actions: they put a page in front of the
   * reader instead of sending anything, and they carry the section they want
   * through the params record `openPage` already takes -- the frame persists it
   * and the page reads it back as `props.params`, so naming a section needs no
   * new contract field. Absent means the page has not been taught to pass
   * `openPage` yet; the command then sends nothing and keeps the draft, rather
   * than falling back to a message the engine would read as prose.
   */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  readonly openModelPicker?: (complete: () => void) => void;
  readonly commands?: ConversationCommandTransport;
  /**
   * The phase of a commit that is being written, or `undefined`.
   *
   * A commit rewrites the conversation on disk and hands the engine's ids to the
   * messages it kept, so the reader's own send keeps a *local* id (`user-msg-...`)
   * that no read will ever serve. A page that merges by id alone therefore draws
   * the sentence twice -- once from history, once from the live store -- and
   * brings back messages the fold removed.
   *
   * The snapshot is taken when the commit *starts*, not when its receipt arrives:
   * a message that finished while the engine was writing is new content, and a
   * snapshot taken at the receipt would retire it. The value is the phase object,
   * whose identity the store changes once per transition.
   */
  readonly compactionCommitting?: unknown;
  /**
   * One per authoritative compaction read that landed, or `undefined`.
   *
   * The page bumps this only after the `reload()` a commit's receipt asked for
   * has settled with a page that differs from what was on screen. It is the read's
   * completion, not a history array identity: a paging request, a loading state or
   * a reload the feed short-circuited all change `history` without being the read
   * a commit is waiting for.
   */
  readonly compactionRead?: number;
  readonly reload?: ReloadTransport;
  /**
   * The context-window write `/context-limit` performs, when the host wired one.
   *
   * The page owns the grammar and the floor; the host owns the engine call and the
   * store writeback. Absent is a real state -- a shell with no settings route --
   * and the command then says it is not available here instead of sending the
   * line as a message the engine would read as prose.
   */
  readonly contextLimit?: ContextLimitTransport;
  /**
   * The renderer's one draft share, when the caller wants to pass it directly.
   *
   * Normally the share arrives through {@link useOptionalDraftShare} -- the
   * shell provides one above every page -- so a page needs no prop for it. This
   * option exists for a test or a host that wires the share itself, and it wins
   * over the provided one when both are present.
   */
  readonly drafts?: DraftShare;
  /** The element the conversation scrolls in, once it exists. */
  readonly scrollRef?: RefObject<HTMLElement | null>;
  /** Test seam: the delay before a draft write. */
  readonly draftDelayMs?: number;
}

/** Everything the page renders from. */
export interface ConversationLive {
  /**
   * The draft in the box: text, `null` when a completed read found none, or
   * `undefined` when nothing has been read or typed yet.
   *
   * The page hands this straight to the composer, which draws the three states
   * differently. A page that wrote `draft ?? ""` here would report a failed read
   * as an empty box and lose the distinction the store exists to keep.
   */
  readonly draft: DraftValue;
  /** Replace the draft and schedule its write. Ignored while locked. */
  readonly setDraft: (next: string) => void;
  /**
   * Whether this instance is read-only because another one has the focus or a
   * compaction of this conversation is in flight.
   */
  readonly locked: boolean;
  /** The composer's state machine. */
  readonly composer: ComposerController;
  /** The blocks to draw, history first and the arriving turn after it. */
  readonly blocks: readonly Block[];
  /** Whether a turn is currently growing. */
  readonly streaming: boolean;
  /**
   * Whether new content will scroll into view on its own.
   *
   * The page draws its "jump to latest" affordance whenever this is false, which
   * is exactly "the reader is not at the bottom". Whether there is anything new
   * below is a different question, and the tab title answers it.
   */
  readonly following: boolean;
  /** Scroll to the bottom and follow again. */
  readonly jumpToLatest: () => void;
  /** Send what is in the box, or run the one command it holds. */
  readonly submit: () => void;
  readonly commandIssue: CommandIssue | null;
  readonly commandDetail: CommandDetail | null;
  readonly selectRenameTarget: (target: "agent rename" | "session rename" | null) => void;
  readonly commandReadiness: (path: string) => string | undefined;
  readonly commandState: ReturnType<typeof useConversationCommandRun>["state"];
  /**
   * The bare `/agent system` box: the prompt the reader writes, and its verbs.
   *
   * Kept apart from the receipt on purpose. The box owns the text, the shared
   * run store owns the line the host answered with, and the page owns which
   * binding an apply is filed under.
   */
  readonly systemPromptEdit: SystemPromptEdit;
  /**
   * The line the last setting command left, or `null`.
   *
   * Two commands answer here, because neither opens a page the reader can watch:
   * `/context-limit` states the window that now applies once the host says the
   * engine took it, or the engine's own words when it refused, and `/context
   * pending` states what the report said -- or why no report was read. A refusal
   * the page decided itself leaves the text where it was typed.
   */
  readonly contextLimitReceipt: string | null;
  readonly reloadState: ReturnType<typeof useConversationReload>["state"];
  readonly reloadSupport: CommandSupport;
  readonly openCommandMenuSignal: number;
  /**
   * What the command menu says about each row, in the reader's language.
   *
   * The copy sits beside the command table rather than in the page, so a command
   * added there arrives with its description instead of waiting for a second
   * list to catch up. A page hands this straight to the composer.
   */
  readonly commandDescriptions: ReturnType<typeof useCommandDescriptions>;
  /** Whether the page has a conversation to send into at all. */
  readonly ready: boolean;
}

type CommandIssue = "unknown-command" | "invalid-params" | "unsupported" | "unconfirmed";
type CommandDetail = {
  readonly text: string;
  readonly reason?: string;
  readonly replacement?: string;
  readonly rename?: { readonly name: string; readonly scope: string | null };
};

/**
 * Build the page's live half.
 *
 * @param options the transport verbs, the conversation and the compaction seams
 * @param history the blocks the feed already holds
 * @returns the draft, the turn and the scroll state
 */
export function useConversationLive(
  options: ConversationLiveOptions,
  history: readonly Block[],
): ConversationLive {
  const t = useT();
  const feed = useLiveFeed();
  const conversationId = options.conversationId;

  // The owner half of the retired key. The engine gives every agent its own
  // implicit conversation called `default`, so the conversation id alone would
  // let the page that ran a commit in one agent's `default` retire a block in
  // another agent's. A page whose host cannot name the owner keys by the
  // conversation alone, which is the path the editor's panel renders; the
  // encoding and that fallback live in `live-commit-boundary.ts`.
  const agentId = options.agentId ?? null;
  const contextLimit = options.contextLimit;
  const commandDescriptions = useCommandDescriptions();

  // The live turn of the conversation this page draws, not of whichever one the
  // window happens to be showing. A host that keeps one conversation supplies no
  // `read`, and the flat fields it does supply are then that conversation's -- so
  // the fallback is the same value, not a second answer. A host that keeps a
  // bucket per conversation supplies the read, and two panes on two conversations
  // then draw two different turns instead of the window's one.
  const bucket = useSyncExternalStore(
    // A host that supplies no subscriber is redrawn by its own boundary, which
    // is what already re-renders this page today; subscribing is additive.
    feed.subscribe ?? subscribeToNothing,
    () => feed.read?.(conversationId) ?? feed,
  );
  const live: LiveFeedReading = feed.read === undefined ? feed : bucket;

  // What a fold consumed, and what another page on this conversation already
  // retired: the snapshot, the read that applies it and the shared verdict are
  // one subject, and they live in their own hook so the merge below reads one
  // value from each rather than six effects inline.
  const { superseded, retiredElsewhere } = useConversationRetirement({
    agentId,
    conversationId,
    history,
    blocks: live.blocks,
    compactionCommitting: options.compactionCommitting,
    compactionRead: options.compactionRead,
  });

  // Following, until the reader scrolls away: a page that opens at the newest
  // message should not offer to go there.
  const [following, setFollowing] = useState(true);

  const onCompaction = options.onCompaction;
  const openPage = options.openPage;

  // Read-only has two causes and one look: another instance holds the focus, or
  // a compaction is rewriting the history this box would send into. Neither adds
  // a sentence -- the panel above says what is happening, and a second line
  // would be a second place the wording lives.
  const locked = options.active === false || options.compactionBusy === true;

  /**
   * The share this page writes through.
   *
   * The normal path is the renderer's share, provided above every page by the
   * shell: it is what makes two panels of one conversation agree. The explicit
   * `drafts` option is the same seam for a test or a host that wires the share
   * itself, and it wins when both are present.
   *
   * With neither, the page falls back to a private share so it still draws and
   * still writes its own drafts. That is a degraded path, not a second design:
   * a private share is single-panel correct and silently stops a second panel
   * from agreeing, which is the failure the shared store exists to remove. A
   * shell that wants the shared behaviour provides the share.
   *
   * The private share is not disposed on unmount: a StrictMode mount runs the
   * cleanup and then mounts again with the same refs, so disposing there would
   * leave the second mount reading a dead store and its typed text
   * unrecoverable. Nothing outlives the component either way -- the share is
   * reachable only from this ref, so the collector takes it with the page, and
   * its listeners were detached by `useDraft` when the page went away.
   */
  const provided = useOptionalDraftShare();
  const privateShare = useRef<DraftShare | null>(null);
  const share = options.drafts ?? provided ?? (privateShare.current ??= createDraftShare());

  /**
   * The draft's lifecycle: the shared slot, the debounced write, the single
   * writer and the clear a send performs.
   *
   * The slot is the host's key. A host that restores drafts publishes them with
   * `share.set(conversationId, ...)`, and a host whose files scope an implicit
   * `default` conversation by owner injects `draftKeyOf`; either way the page
   * reads exactly the string the host writes, so a snapshot is never silently
   * ignored. The default key is the conversation id, which is the slot the
   * editor's panel has always used. `agentId` still names the owner for the
   * scoped mapping, the attachment memory and the carry rules; it does not
   * rename the slot on its own.
   */
  const workspace = useWorkspaceDraft({
    share,
    conversationId,
    agentId: options.agentId ?? null,
    locked,
    readDraft: options.readDraft,
    writeDraft: options.writeDraft,
    ...(options.draftKeyOf === undefined ? {} : { draftKeyOf: options.draftKeyOf }),
    ...(options.liveDrafts === undefined ? {} : { liveDrafts: options.liveDrafts }),
    ...(options.draftDelayMs === undefined ? {} : { delayMs: options.draftDelayMs }),
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  });

  // The subscription inside the hook re-renders the page when any panel writes,
  // which is the whole of the cross-panel sync.
  const draft = workspace.value;
  const draftKey = workspace.memoryKey;
  const [issue, setIssue] = useState<{
    readonly draftKey: string;
    readonly text: string;
    readonly kind: CommandIssue;
  } | null>(null);
  const [detail, setDetail] = useState<
    | (CommandDetail & {
        readonly draftKey: string;
        readonly draft: string;
      })
    | null
  >(null);
  const [openCommandMenuSignal, setOpenCommandMenuSignal] = useState(0);
  const instanceId = useId();
  const settingsRequest = useRef(0);
  const commandIssue = issue?.draftKey === draftKey && issue.text === draft ? issue.kind : null;

  /** Replace the draft; the hook ignores this on a mirror and schedules the write. */
  const setDraft = (next: string): void => workspace.set(stripConversationSecretValue(next));

  /** Empty the box and its stored draft; a consumed command or a confirmed send. */
  const clearDraft = workspace.clear;

  const reload = useConversationReload(share, draftKey, options.reload, clearDraft);
  const reloadSupport = options.reload?.availability ?? "unknown";
  const hasModelPicker = options.openModelPicker !== undefined;
  // The settings entries, the skill prompts and the one readiness answer the
  // submit path asks are one reading of the command book; the block that
  // resolved them used to live here and moved to its own module.
  const {
    commands,
    sectionFor,
    readiness: commandReadiness,
  } = useConversationCommandBook({
    commands: options.commands,
    agentId,
    conversationId,
    hasPendingApproval: options.hasPendingApproval === true,
    hasAttachments: options.hasAttachments === true,
    send: options.send,
    reloadSupport,
    hasModelPicker,
    t,
  });
  const commandScope = commands?.scopeKey ?? null;
  const currentCommandScope = useRef(commandScope);
  currentCommandScope.current = commandScope;
  const commandRun = useConversationCommandRun({
    share,
    scope: commandScope === null ? null : JSON.stringify(["command", commandScope]),
    availability: commands === undefined ? "unsupported" : "supported",
  });

  const composer = useComposerState({
    conversationId,
    send: async (text) => {
      // The version the reader submitted, captured before the engine answers: an
      // acknowledgement that arrives after a later keystroke names this text and
      // this generation, not whatever the box holds when it lands.
      const current = workspace.read();
      const submitted = typeof current === "string" ? current : "";
      const submittedVersion = workspace.version();
      const outcome = await options.send(text);

      // Cleared here rather than by the caller: this is the one place that knows
      // the message actually left. A failed send keeps the text, and a send the
      // reader edited during keeps the edit -- the hook compares both the text
      // and the version.
      if (outcome.kind !== "failed" && outcome.retainDraft !== true) {
        workspace.clearSubmitted(submitted, submittedVersion);
      }

      return outcome;
    },
    stop: options.stop,
  });

  /** The scroll follower, created once and kept: it holds the follow decision. */
  const follower = useRef<ScrollFollower | null>(null);

  // The follower, rebuilt only when the element it watches changes identity.
  useEffect(() => {
    const node = options.scrollRef?.current ?? null;

    if (node === null) return;

    const created = createScrollFollower(() => node);
    follower.current = created;

    const view = node.ownerDocument.defaultView;

    if (view === null) return;

    const onScroll = (): void => {
      created.onScroll();
      setFollowing(created.state().following);
    };

    node.addEventListener("scroll", onScroll, { passive: true });

    // The follower holds the decision but never watches anything itself: growth
    // has to be reported to it. Without this, a following reader stayed where
    // they were while the answer grew below the fold -- the one thing "follow"
    // is supposed to do, not done.
    //
    // Two observers, because they answer two different questions and either one
    // alone leaves a hole:
    //
    // `ResizeObserver` on the content column catches growth that is not a DOM
    // change at all: an image finishing decode, a font arriving, a highlight pass
    // that changes line heights. It must watch the content rather than the
    // scroller, because the scroller is a fixed-height box whose own size never
    // changes when an answer grows -- watching it was why following still did
    // nothing after the report was wired at all.
    //
    // `MutationObserver` on the scroller's subtree catches the case the first one
    // cannot: the content column is whichever child the page drew this render, so
    // a fixed reference to "the first element child" goes stale the moment the
    // body switches between a skeleton, a state panel and the message list. A
    // subtree watch does not care which node is the column today.
    const report = (): void => {
      // `preservingAnchor` with no mutation is exactly the report: while
      // following it scrolls to the bottom, and while not following it leaves the
      // reader's place alone.
      created.preservingAnchor(() => undefined);
      setFollowing(created.state().following);
    };

    const Observer = node.ownerDocument.defaultView?.ResizeObserver;
    const reveal = node.ownerDocument.defaultView?.MutationObserver;
    const content = node.firstElementChild ?? node;

    const resize = typeof Observer === "function" ? new Observer(() => report()) : null;

    resize?.observe(content);

    const mutation = typeof reveal === "function" ? new reveal(() => report()) : null;

    mutation?.observe(node, { childList: true, characterData: true, subtree: true });

    return () => {
      node.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      mutation?.disconnect();
      follower.current = null;
    };
  }, [options.scrollRef]);

  // Hoisted rather than written inline: the local-action caller lists it as a
  // dependency, so a fresh arrow on every render would be an input that can never
  // be seen as unchanged. It answers about the draft store and the key, nothing
  // else, so those two are the whole of its dependencies.
  const stillHolds = workspace.stillHolds;

  // The local commands' caller: which action ran, and the line the last one left.
  // It owns the deferred clear because it owns the wait that decides it.
  const localCall = useLocalActionCall({
    conversationId,
    agentId,
    ...(contextLimit === undefined ? {} : { contextLimit }),
    clearDraft,
    openCommandMenu: () => setOpenCommandMenuSignal((count) => count + 1),
    ...(openPage === undefined ? {} : { openPage }),
    ...(onCompaction === undefined ? {} : { onCompaction }),
    stillHolds,
  });

  const startCommand = commandRun.run;
  const runCommand = useCallback(
    (path: string, args: string, draft: string): void => {
      if (commands?.supports(path) !== true || reload.state?.kind === "pending") return;
      const version = workspace.version();
      const settled = startCommand(() => commands.run(path, args));
      void settled?.then((reply) => {
        if (reply.kind === "completed" && currentCommandScope.current === commandScope) {
          workspace.clearSubmitted(draft, version, "command");
          if (path === "cd")
            openPage?.("settings", {
              section: "execution",
              field: "cwd",
              request: JSON.stringify([instanceId, ++settingsRequest.current]),
            });
        }
      });
    },
    [
      commandScope,
      commands,
      instanceId,
      openPage,
      reload.state?.kind,
      startCommand,
      workspace.clearSubmitted,
      workspace.version,
    ],
  );
  /**
   * The bare `/agent system` box.
   *
   * Apply goes through the same run store a typed line goes through and the
   * same confirmed binding: one operation, one receipt, and no model message
   * either way. The composer line that opened the box is spent only when the
   * host completed the write and the page is still on the binding it was typed
   * under -- the rule a typed command already follows.
   */
  const systemPromptEdit = useConversationSystemPromptEdit({
    available: commandReadiness("agent system") === undefined,
    locked,
    run: (prompt) => {
      if (commands?.supports("agent system") !== true) return null;
      const submitted = workspace.read() ?? "";
      const version = workspace.version();
      const settled = startCommand(() => commands.run("agent system", prompt));
      void settled?.then((reply) => {
        if (reply.kind !== "completed") return;
        if (currentCommandScope.current !== commandScope) return;
        workspace.clearSubmitted(submitted, version, "command");
      });
      return settled;
    },
  });

  const selectRenameTarget = (target: "agent rename" | "session rename" | null): void => {
    if (detail?.rename === undefined || detail.draftKey !== draftKey) return;
    setDetail(null);
    if (
      target !== null &&
      !locked &&
      detail.rename.scope === commandScope &&
      detail.draft === workspace.read()
    )
      runCommand(target, detail.rename.name, detail.draft);
  };

  const submit = useCallback((): void => {
    // Nothing to send while the draft is unread or absent, and an unfocused or
    // compacting panel must not send at all: its box is the reader's mirror, not
    // a second writer racing the focused one.
    const raw = workspace.read();
    if (locked || composer.state === "sending" || composer.state === "streaming") return;
    if (!raw?.trim()) {
      if (options.hasAttachments === true) void composer.send("");
      return;
    }

    const input = readConversationCommand(
      raw,
      commandReadiness,
      commands?.runtimeWords,
      commands?.supports("clear") === true,
    );
    setIssue(null);
    setDetail(null);
    switch (input.kind) {
      case "message":
        void composer.send(raw.trim());
        break;
      case "incomplete":
        setOpenCommandMenuSignal((count) => count + 1);
        break;
      case "unknown":
        setIssue({ draftKey, text: raw, kind: "unknown-command" });
        break;
      case "invalid":
        setIssue({ draftKey, text: raw, kind: "invalid-params" });
        setDetail({ draftKey, draft: raw, text: input.usage });
        break;
      case "unavailable":
        // The box opens even where this build has no writer for it: the reason
        // line below says why Apply is inert, which is more use than a dead end.
        if (input.path === "agent system" && commands !== undefined) {
          systemPromptEdit.openEditor();
        }
        if (input.path === "reload") {
          setIssue({
            draftKey,
            text: raw,
            kind: reloadSupport === "unsupported" ? "unsupported" : "unconfirmed",
          });
          break;
        }
        setDetail({
          draftKey,
          draft: raw,
          text: `/${input.path}`,
          reason: input.reason,
          ...(input.replacement === undefined ? {} : { replacement: input.replacement }),
        });
        break;
      case "rename-choice":
        setDetail({
          draftKey,
          draft: raw,
          text: "/rename",
          rename: { name: input.name, scope: commandScope },
        });
        break;
      case "command": {
        // The bare form is the reader's own box: the argument is prose, and the
        // one-line composer cannot show several lines of what is being edited.
        if (input.path === "agent system" && input.rawArgs.trim() === "") {
          systemPromptEdit.openEditor();
          break;
        }
        if (input.path === "reload") {
          if (commandRun.state?.kind !== "pending") reload.run();
          break;
        }
        if (input.path === "model" && options.openModelPicker !== undefined) {
          const version = workspace.version();
          options.openModelPicker(() => workspace.clearSubmitted(raw, version, "command"));
          break;
        }
        const section = sectionFor(input.path);
        if (section !== undefined && openPage !== undefined) {
          openPage("settings", {
            section,
            request: JSON.stringify([instanceId, ++settingsRequest.current]),
          });
          clearDraft();
          break;
        }
        if (opensCommandHelp(input.path)) {
          workspace.set(`/${input.path} `);
          break;
        }
        if (input.path === "compact" && input.args[0] !== undefined) {
          const numberOrHelp = input.args[0];
          if (numberOrHelp === "help" || options.onNumberedCompaction === undefined) {
            setDetail({
              draftKey,
              draft: raw,
              text: "/compact [n] | /compact help",
              reason: numberOrHelp === "help" ? "compact-help" : "compact-topic-unavailable",
            });
            break;
          }
          const version = workspace.version();
          void options
            .onNumberedCompaction(Number(numberOrHelp), () =>
              workspace.clearSubmitted(raw, version, "command"),
            )
            .then(
              (reason) => {
                if (reason !== null) setDetail({ draftKey, draft: raw, text: reason });
              },
              () =>
                setDetail({
                  draftKey,
                  draft: raw,
                  text: "/compact",
                  reason: "compact-topic-unavailable",
                }),
            );
          break;
        }
        const action = localConversationCommand(input.path);
        if (action !== undefined) localCall.run(action, input.args, raw);
        else runCommand(input.path, input.rawArgs, raw);
        break;
      }
    }
  }, [
    clearDraft,
    composer,
    commandReadiness,
    commandRun.state?.kind,
    commandScope,
    commands,
    draftKey,
    instanceId,
    localCall.run,
    locked,
    openPage,
    options.hasAttachments,
    options.onNumberedCompaction,
    options.openModelPicker,
    reload.run,
    reloadSupport,
    runCommand,
    sectionFor,
    systemPromptEdit.openEditor,
    workspace.clearSubmitted,
    workspace.read,
    workspace.set,
    workspace.version,
  ]);

  const jumpToLatest = useCallback((): void => {
    follower.current?.jumpToLatest();
    // The page moved to the bottom, so it is following again; the affordance has
    // nothing left to offer until the reader scrolls away.
    setFollowing(true);
  }, []);

  // The turn's own transitions, read from the frames rather than guessed from the
  // send: an answer that started is the engine's fact, and a send it accepted and
  // then never ran must not leave the stop button showing over nothing.
  // `null` until the first render settles, so a page mounted onto a turn that is
  // already growing adopts it once rather than being told twice. After that, only
  // a change drives the machine.
  const wasStreaming = useRef<boolean | null>(null);

  useEffect(() => {
    const previous = wasStreaming.current;

    wasStreaming.current = live.streaming;

    if (previous === null) {
      if (live.streaming) composer.turnStarted();

      return;
    }

    if (previous === live.streaming) return;

    if (live.streaming) composer.turnStarted();
    else composer.turnEnded();
  }, [composer, live.streaming]);

  // The queue count is the notice's terminal, and it is the notice's own
  // subject: the sentence claims the engine is holding this message, and this is
  // the engine's answer about exactly that queue. A failure block is not a
  // substitute -- it is content about one run, and the page holds no per-turn id
  // that would let it say whose ending it is looking at. Clearing on "an error
  // block appeared" would therefore also clear a notice for a message that is
  // still waiting, which is the confusion this wiring exists to avoid.
  //
  // The count is handed to the composer rather than decided here: the composer
  // owns which conversation its notice belongs to, so the two facts it needs to
  // compare -- the notice's conversation and the count's -- meet in one place.
  // An absent count is "the engine has not answered", which withdraws nothing.
  const queuedCount = options.queuedCount;

  useEffect(() => {
    if (queuedCount === undefined) return;

    composer.queueObserved(conversationId, queuedCount);
  }, [composer, conversationId, queuedCount]);

  // The notice's other ending: the round it promised ran and died before
  // writing. The block names no send, so this reports the one fact it has -- a
  // run that failed without producing text -- and the composer decides whether
  // it is this notice's. Failures already on the page when it opened are seeded
  // as reported rather than replayed: they predate the send that raised the
  // notice, so they cannot be that send's round.
  const reportedFailures = useRef<ReadonlySet<string> | null>(null);

  useEffect(() => {
    const blocks = live.blocks;
    const known = reportedFailures.current;
    const seen = new Set(known ?? []);

    for (const block of blocks) {
      if (block.type === "error") seen.add(block.id);
    }

    reportedFailures.current = seen;

    if (known === null) return;
    if (lostRound(blocks, known) === null) return;

    composer.roundFailed(conversationId);
  }, [composer, conversationId, live.blocks]);

  // Following the tail has to survive the arrival itself: the block list grows
  // after the reader asked for the bottom, and a follower told about the growth
  // beforehand cannot know how tall the new content is.
  //
  // Keyed on the blocks themselves rather than their count. A streaming answer is
  // one block whose *text* grows: the message id is stable, the id is stable, and
  // the array length never changes until the next paragraph starts. A report that
  // waited for the length to change therefore missed almost every delta of an
  // answer -- the page sat still while the text printed below the fold, and moved
  // only when a new block happened to appear, which reads exactly like "cannot
  // keep up, then stops".
  //
  // A changed array identity is what the store produces when anything in it
  // changed (it keeps the same object when nothing did), so this is one effect run
  // per delta and no run for a re-render that changed nothing.
  useEffect(() => {
    follower.current?.preservingAnchor(() => undefined);
  }, [history, live.blocks]);

  return {
    draft,
    setDraft,
    locked,
    composer,
    blocks: mergeBlocks(history, live.blocks, unionOf(superseded, retiredElsewhere)),
    streaming: live.streaming,
    following,
    jumpToLatest,
    submit,
    commandIssue,
    commandDetail: detail?.draftKey === draftKey && detail.draft === draft ? detail : null,
    selectRenameTarget,
    commandReadiness,
    commandState: commandRun.state,
    systemPromptEdit,
    contextLimitReceipt: localCall.receipt,
    reloadState: reload.state,
    reloadSupport,
    openCommandMenuSignal,
    commandDescriptions,
    ready: options.conversationId !== null,
  };
}
