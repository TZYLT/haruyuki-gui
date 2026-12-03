/**
 * The synthetic transport a conversation round trip is driven from.
 *
 * What this file is for
 *   The page has one end-to-end path -- frames in, a conversation on screen, an
 *   answer or a command out -- and every existing test stubs one end of it. The
 *   live tests hand the page a `LiveFeedValue`; the store tests hand
 *   `applyUpdate` a body; the shell tests drive a store the shell itself built.
 *   None of them starts from the frame the engine emits, so nothing would notice
 *   if the envelope, the close flag, the approval correction and the page
 *   stopped agreeing with each other. This file supplies that missing end: the
 *   frame builders, a store with the desktop shell's own bucket discipline, the
 *   approval answer path, and a mount that wires the real page inside the real
 *   providers.
 *
 * What is not here
 *   No behaviour is re-implemented. The reducer, the approval correction, the
 *   compaction store and the page are the shipped ones; only the wiring a shell
 *   would supply is written out, because the shells live in `apps/*`, which this
 *   package may not import. Where a shell's own choice is visible -- the bucket
 *   per conversation, the `reopen` permission on a correction -- the comment
 *   names the shell file it mirrors.
 *
 * Frame shapes
 *   Taken from `packages/protocol/src/frame`: `content.update` is a `stream`
 *   frame whose body is {@link ContentUpdateBody}, carrying `v: 1` and a `seq`
 *   from the core's single sequencer. {@link RoundtripStore.deliver} refuses an
 *   envelope that is not that frame rather than silently bucketing it, so a
 *   fixture that drifted from the wire fails here instead of in a screenshot.
 */

import { createElement, useMemo, useSyncExternalStore, type ReactElement } from "react";
import { act, render, type RenderResult } from "@testing-library/react";

import type {
  CompactionPhase,
  CompactionPreviewView,
  CompactionReceiptView,
} from "@haruyuki/core/compaction";
import type {
  ApprovalEntity,
  Block,
  BlockRole,
  BlockStatus,
  ContentUpdateBody,
  ErrorBlock,
  Frame,
  SummaryBlock,
  TextBlock,
  ToolCallBlock,
  ToolStatus,
} from "@haruyuki/protocol";

import { answeredApprovalUpdate } from "../approval-blocks.js";
import {
  ConversationFeedProvider,
  type ConversationFeedStatus,
  type ConversationFeedValue,
} from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type CompactionTransport,
  type ConversationTransport,
} from "../conversation-transport.js";
import { DraftShareProvider, createDraftShare, type DraftShare } from "../drafts/index.js";
import {
  INITIAL_LIVE_STATE,
  LiveFeedProvider,
  applyUpdate,
  blocksOf,
  isStreaming,
  type LiveFeedReading,
  type LiveFeedValue,
  type LiveState,
} from "../live-feed.js";
import type { ApprovalAnswer } from "../message/approval-bar.js";
import type { SendOutcome } from "../use-composer.js";
import { LocaleProvider } from "../../i18n/index.js";

import {
  conversationPage,
  type ConversationPageParams,
  type ConversationPageProps,
} from "./conversation.js";

/** Wire version of the frame envelope; `Frame["v"]` is this literal. */
const FRAME_VERSION = 1;

/** The channel `content.update` is registered on, per the frame type table. */
const CONTENT_UPDATE_CHANNEL = "stream";

/** The one frame type this round trip carries. */
const CONTENT_UPDATE_TYPE = "content.update";

/** A subscriber for a host that keeps no approvals, so `useSyncExternalStore` gets a stable pair. */
function subscribeToNothing(): () => void {
  return () => undefined;
}

/** The approvals a host without a gate reports. */
const NO_APPROVALS: readonly ApprovalEntity[] = Object.freeze([]);

/** The empty reading a conversation has before its first frame. */
const EMPTY_READING: LiveFeedReading = Object.freeze({
  blocks: Object.freeze([]) as readonly Block[],
  streaming: false,
  late: 0,
});

/** A page verb every case can ignore. */
function noop(): void {
  return undefined;
}

/*
 * Blocks.
 *
 * Each builder states every field rather than spreading a base, for the reason
 * the message-layer fixtures give: the frame gate reads `type` literals in
 * object literals that forward part of themselves as unresolvable, and a block's
 * kind is the one thing a fixture must state plainly.
 */

/** One prose block, as a `content.update` upsert carries it. */
export function textBlock(input: {
  readonly id: string;
  readonly messageId: string;
  readonly text: string;
  readonly role?: BlockRole;
  readonly status?: BlockStatus;
  readonly runId?: string | null;
}): TextBlock {
  return {
    id: input.id,
    messageId: input.messageId,
    runId: input.runId ?? "run-1",
    role: input.role ?? "assistant",
    type: "text",
    text: input.text,
    flavor: "markdown",
    status: input.status ?? "complete",
  };
}

/** The reader's own message. */
export function userText(id: string, messageId: string, text: string): TextBlock {
  return textBlock({ id, messageId, text, role: "user", status: "complete", runId: null });
}

/** One assistant prose block, growing while `status` is `streaming`. */
export function answerText(
  id: string,
  messageId: string,
  text: string,
  status: BlockStatus = "streaming",
): TextBlock {
  return textBlock({ id, messageId, text, role: "assistant", status });
}

/** One tool call, at whichever lifecycle state the engine is reporting. */
export function toolCallBlock(input: {
  readonly id: string;
  readonly messageId: string;
  readonly toolCallId: string;
  readonly name: string | null;
  readonly status: ToolStatus;
  readonly argumentsText?: string;
  readonly result?: unknown;
  readonly orphan?: boolean;
}): ToolCallBlock {
  return {
    id: input.id,
    messageId: input.messageId,
    runId: "run-1",
    role: "tool",
    type: "tool_call",
    toolCallId: input.toolCallId,
    name: input.name,
    argumentsText: input.argumentsText ?? "{}",
    result: input.result ?? null,
    status: input.status,
    orphan: input.orphan ?? false,
  };
}

/** The summary a compaction left in place of the history it folded. */
export function summaryBlock(input: {
  readonly id: string;
  readonly messageId: string;
  readonly summary: string;
}): SummaryBlock {
  return {
    id: input.id,
    messageId: input.messageId,
    runId: null,
    role: "system",
    type: "summary",
    summary: input.summary,
    raw: { type: "compaction_summary" },
  };
}

/** One error block: a message that reported an error rather than content. */
export function errorBlock(input: {
  readonly id: string;
  readonly messageId: string;
  readonly message: string;
  readonly errorType?: string | null;
  readonly detail?: string | null;
}): ErrorBlock {
  return {
    id: input.id,
    messageId: input.messageId,
    runId: "run-1",
    role: "assistant",
    type: "error",
    message: input.message,
    errorType: input.errorType ?? null,
    detail: input.detail ?? null,
  };
}

/*
 * Frames.
 */

/** One line of frames for one conversation, as a producer would emit them. */
export interface FrameLine {
  /** The conversation every frame of this line names. */
  readonly conversationId: string;
  /** The frames emitted so far, in emission order. */
  readonly frames: readonly Frame[];
  /** One update body, wrapped in the frame that carries it. */
  update(input: {
    readonly messageId: string;
    readonly upserts?: readonly Block[];
    readonly removes?: readonly string[];
    readonly complete?: boolean;
    readonly correction?: true;
  }): Frame;
}

/**
 * Build a producer for one conversation.
 *
 * `seq` is assigned the way the core's single sequencer does: one counter for
 * every frame the line emits, monotonic from one. A body with no upserts and no
 * removals is still a frame -- that is how a close travels.
 *
 * @param conversationId the conversation the frames belong to
 * @returns the producer
 */
export function createFrameLine(conversationId: string): FrameLine {
  const frames: Frame[] = [];
  let seq = 0;

  return {
    conversationId,
    get frames(): readonly Frame[] {
      return frames;
    },
    update(input) {
      seq += 1;

      const body: ContentUpdateBody = {
        conversationId,
        messageId: input.messageId,
        upserts: input.upserts ?? [],
        removes: input.removes ?? [],
        complete: input.complete === true,
        ...(input.correction === true ? { correction: true } : {}),
      };

      const frame: Frame = {
        v: FRAME_VERSION,
        ch: CONTENT_UPDATE_CHANNEL,
        seq,
        t: CONTENT_UPDATE_TYPE,
        body,
      };

      frames.push(frame);

      return frame;
    },
  };
}

/*
 * The store.
 */

/** What one delivery did to the bucket it named. */
export type DeliveryOutcome = "applied" | "refused" | "unchanged" | "ignored";

/** One frame and what happened to it. */
export interface FrameDelivery {
  readonly frame: Frame;
  readonly outcome: DeliveryOutcome;
}

/**
 * The renderer-side store a shell would wire between the bridge and the page.
 *
 * Mirrors `apps/desktop/src/renderer/live-feed-store.ts`: one model and one
 * cached snapshot per conversation, a subscription over all buckets, and a frame
 * filed by the conversation id it carries rather than by whichever one is on
 * screen. The reducer and the snapshot readers are the shipped ones; only this
 * 40-line shell adapter is written out here, because this package may not import
 * an app shell.
 */
export interface RoundtripStore {
  /** One conversation's snapshot; the same object until that conversation moves. */
  getSnapshot(conversationId?: string | null): LiveFeedReading;
  /** Observe any bucket; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Take one frame from the transport and bucket it. */
  deliver(frame: Frame): FrameDelivery;
  /**
   * Apply a body the shell built itself.
   *
   * `reopen` is the shell's permission for an update aimed at a message that
   * already reported its close. The two shells spell it two ways -- the VS Code
   * webview passes `{ reopen: true }` here, the desktop main process puts
   * `correction: true` on the body -- and both end in the same reducer branch.
   */
  apply(body: ContentUpdateBody, options?: { readonly reopen?: boolean }): DeliveryOutcome;
  /** Forget one bucket, or all of them on a reconnect. */
  reset(conversationId?: string | null): void;
  /** Every frame delivered so far, for a case that has to count refusals. */
  readonly deliveries: readonly FrameDelivery[];
}

/** Build the store. */
export function createRoundtripStore(): RoundtripStore {
  const listeners = new Set<() => void>();
  const states = new Map<string, LiveState>();
  const snapshots = new Map<string, LiveFeedReading>();
  const deliveries: FrameDelivery[] = [];

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const publish = (conversationId: string, next: LiveState): void => {
    states.set(conversationId, next);

    snapshots.set(
      conversationId,
      Object.freeze({
        blocks: blocksOf(next),
        streaming: isStreaming(next),
        late: next.late,
      }),
    );
  };

  const snapshotOf = (conversationId: string | null): LiveFeedReading =>
    conversationId === null ? EMPTY_READING : (snapshots.get(conversationId) ?? EMPTY_READING);

  const apply = (
    body: ContentUpdateBody,
    options?: { readonly reopen?: boolean },
  ): DeliveryOutcome => {
    const conversationId = body.conversationId;
    const state = states.get(conversationId) ?? INITIAL_LIVE_STATE;
    const next = applyUpdate(state, body, options);

    // A frame that changed nothing -- an identical replacement -- must not make
    // every reader of the conversation re-render, which is the rule the shipped
    // store keeps when it returns early.
    if (next === state) return "unchanged";

    publish(conversationId, next);
    notify();

    return next.late !== state.late ? "refused" : "applied";
  };

  return {
    getSnapshot(conversationId) {
      return snapshotOf(conversationId ?? null);
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    deliver(frame: Frame): FrameDelivery {
      let outcome: DeliveryOutcome;

      if (frame.v !== FRAME_VERSION) {
        outcome = "ignored";
      } else if (frame.ch !== CONTENT_UPDATE_CHANNEL || frame.t !== CONTENT_UPDATE_TYPE) {
        // An unknown type is carried, not refused -- the table is append-only --
        // but this line only knows how to route one of them.
        outcome = "ignored";
      } else {
        outcome = apply(frame.body as ContentUpdateBody);
      }

      const delivery: FrameDelivery = { frame, outcome };

      deliveries.push(delivery);

      return delivery;
    },

    apply,

    reset(conversationId?: string | null): void {
      if (conversationId === undefined) {
        states.clear();
        snapshots.clear();
        deliveries.length = 0;
        notify();

        return;
      }

      if (conversationId === null) return;

      states.delete(conversationId);
      snapshots.delete(conversationId);
      notify();
    },

    get deliveries(): readonly FrameDelivery[] {
      return deliveries;
    },
  };
}

/**
 * Deliver frames inside `act`.
 *
 * The store notifies synchronously, so a delivery outside `act` would leave the
 * page one render behind whatever the test asserts next.
 */
export function give(store: RoundtripStore, ...frames: readonly Frame[]): readonly FrameDelivery[] {
  let recorded: FrameDelivery[] = [];

  act(() => {
    recorded = frames.map((frame) => store.deliver(frame));
  });

  return recorded;
}

/*
 * Approval.
 */

/** One approval request, as the engine reports it. */
export function approvalRequest(input: {
  readonly requestId: string;
  readonly toolCallId?: string | null;
  readonly toolName?: string;
  readonly blockedPath?: string | null;
  readonly state?: ApprovalEntity["state"];
  readonly suggestions?: ApprovalEntity["suggestions"];
}): ApprovalEntity {
  return {
    requestId: input.requestId,
    agentId: "agent-1",
    conversationId: "conv-a",
    toolName: input.toolName ?? "Bash",
    input: { command: "rm -rf build" },
    toolCallId: input.toolCallId ?? "call-1",
    suggestions: input.suggestions ?? [{ id: "allow-once", text: "Allow once" }],
    blockedPath: input.blockedPath ?? null,
    state: input.state ?? "pending",
    requestedAt: 1_700_000_000_000,
  };
}

/** What answering one request did. */
export interface ApprovalAnswerResult {
  /** The correction the shell built, or `null` when nothing was waiting. */
  readonly body: ContentUpdateBody | null;
  /** What the store did with it, or `null` when there was nothing to apply. */
  readonly outcome: DeliveryOutcome | null;
}

/**
 * The shell's half of the approval path: request in, answer out, card moved.
 *
 * The engine's request arrives as a finished message (that is why the correction
 * needs the reopen permission), the reader's answer names a request rather than
 * a tool call, and the card the page is drawing has to stop saying it is waiting.
 * `answeredApprovalUpdate` decides which block that is; this gate is the wiring
 * around it: the entity list the page is handed, the id lookup, and the store
 * write.
 */
export interface ApprovalGate {
  getSnapshot(): readonly ApprovalEntity[];
  subscribe(listener: () => void): () => void;
  /** The engine states a request. */
  request(entity: ApprovalEntity): void;
  /** The page answers; the shell corrects the card and acknowledges the request. */
  answer(answer: ApprovalAnswer): ApprovalAnswerResult;
  /** The answers the page sent, in order, so a case can assert what left it. */
  readonly answers: readonly ApprovalAnswer[];
}

/** Build one gate over one conversation's store. */
export function createApprovalGate(options: {
  readonly store: RoundtripStore;
  readonly conversationId: string;
}): ApprovalGate {
  const { store, conversationId } = options;
  const listeners = new Set<() => void>();
  const answers: ApprovalAnswer[] = [];
  let entities: readonly ApprovalEntity[] = NO_APPROVALS;

  const publish = (next: readonly ApprovalEntity[]): void => {
    entities = Object.freeze(next);

    for (const listener of [...listeners]) listener();
  };

  return {
    getSnapshot(): readonly ApprovalEntity[] {
      return entities;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    request(entity: ApprovalEntity): void {
      publish([...entities.filter((other) => other.requestId !== entity.requestId), entity]);
    },

    answer(answer: ApprovalAnswer): ApprovalAnswerResult {
      answers.push(answer);

      const waiting = entities.find(
        (entity) => entity.requestId === answer.requestId && entity.state === "pending",
      );

      if (waiting === undefined) return { body: null, outcome: null };

      // A refusal is the last word about that call; anything else permits it and
      // leaves the terminal status to the engine's own return.
      const body = answeredApprovalUpdate(
        store.getSnapshot(conversationId).blocks,
        { toolCallId: waiting.toolCallId ?? "", approved: answer.kind !== "deny" },
        conversationId,
      );

      // The engine acknowledges idempotently per request id, so the entity moves
      // whatever the page drew -- a bar for a request the engine already decided
      // would offer an answer nobody is listening for.
      publish(
        entities.map((entity) =>
          entity.requestId === answer.requestId
            ? { ...entity, state: answer.kind === "deny" ? "expired" : "decided" }
            : entity,
        ),
      );

      if (body === null) return { body: null, outcome: null };

      return { body, outcome: store.apply(body, { reopen: true }) };
    },

    get answers(): readonly ApprovalAnswer[] {
      return answers;
    },
  };
}

/*
 * Compaction.
 */

/** One row of a preview table, as the engine answers it. */
export function compactionRow(input: {
  readonly index: number;
  readonly title?: string | null;
  readonly messageCount?: number;
  readonly tokens?: number;
  readonly startsAt?: string;
  readonly createdBy?: "agent" | "user" | "summarizer" | null;
  readonly sparse?: boolean;
}): CompactionPreviewView["blocks"][number] {
  return {
    index: input.index,
    title: input.title ?? `Topic ${String(input.index)}`,
    createdBy: input.createdBy ?? "agent",
    messageCount: input.messageCount ?? 4,
    tokens: input.tokens ?? 1_200,
    startsAt: input.startsAt ?? "2026-01-01T00:00:00.000Z",
    sparse: input.sparse ?? false,
  };
}

/** A preview phase, as a prepare answer produces it. */
export function compactionPreview(overrides: Partial<CompactionPreviewView> = {}): CompactionPhase {
  return {
    kind: "preview",
    preview: {
      prepareId: "prep-1",
      model: "model-1",
      overview: "Folded earlier turns, kept the recent exchange.",
      blocks: [compactionRow({ index: 1 }), compactionRow({ index: 2 })],
      suggestionIndex: 1,
      degraded: null,
      ...overrides,
    },
  };
}

/** A receipt phase, as a commit answer produces it. */
export function compactionReceipt(overrides: Partial<CompactionReceiptView> = {}): CompactionPhase {
  return {
    kind: "receipt",
    receipt: {
      executed: true,
      foldedTopics: ["Topic 1"],
      messagesBefore: 9,
      messagesAfter: 3,
      requestedTitle: "Topic 1",
      ...overrides,
    },
  };
}

/** The one call the re-prepare path is about: a handle the engine no longer holds. */
export function compactionExpired(): CompactionPhase {
  return {
    kind: "failed",
    failure: {
      kind: "prepare-expired",
      commandCode: null,
      engineText: "prepare handle is gone",
    },
  };
}

/** One transport call, recorded so a case can assert what left the page. */
export interface CompactionCall {
  readonly step: "prepare" | "commit" | "cancel";
  readonly target: Record<string, unknown>;
}

/** A scripted compaction transport. */
export type ScriptedCompaction = CompactionTransport & {
  readonly calls: readonly CompactionCall[];
};

/** Build a transport whose three steps answer the phases a case gives it. */
export function createCompactionTransport(script: {
  readonly prepare?: (target: { conversationId: string; agentId?: string }) => CompactionPhase;
  readonly commit?: (target: {
    conversationId: string;
    prepareId: string;
    blockIndex?: number;
  }) => CompactionPhase;
  readonly cancel?: (target: { conversationId: string; prepareId: string }) => CompactionPhase;
}): ScriptedCompaction {
  const calls: CompactionCall[] = [];

  return {
    prepare: (target) => {
      calls.push({ step: "prepare", target: { ...target } });

      return Promise.resolve(script.prepare?.(target) ?? compactionPreview());
    },
    commit: (target) => {
      calls.push({ step: "commit", target: { ...target } });

      return Promise.resolve(script.commit?.(target) ?? compactionReceipt());
    },
    cancel: (target) => {
      calls.push({ step: "cancel", target: { ...target } });

      return Promise.resolve(script.cancel?.(target) ?? { kind: "idle" });
    },
    get calls(): readonly CompactionCall[] {
      return calls;
    },
  };
}

/*
 * The feed and the shell transport.
 */

/** A feed value plus the counters a case asserts on. */
export interface FeedScript {
  readonly value: ConversationFeedValue;
  readonly stats: { reloads: number; older: number };
}

/** Build the history the page reads, counting the reads it asks for. */
export function createFeed(
  blocks: readonly Block[] = [],
  options: {
    readonly status?: ConversationFeedStatus;
    readonly error?: string | null;
    readonly hasMore?: boolean;
  } = {},
): FeedScript {
  const stats = { reloads: 0, older: 0 };

  const value: ConversationFeedValue = {
    status: options.status ?? (blocks.length === 0 ? "empty" : "ready"),
    blocks,
    hasMore: options.hasMore ?? false,
    loadOlder: () => {
      stats.older += 1;

      return Promise.resolve();
    },
    reload: () => {
      stats.reloads += 1;

      return Promise.resolve();
    },
    error: options.error ?? null,
  };

  return { value, stats };
}

/** The shell's verbs plus what the page asked them to do. */
export interface ShellTransport extends ConversationTransport {
  readonly sent: readonly string[];
  readonly stops: number;
  readonly draftsWritten: readonly (readonly [string, string])[];
}

/** Build the shell side of the page's transport. */
export function createShellTransport(options: {
  readonly conversationId: string | null;
  readonly send?: (text: string) => Promise<SendOutcome>;
  readonly stop?: () => void;
  readonly draft?: string | null;
  readonly compact?: CompactionTransport;
  readonly reload?: ConversationTransport["reload"];
}): ShellTransport {
  const sent: string[] = [];
  const draftsWritten: [string, string][] = [];
  let stops = 0;

  const transport: ConversationTransport = {
    conversationId: options.conversationId,
    send: (text: string) => {
      sent.push(text);

      return options.send?.(text) ?? Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: () => {
      stops += 1;

      options.stop?.();
    },
    readDraft: () => Promise.resolve(options.draft ?? null),
    writeDraft: (conversationId: string, text: string) => {
      draftsWritten.push([conversationId, text]);

      return Promise.resolve();
    },
    ...(options.compact === undefined ? {} : { compact: options.compact }),
    ...(options.reload === undefined ? {} : { reload: options.reload }),
  };

  return {
    ...transport,
    get sent(): readonly string[] {
      return sent;
    },
    get stops(): number {
      return stops;
    },
    get draftsWritten(): readonly (readonly [string, string])[] {
      return draftsWritten;
    },
  };
}

/*
 * The mount.
 */

/** One page instance, as the host would mount it. */
export interface PaneSpec {
  readonly instanceId: string;
  /** The conversation this pane names; absent means it follows the window. */
  readonly conversationId?: string | null;
  readonly active?: boolean;
  readonly split?: boolean;
  /** The host's own request to open the compaction panel, carried in params. */
  readonly compactionRequest?: boolean;
  /** Page props a case needs on top of the defaults (queue count, chip, ...). */
  readonly page?: Partial<ConversationPageProps>;
}

/** Everything the mount needs. */
export interface WorkspaceOptions {
  readonly store: RoundtripStore;
  readonly feed: FeedScript;
  readonly transport: ShellTransport;
  readonly panes: readonly PaneSpec[];
  /** The approval channel, when the case has one. */
  readonly approvalGate?: ApprovalGate;
  /** The catalogue to draw in; Chinese by default, because the copy is asserted. */
  readonly locale?: string;
}

/** What the mount hands back. */
export interface WorkspaceHandle {
  readonly result: RenderResult;
  readonly store: RoundtripStore;
  readonly feed: FeedScript;
  /** One pane's element, so a two-pane case can scope its queries. */
  readonly pane: (instanceId: string) => HTMLElement;
}

/** The page, as the host mounts it. */
const PageComponent = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => ReactElement;

/** The provider tree, with the store read the way the shell's boundary reads it. */
function Workspace(props: {
  readonly options: WorkspaceOptions;
  readonly share: DraftShare;
}): ReactElement {
  const { store, transport, approvalGate } = props.options;
  const windowConversationId = transport.conversationId;

  // The shell's boundary: one subscription for the conversation the window shows,
  // which is what re-renders the tree when a frame lands.
  const windowReading = useSyncExternalStore(store.subscribe, () =>
    store.getSnapshot(windowConversationId),
  );

  const approvals = useSyncExternalStore(
    approvalGate === undefined ? subscribeToNothing : approvalGate.subscribe,
    () => (approvalGate === undefined ? NO_APPROVALS : approvalGate.getSnapshot()),
  );

  const value = useMemo<LiveFeedValue>(
    () => ({
      blocks: windowReading.blocks,
      streaming: windowReading.streaming,
      late: windowReading.late,
      // The per-conversation read is what makes two panes two conversations. A
      // page that names its own conversation subscribes through this pair and
      // never sees another bucket's blocks.
      read: (conversationId: string | null) => store.getSnapshot(conversationId),
      subscribe: store.subscribe,
      apply: (body: ContentUpdateBody): void => {
        store.apply(body);
      },
      reset: (): void => {
        store.reset(windowConversationId);
      },
    }),
    [store, windowConversationId, windowReading],
  );

  const panes = props.options.panes.map((pane) => {
    const params: Partial<ConversationPageParams> = {
      ...(pane.conversationId === undefined || pane.conversationId === null
        ? {}
        : { conversationId: pane.conversationId }),
      ...(pane.split === true ? { split: true } : {}),
      ...(pane.compactionRequest === true ? { compaction: "preview" as const } : {}),
    };

    const pageProps: ConversationPageProps = {
      instanceId: pane.instanceId,
      params,
      active: pane.active !== false,
      visible: true,
      setTitle: noop,
      setBadge: noop,
      openPage: () => "",
      close: noop,
      ...(approvalGate === undefined
        ? {}
        : {
            pendingApprovals: approvals,
            onAnswerApproval: (answer: ApprovalAnswer): void => {
              approvalGate.answer(answer);
            },
          }),
      ...pane.page,
    };

    return createElement(
      "div",
      { key: pane.instanceId, "data-testid": `roundtrip-pane-${pane.instanceId}` },
      createElement(PageComponent, pageProps),
    );
  });

  // `children` travels in the props object rather than as variadic arguments:
  // every provider here declares it as a required prop, and the variadic overload
  // drops it from the props type it checks.
  return createElement(LocaleProvider, {
    locale: props.options.locale ?? "zh-CN",
    children: createElement(ConversationFeedProvider, {
      value: props.options.feed.value,
      children: createElement(LiveFeedProvider, {
        value,
        children: createElement(ConversationTransportProvider, {
          value: transport,
          children: createElement(DraftShareProvider, { share: props.share, children: panes }),
        }),
      }),
    }),
  });
}

/**
 * Mount one window's worth of conversation pages.
 *
 * The draft share is created here, once per mount, because that is what the
 * shell does: one share per renderer process, so two panes of one conversation
 * agree about the unsent sentence.
 */
export function mountWorkspace(options: WorkspaceOptions): WorkspaceHandle {
  const share = createDraftShare();
  const result = render(createElement(Workspace, { options, share }));

  return {
    result,
    store: options.store,
    feed: options.feed,
    pane(instanceId: string): HTMLElement {
      const element = result.container.querySelector<HTMLElement>(
        `[data-testid="roundtrip-pane-${instanceId}"]`,
      );

      if (element === null) throw new Error(`no pane "${instanceId}" is mounted`);

      return element;
    },
  };
}
