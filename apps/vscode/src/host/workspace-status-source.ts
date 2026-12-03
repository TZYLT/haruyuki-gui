/**
 * The live session source behind the workspace facts: a small, fixed set of
 * scoped selector subscriptions plus the two on-demand reads a live count needs,
 * and the rules that keep an answer from an older connection out of the current
 * one.
 *
 * Why this is its own module
 *   The facts module states what the four facts mean; this module states how they
 *   are asked for. The two are separate because the frame discipline is where a
 *   scope bug looks exactly like a stale-value bug: a subscription made for the
 *   previous selection keeps pushing, and the surface paints it under the new
 *   one. Keeping that discipline in one place means the facts module never has to
 *   know an instance id, an epoch or a revision.
 *
 * What is asked for, and why exactly this much
 *
 *   Pushed views, scoped to the selected agent:
 *
 *     `entity.device`          the reported permission mode. Agent scope.
 *     `view.pendingApprovals`  the requests still waiting. Agent scope; narrowed to
 *                              the conversation when one is selected, which is also
 *                              how the store's own view includes the requests a
 *                              delegated run raised.
 *     `view.nav`               the agent's navigation rows. This is the only pushed
 *                              view that carries per-conversation `streaming` for
 *                              conversations that are not the one on screen, and
 *                              the sidebar's live rows are read from it. The
 *                              parameters are the caller's (`pinned: []`, engine
 *                              order); nothing here writes ordering back.
 *
 *   Pushed views, scoped to the selected conversation:
 *
 *     `entity.conversation`    its owner, so a conversation filed under another
 *                              agent can be refused.
 *     `view.context`           its context pressure.
 *     `view.subagentTree`      the trigger for the running subagent count: a
 *                              subagent status change re-runs this view, and
 *                              `entity.subagents` itself never pushes.
 *
 *   On-demand reads (one-shot `session.select`, answered on `session.result`):
 *
 *     `entity.turns`           the conversation's turns, counted where `open` is
 *                              true. A subscription to this selector is recorded
 *                              by the store but never pushes a frame, so a live
 *                              count has to be asked for again when the
 *                              conversation's streaming state moves.
 *     `entity.subagents`       the conversation's subagent runs, counted where
 *                              `status` is `running`. Same on-demand rule.
 *
 *   That is at most three agent-scoped subscriptions, three conversation-scoped
 *   ones and two selects. Nothing is enumerated: a home with hundreds of
 *   conversations does not produce hundreds of subscriptions, because a surface
 *   shows one agent's tree and one conversation's live facts. A home-wide running
 *   count would need every conversation's turns, which is exactly the enumeration
 *   the sidebar must not do, so the fact reports that scope as unknown instead.
 *
 * Generation and instance identity
 *
 *   Each subscription carries an instance id built from the canonical home, the
 *   connection generation, a per-subscription sequence and the slot index. The
 *   child keys each subscription by that instance id, so a re-scope must use a new
 *   one: reusing it would replace the previous handle while the previous frames
 *   were still queued. A re-scope releases the previous instance ids with an
 *   unsubscribe frame on the home that made them.
 *
 *   A pushed `session.view` is accepted only when all of these agree with the
 *   current set: the instance id is one of this set's, the selector is the one that
 *   instance asked for, and its `epoch`/`revision` pair is newer than the last one
 *   accepted for that slot. A `session.result` is accepted only when its `reqId`
 *   is the newest request this set issued for that selector and its epoch/revision
 *   pair is newer than the stored one. Epoch orders connection generations inside
 *   the store, revision orders the store's own snapshots, and the pair is what
 *   makes "the same slot answered again" and "an old frame arrived late" two
 *   different things. A frame from another selection cannot match an instance id
 *   or a request id, and a frame from before a rebase cannot be newer than the
 *   stored epoch.
 *
 * `view.nav` supplies streaming and any unread counts the store knows. The
 * composite badge includes approvals and is never used as an unread count.
 */

import type { ApprovalEntity, ContextView } from "@haruyuki/protocol";

import type { CoreFrame } from "../core/ipc.js";
import { sessionRequestFrame } from "../shared/session-request.js";

import type { StatusState } from "./status.js";
import type {
  DeviceReading,
  FactGroup,
  FactRequest,
  SessionFactReading,
  SessionFactSource,
} from "./workspace-status-facts.js";

/** The selectors this source asks for, as the frame contract spells them. */
const SELECTOR_DEVICE = "entity.device";
const SELECTOR_APPROVALS = "view.pendingApprovals";
const SELECTOR_CONVERSATION = "entity.conversation";
const SELECTOR_CONTEXT = "view.context";
const SELECTOR_NAV = "view.nav";
const SELECTOR_SUBAGENT_TREE = "view.subagentTree";
const SELECTOR_TURNS = "entity.turns";
const SELECTOR_SUBAGENTS = "entity.subagents";

/** The two selectors the child answers on demand instead of pushing. */
const SELECT_SELECTORS: readonly string[] = Object.freeze([SELECTOR_TURNS, SELECTOR_SUBAGENTS]);

/** The connection as a frame listener is handed it. */
export interface WorkspaceFrameConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: StatusState;
}

/**
 * The two members of the workspace runtime this source uses.
 *
 * Narrow on purpose: the source never starts a child, never reads the connection
 * itself and never touches the settings scope, so a test can hand it a pipe.
 */
export interface WorkspaceFrameRuntime {
  /**
   * Carry one session request to the child serving a home.
   *
   * @returns whether the child was there to receive it
   */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** @returns an unsubscribe function */
  readonly onFrame: (
    listener: (frame: CoreFrame, connection: WorkspaceFrameConnection) => void,
  ) => () => void;
}

/** One live row the sidebar draws for a conversation. */
export interface ConversationLiveRow {
  readonly agentId: string;
  readonly conversationId: string;
  /** Unread turns, when a per-conversation figure is reported. */
  readonly unread?: number;
  /** Whether a turn is streaming right now, when the store reported it. */
  readonly streaming?: boolean;
}

/** The live rows the sidebar subscribes to. */
export interface ConversationLiveSource {
  /**
   * The rows the source can state right now.
   *
   * Empty means "nothing is known": no agent is selected, or the navigation view
   * has not answered yet. A row whose optional fields are absent states nothing
   * about them; it never stands for a zero.
   */
  rows(): readonly ConversationLiveRow[];
  /** Observe new rows; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** What one assembly supplies. */
export interface WorkspaceStatusSourceOptions {
  /** The workspace runtime's frame and request members. */
  readonly runtime: WorkspaceFrameRuntime;
  /** Diagnostic sink: codes and counts, never a payload. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle the assembly keeps. */
export interface WorkspaceStatusSource extends SessionFactSource {
  /** The sidebar's live rows for the selected agent's conversations. */
  readonly live: ConversationLiveSource;
  /** Release every subscription and stop listening for frames. Idempotent. */
  dispose(): void;
}

/** One slot: what was asked, and the newest answer accepted for it. */
interface Slot {
  readonly selector: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** The instance a pushed view is addressed to; empty for an on-demand slot. */
  readonly instanceId: string;
  /** The newest request id issued for an on-demand slot; `null` for a pushed one. */
  reqId: string | null;
  seen: boolean;
  epoch: number;
  revision: number;
  value: unknown;
}

/** One scope's questions, all carrying the generation they were made under. */
interface SubscriptionSet {
  readonly key: string;
  readonly home: string;
  readonly generation: number;
  readonly agentId: string;
  readonly conversationId: string | null;
  /** The token every instance id and request id of this set is named with. */
  readonly tag: string;
  readonly slots: readonly Slot[];
  readonly byInstance: ReadonlyMap<string, Slot>;
  readonly bySelector: ReadonlyMap<string, Slot>;
  /** The in-flight on-demand requests, by request id. */
  readonly byRequest: Map<string, Slot>;
}

/** One slot spec, before an instance id is minted for it. */
interface SlotSpec {
  readonly selector: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly onDemand: boolean;
}

/** No rows, shared so an empty answer does not allocate per call. */
const NO_ROWS: readonly ConversationLiveRow[] = Object.freeze([]);

/** The next number any subscription of this module is named with. */
let subscriptionSequence = 0;

/** The next number any on-demand request of this module is named with. */
let requestSequence = 0;

/** A plain object, or `null`. */
function recordOf(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/** A non-empty string, or `null`. */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A finite non-negative number, or `null`. */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * A short stable token for one home.
 *
 * The path itself would travel back in every pushed frame's instance id, so the
 * id carries a 32-bit hash instead: two homes in one controller differ, and the
 * id stays short.
 */
function homeTag(home: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < home.length; index += 1) {
    hash ^= home.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, "0");
}

/** The slots one scope needs, before instance ids exist. */
function slotSpecs(agentId: string, conversationId: string | null): readonly SlotSpec[] {
  const specs: SlotSpec[] = [
    { selector: SELECTOR_DEVICE, params: { agentId }, onDemand: false },
    {
      selector: SELECTOR_APPROVALS,
      params: conversationId === null ? { agentId } : { agentId, conversationId },
      onDemand: false,
    },
    // The caller's own parameters: an empty pinned list keeps the engine's order,
    // and `hasMore: false` is this source's honest answer to a figure only the
    // sidebar's own paging can state.
    {
      selector: SELECTOR_NAV,
      params: { agentId, pinned: [], hasMore: false },
      onDemand: false,
    },
  ];

  if (conversationId === null) {
    return specs;
  }

  specs.push(
    { selector: SELECTOR_CONVERSATION, params: { conversationId }, onDemand: false },
    // The pair: every agent calls its primary conversation `default`, so the
    // selector answers only when the row proves the id belongs to this agent.
    { selector: SELECTOR_CONTEXT, params: { conversationId, agentId }, onDemand: false },
    // A trigger, not a figure: the subagent tree moves when a run's status moves,
    // which is when the running count has to be read again.
    { selector: SELECTOR_SUBAGENT_TREE, params: { conversationId }, onDemand: false },
    { selector: SELECTOR_TURNS, params: { conversationId }, onDemand: true },
    { selector: SELECTOR_SUBAGENTS, params: { conversationId }, onDemand: true },
  );

  return specs;
}

/** One device reading out of the store's view, or `null` when unreadable. */
function deviceOf(
  value: unknown,
): { readonly agentId: string; readonly permissionMode: string | null } | null {
  const record = recordOf(value);

  if (record === null) {
    return null;
  }

  const agentId = textOf(record["agentId"]);
  const view = recordOf(record["view"]);

  if (agentId === null || view === null) {
    return null;
  }

  const mode = view["permissionMode"];

  return {
    agentId,
    permissionMode: typeof mode === "string" && mode !== "" ? mode : null,
  };
}

/** The conversation's owner out of one entity, or `null` when unreadable. */
function ownerOf(
  value: unknown,
): { readonly conversationId: string; readonly agentId: string } | null {
  const record = recordOf(value);

  if (record === null) {
    return null;
  }

  const conversationId = textOf(record["conversationId"]);
  const agentId = textOf(record["agentId"]);

  return conversationId === null || agentId === null ? null : { conversationId, agentId };
}

/** One context view, or `null` when the conversation has no context reading. */
function contextOf(value: unknown): ContextView | null {
  const record = recordOf(value);

  if (record === null) {
    return null;
  }

  return typeof record["source"] === "string" ? (record as unknown as ContextView) : null;
}

/** The approval rows, or `null` when the frame does not carry the shape. */
function approvalsOf(value: unknown): readonly ApprovalEntity[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const rows: ApprovalEntity[] = [];

  for (const entry of value) {
    const record = recordOf(entry);

    if (
      record === null ||
      textOf(record["requestId"]) === null ||
      textOf(record["agentId"]) === null ||
      textOf(record["conversationId"]) === null ||
      textOf(record["state"]) === null
    ) {
      return null;
    }

    rows.push(record as unknown as ApprovalEntity);
  }

  return Object.freeze(rows);
}

/** The number of turns still open, or `null` when the value is not a list. */
function openTurnCount(value: unknown): number | null {
  if (!Array.isArray(value)) {
    return null;
  }

  let open = 0;

  for (const entry of value) {
    const record = recordOf(entry);

    if (record === null) {
      return null;
    }

    if (record["open"] === true) {
      open += 1;
    }
  }

  return open;
}

/** The number of runs the engine reports as running, or `null` when unreadable. */
function runningSubagentCount(value: unknown): number | null {
  if (!Array.isArray(value)) {
    return null;
  }

  let running = 0;

  for (const entry of value) {
    const record = recordOf(entry);

    if (record === null) {
      return null;
    }

    if (record["status"] === "running") {
      running += 1;
    }
  }

  return running;
}

/** The navigation rows out of one view, or `null` when unreadable. */
function navRowsOf(value: unknown): readonly Readonly<Record<string, unknown>>[] | null {
  const record = recordOf(value);

  if (record === null || !Array.isArray(record["rows"])) {
    return null;
  }

  const rows: Readonly<Record<string, unknown>>[] = [];

  for (const entry of record["rows"]) {
    const row = recordOf(entry);

    if (row === null || textOf(row["conversationId"]) === null) {
      return null;
    }

    rows.push(row);
  }

  return rows;
}

/** Whether the selected conversation is streaming, or `null` when its row is absent. */
function streamingOf(
  rows: readonly Readonly<Record<string, unknown>>[],
  conversationId: string,
): boolean | null {
  for (const row of rows) {
    if (row["conversationId"] === conversationId) {
      return row["streaming"] === true;
    }
  }

  return null;
}

/**
 * Build the sidebar's rows out of one navigation view.
 *
 * A row states its own agent, and that winner is what the row is filed under:
 * the tree filters live rows by the selected agent, so a row that named a
 * different agent from the slot that carried it would otherwise be drawn under
 * the wrong one. The slot's agent is the fallback for a row written before the
 * field existed.
 */
function liveRowsOf(agentId: string, value: unknown): readonly ConversationLiveRow[] {
  const rows = navRowsOf(value);

  if (rows === null) {
    return NO_ROWS;
  }

  const live: ConversationLiveRow[] = [];

  for (const row of rows) {
    const conversationId = textOf(row["conversationId"]);

    if (conversationId === null) {
      continue;
    }

    const rowAgentId = textOf(row["agentId"]) ?? agentId;
    const unread = row["unread"];
    live.push(
      Object.freeze({
        agentId: rowAgentId,
        conversationId,
        streaming: row["streaming"] === true,
        ...(typeof unread === "number" && Number.isSafeInteger(unread) && unread >= 0
          ? { unread }
          : {}),
      }),
    );
  }

  return Object.freeze(live);
}

/** Build the four facts' reading out of every slot that has answered. */
function readingOf(set: SubscriptionSet): SessionFactReading | null {
  if (!set.slots.some((slot) => slot.seen)) {
    return null;
  }

  const available = new Set<FactGroup>();
  const devices = new Map<string, DeviceReading>();
  const ownerOfConversation = new Map<string, string>();
  const context = new Map<string, ContextView>();
  let approvals: readonly ApprovalEntity[] = [];
  let runningTurns: number | null = null;
  let runningSubagents: number | null = null;

  const device = set.bySelector.get(SELECTOR_DEVICE);

  if (device !== undefined && device.seen) {
    const reading = deviceOf(device.value);

    if (reading !== null) {
      devices.set(reading.agentId, { permissionMode: reading.permissionMode });
      available.add("permission");
    }
  }

  const approvalsSlot = set.bySelector.get(SELECTOR_APPROVALS);

  if (approvalsSlot !== undefined && approvalsSlot.seen) {
    const rows = approvalsOf(approvalsSlot.value);

    if (rows !== null) {
      approvals = rows;
      available.add("approvals");
    }
  }

  const conversation = set.bySelector.get(SELECTOR_CONVERSATION);

  if (conversation !== undefined && conversation.seen) {
    const owner = ownerOf(conversation.value);

    if (owner !== null) {
      ownerOfConversation.set(owner.conversationId, owner.agentId);
    }
  }

  const contextSlot = set.bySelector.get(SELECTOR_CONTEXT);

  if (contextSlot !== undefined && contextSlot.seen && set.conversationId !== null) {
    const view = contextOf(contextSlot.value);

    if (view !== null) {
      context.set(set.conversationId, view);
      available.add("context");
    }
  }

  const turnsSlot = set.bySelector.get(SELECTOR_TURNS);

  if (turnsSlot !== undefined && turnsSlot.seen) {
    runningTurns = openTurnCount(turnsSlot.value);
  }

  const subagentsSlot = set.bySelector.get(SELECTOR_SUBAGENTS);

  if (subagentsSlot !== undefined && subagentsSlot.seen) {
    runningSubagents = runningSubagentCount(subagentsSlot.value);
  }

  // One answered figure is already a reading; the other stays unknown rather
  // than becoming a zero.
  if (runningTurns !== null || runningSubagents !== null) {
    available.add("concurrency");
  }

  return {
    home: set.home,
    ownerOf: ownerOfConversation,
    devices,
    context,
    approvals,
    runningTurns,
    runningSubagents,
    available,
  };
}

/**
 * Build the live session source.
 *
 * @param options the frame pipe and the diagnostic sink
 * @returns the source the facts module and the sidebar share
 */
export function createWorkspaceStatusSource(
  options: WorkspaceStatusSourceOptions,
): WorkspaceStatusSource {
  const listeners = new Set<() => void>();
  const log = options.log ?? ((): void => undefined);
  let disposed = false;
  let current: SubscriptionSet | null = null;
  let liveRows: readonly ConversationLiveRow[] = NO_ROWS;
  let stopFrames: (() => void) | null = null;
  /** The selected row's streaming state at the last navigation answer. */
  let navStreaming: boolean | null = null;

  /** Tell every subscriber that the reading may have moved. */
  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One subscriber's listener must not stop the others; the next accepted
        // frame is still a fresh chance to correct it.
      }
    }
  }

  /** Start listening for frames, once. */
  function startFrames(): void {
    if (stopFrames !== null) {
      return;
    }

    stopFrames = options.runtime.onFrame((frame, connection) => {
      if (disposed) {
        return;
      }

      ingest(frame, connection);
    });
  }

  /** Whether a pushed answer is newer than the one already held for its slot. */
  function isNewer(slot: Slot, epoch: number, revision: number): boolean {
    return !slot.seen || epoch > slot.epoch || (epoch === slot.epoch && revision > slot.revision);
  }

  /** Send one on-demand request for a selector, naming it with a fresh id. */
  function requestSelect(set: SubscriptionSet, selector: string): void {
    const slot = set.bySelector.get(selector);

    if (slot === undefined) {
      return;
    }

    if (slot.reqId !== null) {
      set.byRequest.delete(slot.reqId);
    }

    const reqId = `workspace-facts-select-${set.tag}-${++requestSequence}`;
    slot.reqId = reqId;
    set.byRequest.set(reqId, slot);

    const sent = options.runtime.sessionRequest(
      set.home,
      sessionRequestFrame("session.select", {
        instanceId: "",
        selector,
        params: slot.params,
        reqId,
      }),
    );

    if (!sent) {
      log("WORKSPACE_FACT_SELECT_REFUSED", { selector });
    }
  }

  /** Re-read the running subagent count: a subagent status change re-runs its tree. */
  function refreshSubagents(set: SubscriptionSet): void {
    requestSelect(set, SELECTOR_SUBAGENTS);
  }

  /**
   * Re-read the running turn count when the selected row's streaming state moved.
   *
   * A turn opening or closing is what changes the count, and it is also the one
   * thing the navigation row states; re-reading on every navigation frame would
   * pull a conversation's whole turn table for an unrelated badge change.
   */
  function refreshTurns(set: SubscriptionSet, value: unknown): void {
    if (set.conversationId === null) {
      return;
    }

    const rows = navRowsOf(value);

    if (rows === null) {
      return;
    }

    const next = streamingOf(rows, set.conversationId);

    // A row that appeared or left also moves the count: a conversation the store
    // just learned about may already have an open turn.
    if (next === navStreaming) {
      return;
    }

    navStreaming = next;
    requestSelect(set, SELECTOR_TURNS);
  }

  /** Take one session frame: a pushed view or an answered on-demand read. */
  function ingest(frame: CoreFrame, connection: WorkspaceFrameConnection): void {
    const set = current;

    if (set === null || frame.channel !== "control") {
      return;
    }

    // The runtime hands the connection the frame arrived under. A frame from a
    // home this set was not made for is not this set's answer.
    if (connection.phase !== "connected" || connection.home !== set.home) {
      return;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(frame.payload);
    } catch {
      return;
    }

    const message = recordOf(parsed);

    if (message === null) {
      return;
    }

    const type = message["t"];

    if (type === "session.view") {
      ingestView(set, recordOf(message["body"]));
      return;
    }

    if (type === "session.result") {
      ingestResult(set, textOf(message["reqId"]), recordOf(message["body"]));
    }
  }

  /** Take one pushed view: instance, selector, epoch and revision must agree. */
  function ingestView(set: SubscriptionSet, body: Readonly<Record<string, unknown>> | null): void {
    if (body === null) {
      return;
    }

    const instanceId = textOf(body["instanceId"]);
    const selector = textOf(body["selector"]);
    const epoch = countOf(body["epoch"]);
    const revision = countOf(body["revision"]);

    if (instanceId === null || selector === null || epoch === null || revision === null) {
      return;
    }

    const slot = set.byInstance.get(instanceId);

    if (slot === undefined || slot.selector !== selector || !isNewer(slot, epoch, revision)) {
      return;
    }

    slot.seen = true;
    slot.epoch = epoch;
    slot.revision = revision;
    slot.value = body["value"];

    if (selector === SELECTOR_NAV) {
      liveRows = liveRowsOf(set.agentId, slot.value);
      refreshTurns(set, slot.value);
    }

    if (selector === SELECTOR_SUBAGENT_TREE) {
      refreshSubagents(set);
    }

    notify();
  }

  /** Take one on-demand answer: it must answer the newest request for its slot. */
  function ingestResult(
    set: SubscriptionSet,
    reqId: string | null,
    body: Readonly<Record<string, unknown>> | null,
  ): void {
    if (reqId === null || body === null || body["ok"] !== true) {
      return;
    }

    const slot = set.byRequest.get(reqId);

    if (slot === undefined || slot.reqId !== reqId) {
      return;
    }

    const selector = textOf(body["selector"]);
    const epoch = countOf(body["epoch"]);
    const revision = countOf(body["revision"]);

    if (selector !== slot.selector || epoch === null || revision === null) {
      return;
    }

    if (!isNewer(slot, epoch, revision)) {
      return;
    }

    slot.seen = true;
    slot.epoch = epoch;
    slot.revision = revision;
    slot.value = body["value"];
    set.byRequest.delete(reqId);
    slot.reqId = null;

    notify();
  }

  /** Release one set's subscriptions on the home that made them. */
  function release(set: SubscriptionSet | null): void {
    liveRows = NO_ROWS;
    navStreaming = null;

    if (set === null) {
      return;
    }

    for (const slot of set.slots) {
      if (slot.instanceId === "") {
        continue;
      }

      const sent = options.runtime.sessionRequest(
        set.home,
        sessionRequestFrame("session.unsubscribe", {
          instanceId: slot.instanceId,
          selector: slot.selector,
          params: slot.params,
          reqId: `${slot.instanceId}-release`,
        }),
      );

      if (!sent) {
        log("WORKSPACE_FACT_UNSUBSCRIBE_REFUSED", { selector: slot.selector });
      }
    }
  }

  /** Subscribe one scope's fixed slot set and ask for the on-demand reads. */
  function subscribeTo(request: FactRequest): SubscriptionSet {
    const { scope } = request;
    const home = scope.home;
    const agentId = scope.agentId ?? "";
    const sequence = ++subscriptionSequence;
    const tag = `${homeTag(home)}-${request.generation}-${sequence}`;
    const specs = slotSpecs(agentId, scope.conversationId);
    const slots: Slot[] = specs.map((spec, index) => {
      const instanceId = spec.onDemand ? "" : `workspace-facts-${tag}-${index}`;

      return {
        selector: spec.selector,
        // The instance id is part of a pushed slot's parameters as well: one
        // selector reads it as the subscription's own key, and the others ignore
        // the extra field.
        params: Object.freeze(
          instanceId === "" ? { ...spec.params } : { ...spec.params, instanceId },
        ),
        instanceId,
        reqId: null,
        seen: false,
        epoch: -1,
        revision: -1,
        value: undefined,
      };
    });

    const byInstance = new Map<string, Slot>();
    const bySelector = new Map<string, Slot>();

    for (const slot of slots) {
      bySelector.set(slot.selector, slot);

      if (slot.instanceId !== "") {
        byInstance.set(slot.instanceId, slot);
      }
    }

    const set: SubscriptionSet = {
      key: JSON.stringify([home, request.generation, scope.agentId, scope.conversationId]),
      home,
      generation: request.generation,
      agentId,
      conversationId: scope.conversationId,
      tag,
      slots,
      byInstance,
      bySelector,
      byRequest: new Map<string, Slot>(),
    };

    startFrames();

    for (const slot of slots) {
      if (slot.instanceId === "") {
        continue;
      }

      const sent = options.runtime.sessionRequest(
        home,
        sessionRequestFrame("session.subscribe", {
          instanceId: slot.instanceId,
          selector: slot.selector,
          params: slot.params,
          reqId: `${slot.instanceId}-request`,
        }),
      );

      if (!sent) {
        log("WORKSPACE_FACT_SUBSCRIBE_REFUSED", { selector: slot.selector });
      }
    }

    for (const selector of SELECT_SELECTORS) {
      requestSelect(set, selector);
    }

    return set;
  }

  return {
    read: (request) => {
      if (disposed || request.scope.agentId === null) {
        return null;
      }

      const key = JSON.stringify([
        request.scope.home,
        request.generation,
        request.scope.agentId,
        request.scope.conversationId,
      ]);

      if (current === null || current.key !== key) {
        // A selection or generation moved: the previous subscriptions are
        // released before the new ones are named, so no frame can be filed under
        // the wrong selection.
        release(current);
        current = subscribeTo(request);
      }

      return current === null ? null : readingOf(current);
    },
    reset: () => {
      release(current);
      current = null;
      liveRows = NO_ROWS;
      navStreaming = null;

      if (stopFrames !== null) {
        stopFrames();
        stopFrames = null;
      }

      // A released reading is a change: a surface still drawing the previous
      // rows must be told they are gone rather than learning it from a later
      // frame that may never arrive.
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    live: {
      rows: () => liveRows,
      subscribe: (listener) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    dispose: () => {
      if (disposed) {
        return;
      }

      disposed = true;
      release(current);
      current = null;
      liveRows = NO_ROWS;
      stopFrames?.();
      stopFrames = null;
      listeners.clear();
    },
  };
}
