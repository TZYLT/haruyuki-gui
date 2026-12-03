/**
 * The workspace conversation list's data seam: what the rail shows, and why.
 *
 * Three sources, three rules
 *   The visible rows are the ids and titles of one successful listing page, in
 *   the order the page returned them. The pushed navigation view supplies only
 *   what a listing row cannot carry -- its unread/approval badge and whether it
 *   is still writing -- and is matched by conversation id, so a pushed id the
 *   page never listed adds no row and a pushed order cannot reorder one. The
 *   legacy entry is a third conversation read on its own: an agent's direct
 *   `default`, which the listing does not carry and which is not part of the
 *   list at all -- it is not paged, it does not decide the empty state, and it
 *   has no badge of its own.
 *
 * Why a generation
 *   `agentId` is the reader's scope, and a listing answered for one scope is
 *   meaningless in another. Every change of scope -- including A to B back to A
 *   -- opens a new generation with its own instance id, its own page cursor and
 *   its own request token. A page, a pushed view or a legacy receipt that names
 *   an older generation is dropped instead of applied, so a slow answer can
 *   never paint rows of an agent the reader is no longer looking at.
 *
 * Why request tokens
 *   Within one generation a reader can refresh, retry and page: three requests
 *   whose answers can overtake each other. Only the request the generation is
 *   currently waiting for may be applied, and it is applied once -- a duplicate
 *   delivery of the same answer finds no waiting token and is ignored. The
 *   legacy read keeps a token of its own, so list traffic and legacy traffic can
 *   never invalidate one another.
 *
 * Why the pushed revision is compared
 *   The view is a snapshot answer, and revisions only move forward. A frame at a
 *   revision already applied is a replay and is dropped; the highest applied
 *   revision is remembered for the life of the generation. Badge readings are
 *   kept per conversation and merged into the rows, so a listing page that
 *   arrives after a newer view cannot roll a badge back to a count the page
 *   never carried, and a view that arrives while the first page is in flight is
 *   still there when the page lands.
 *
 * What this seam does not do
 *   It does not synthesise a row, does not create a conversation and does not
 *   rewrite a title: the page's ids and titles are the authority. The only action
 *   it takes on the reader's behalf is `open`, which hands a conversation target
 *   to the caller's `onOpen`.
 *
 * Where the reading lives
 *   Narrowing a value that crossed the bridge is `workspace-conversation-list-
 *   reading.ts`'s job; this module owns only whether an answer may be applied.
 *   Splitting the two keeps each one readable and lets the narrowers be exercised
 *   on their own.
 */

import type { ConversationListRow } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES, CONVERSATION_HISTORY_CHANNEL } from "../shared/bridge.js";

import {
  isRecord,
  messageOf,
  readBadge,
  readLegacyAnswer,
  readPageAnswer,
  readRow,
  UNREADABLE_LEGACY,
  UNREADABLE_LIST,
  type BadgeReading,
} from "./workspace-conversation-list-reading.js";

/** The selector the pushed navigation view is answered on, as the protocol spells it. */
const NAV_SELECTOR = "view.nav";

/** The conversation id of an agent's direct conversation, which the listing omits. */
const LEGACY_CONVERSATION_ID = "default";

/** The instance-id suffix a generation adds to the caller's prefix. */
const INSTANCE_SEPARATOR = "-g";

/** Said when there is no bridge to read through, matching the shell's own sentence. */
const NO_ENGINE = "The engine is unavailable.";

/** The two frozen readings that carry no data. */
const IDLE: ConversationListReading = Object.freeze({ status: "idle" });
const LOADING: ConversationListReading = Object.freeze({ status: "loading" });
const EMPTY: ConversationListReading = Object.freeze({ status: "empty" });

/** The legacy entry's two empty readings. */
const LEGACY_ABSENT: LegacyConversationReading = Object.freeze({ status: "absent" });
const LEGACY_READING: LegacyConversationReading = Object.freeze({ status: "reading" });
const LEGACY_AVAILABLE: LegacyConversationReading = Object.freeze({ status: "available" });

/** What the renderer asks the listing channel for, as the main process parses it. */
export interface ConversationListRequest {
  /** The engine's id for the agent whose conversations are listed. */
  readonly agentId: string;
  /** The cursor the previous page returned; `null` asks for the newest page. */
  readonly after: string | null;
}

/** What the renderer asks the history channel for, narrowed to the probe made here. */
export interface LegacyConversationRequest {
  /** The agent that owns the direct conversation. */
  readonly agentId: string;
  /** The direct conversation's id; always the engine's own `default`. */
  readonly conversationId: string;
  /** One message is enough to tell an existing conversation from an empty one. */
  readonly limit: number;
}

/** The one member of the preload surface this module uses. */
export interface ConversationListBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * Everything one generation needs from outside: two reads and two frames.
 *
 * The reads answer untrusted values rather than typed pages, because a bridge
 * that answers a different shape is a version skew to narrow, not a reason to
 * throw inside a promise callback.
 */
export interface ConversationListTransport {
  /** Read one page of the listing for one agent. */
  readPage(request: ConversationListRequest): Promise<unknown>;
  /** Read the direct conversation the listing omits; absent when nothing can. */
  readLegacy?: (request: LegacyConversationRequest) => Promise<unknown>;
  /** Submit one `session.subscribe` frame. */
  subscribe(frame: string): void;
  /** Submit one `session.unsubscribe` frame. */
  unsubscribe(frame: string): void;
}

/** Where opening a row goes: the pair the engine addresses a conversation by. */
export interface ConversationOpenTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One row the rail draws: a listed conversation, its badge, and whether it is open. */
export interface ConversationListItem extends ConversationOpenTarget {
  /** The listing page's title; `null` when the engine has no summary yet. */
  readonly title: string | null;
  /** Unread turns plus pending approvals; zero draws no badge. */
  readonly badge: number;
  /** Whether the badge exceeded its cap, so the page draws the capped form. */
  readonly badgeCapped: boolean;
  /** Whether the conversation is still writing. */
  readonly streaming: boolean;
  /** Whether this is the conversation the reader has open. */
  readonly open: boolean;
}

/** What the rail draws: the five states the caller's page contract declares. */
export type ConversationListReading =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly rows: readonly ConversationListItem[];
      /** Whether the last page said another one exists. */
      readonly hasMore: boolean;
      /** Whether the next page is being read right now. */
      readonly loadingMore: boolean;
    }
  | { readonly status: "empty" }
  | { readonly status: "failed"; readonly reason: string };

/**
 * The legacy entry's reading.
 *
 * `absent` is the ordinary answer -- nothing to show -- and is also what a caller
 * that wired no legacy read reports. `failed` keeps the refusal's own sentence
 * and is what the retry entry is drawn from.
 */
export type LegacyConversationReading =
  | { readonly status: "absent" }
  | { readonly status: "reading" }
  | { readonly status: "available" }
  | { readonly status: "failed"; readonly reason: string };

/**
 * One scope's whole state: the generation's own everything.
 *
 * The object is replaced rather than mutated across generations, and every
 * callback compares itself against the current one, so a stale answer has no
 * route to the reading.
 */
interface Generation {
  /** Monotonic per store; A to B to A is three. */
  readonly ordinal: number;
  readonly agentId: string;
  /** The subscription this generation owns; no other generation may write to it. */
  readonly instanceId: string;
  /** The listed rows, in page order. Replaced on a reload, appended on a page. */
  rows: ConversationListRow[];
  /** The cursor the last page returned; belongs to this generation only. */
  cursor: string | null;
  hasMore: boolean;
  /** Whether one page has been applied: only then is the list a reading. */
  loaded: boolean;
  /** The first page's refusal, when the list has nothing to show. */
  failure: string | null;
  loadingMore: boolean;
  /** The token of the request awaited right now, and the last one issued. */
  pending: number | null;
  issued: number;
  /** The highest pushed revision applied, so a replay cannot go back. */
  viewRevision: number;
  /** Badge readings by conversation id, from the pushed view only. */
  readonly badges: Map<string, BadgeReading>;
  /** Whether this generation's `session.subscribe` frame was sent. */
  subscribed: boolean;
  /** The legacy entry, read on its own token. */
  legacy: LegacyConversationReading;
  legacyPending: number | null;
  legacyIssued: number;
}

/** What the store needs; every field is already true before it is built. */
export interface ConversationListStoreOptions {
  /** The bridge-backed transport, or `null` when no bridge loaded. */
  readonly transport: ConversationListTransport | null;
  /**
   * The stable prefix each generation's instance id is derived from.
   *
   * One subscription per generation: the core replaces an instance's entry when
   * it is re-subscribed, and this id is how a pushed frame is attributed to the
   * generation that asked for it.
   */
  readonly instanceId: string;
  /** The conversation the window has open, read at draw time; `null` for none. */
  readonly openConversationId?: () => string | null;
  /** Where an opened conversation goes. */
  readonly onOpen?: (target: ConversationOpenTarget) => void;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the host drives and the component draws. */
export interface WorkspaceConversationListStore {
  /** The list's reading, recomputed when the data or the open marker moved. */
  get(): ConversationListReading;
  /** The legacy entry's reading. */
  getLegacy(): LegacyConversationReading;
  /** Subscribe to any change of either reading. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /**
   * Follow one agent's listing; a different agent replaces the generation, its
   * subscription and its page. `null` releases everything.
   */
  watch(agentId: string | null): void;
  /** Ask for the next page of the current generation, when one exists. */
  loadMore(): void;
  /** Re-read the first page of the current generation; rows are replaced. */
  refresh(): void;
  /** Ask again for the first page after a refusal; the generation is kept. */
  retry(): void;
  /** Ask again for the legacy entry of the current generation. */
  retryLegacy(): void;
  /** Hand one conversation target to the caller's `onOpen`. */
  open(target: ConversationOpenTarget): void;
  /** Open the legacy conversation of the current generation. */
  openLegacy(): void;
  /** Re-read the open marker, for a host whose selection moved elsewhere. */
  syncOpenMarker(): void;
  /** Release the subscription and make every later receipt a no-op. */
  dispose(): void;
}

/**
 * Build the transport one desktop window uses.
 *
 * The three channel names are read from the shared catalogue, never restated:
 * a name this module spelled itself would be a second place for the contract to
 * drift. A missing bridge still answers -- with the same refusal the shell's own
 * loading function gives -- so the rail has something honest to draw.
 *
 * @param bridge the preload's bridge, or `null` when it did not load
 * @returns the transport the store reads and subscribes through
 */
export function createWorkspaceConversationListTransport(
  bridge: ConversationListBridgeSurface | null,
): ConversationListTransport {
  if (bridge === null) {
    return {
      readPage: () => Promise.resolve({ ok: false, reason: NO_ENGINE }),
      readLegacy: () =>
        Promise.resolve({ blocks: [], hasMore: false, cursor: null, error: NO_ENGINE }),
      subscribe: () => undefined,
      unsubscribe: () => undefined,
    };
  }

  const submit = (frame: string): void => {
    // A frame that could not be submitted leaves the subscription unopened and
    // the reading unchanged; the next generation re-sends it. There is nothing
    // to show the reader: a reading that never arrived and a rail still waiting
    // for one draw the same skeleton.
    void bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => undefined);
  };

  return {
    readPage: (request) => bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationList, request),
    readLegacy: (request) => bridge.invoke(CONVERSATION_HISTORY_CHANNEL, request),
    subscribe: submit,
    unsubscribe: submit,
  };
}

/** The next request id; a correlation only, never a value the core reads. */
let nextFrameRequest = 0;

/**
 * Build the frame text for one subscribe/unsubscribe pair.
 *
 * `seq` is zero, as for every renderer-originated control frame: numbering what
 * a renderer sends would collide with the numbers the core issues on the same
 * channel.
 *
 * @param type the request type
 * @param instanceId the generation's own instance id
 * @param params the view's scope; the space the view was asked for
 * @returns the JSON text the main process hands to the wiring
 */
function frameOf(
  type: "session.subscribe" | "session.unsubscribe",
  instanceId: string,
  params: Readonly<Record<string, unknown>>,
): string {
  nextFrameRequest += 1;

  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: { instanceId, selector: NAV_SELECTOR, params },
    reqId: `workspace-conversation-list-${String(nextFrameRequest)}`,
  });
}

/**
 * Build the workspace conversation list's store.
 *
 * @param options the transport, the instance prefix and the open/refusal callbacks
 * @returns the store the host drives and the rail draws
 */
export function createWorkspaceConversationListStore(
  options: ConversationListStoreOptions,
): WorkspaceConversationListStore {
  const log = options.log ?? ((): void => undefined);
  const listeners = new Set<() => void>();

  /** The scope the reading belongs to; `null` between scopes and after disposal. */
  let current: Generation | null = null;
  let generations = 0;
  let disposed = false;
  /** Bumped on every change of either reading, so the memo below can tell. */
  let version = 0;

  let cachedReading: ConversationListReading | null = null;
  let cachedVersion = -1;
  let cachedOpen: string | null = null;

  /** Publish one change: every listener re-reads, nothing else is stored. */
  function bump(): void {
    version += 1;

    for (const listener of [...listeners]) listener();
  }

  /** @returns the conversation the window has open, or `null` when it has none */
  function openMarker(): string | null {
    if (options.openConversationId === undefined) return null;

    const open = options.openConversationId();

    return open === "" ? null : open;
  }

  /** Build the list's reading for one generation. */
  function listReading(generation: Generation, open: string | null): ConversationListReading {
    if (!generation.loaded) {
      return generation.failure === null
        ? LOADING
        : { status: "failed", reason: generation.failure };
    }

    if (generation.rows.length === 0) return EMPTY;

    const rows: ConversationListItem[] = [];

    for (const row of generation.rows) {
      const badge = generation.badges.get(row.conversationId);

      rows.push({
        agentId: row.agentId,
        conversationId: row.conversationId,
        title: row.title,
        badge: badge === undefined ? 0 : badge.badge,
        badgeCapped: badge !== undefined && badge.badgeCapped,
        streaming: badge !== undefined && badge.streaming,
        open: row.conversationId === open,
      });
    }

    return {
      status: "ready",
      rows,
      hasMore: generation.hasMore,
      loadingMore: generation.loadingMore,
    };
  }

  /** Read one page, under a token only this generation can still be waiting for. */
  function issuePage(generation: Generation, after: string | null, more: boolean): void {
    const transport = options.transport;

    if (transport === null) return;

    generation.issued += 1;

    const token = generation.issued;

    generation.pending = token;
    if (more) generation.loadingMore = true;

    bump();

    let answer: Promise<unknown>;

    try {
      answer = transport.readPage({ agentId: generation.agentId, after });
    } catch (error) {
      answer = Promise.resolve({ ok: false, reason: messageOf(error) });
    }

    void answer.then(
      (reply) => {
        settlePage(generation, token, after, more, reply);
      },
      (error) => {
        settlePage(generation, token, after, more, { ok: false, reason: messageOf(error) });
      },
    );
  }

  /** Apply one listing answer, or drop it for naming anything but the present. */
  function settlePage(
    generation: Generation,
    token: number,
    after: string | null,
    more: boolean,
    reply: unknown,
  ): void {
    if (disposed || generation !== current || generation.pending !== token) {
      log("CONVERSATION_LIST_STALE_PAGE", { more });

      return;
    }

    generation.pending = null;
    generation.loadingMore = false;

    const answer = readPageAnswer(reply);

    if (answer === null || !answer.ok) {
      const reason = answer === null ? UNREADABLE_LIST : answer.reason;

      if (more && generation.loaded) {
        // A page that could not be read leaves what is on screen alone: the
        // reader keeps the rows they had, and the cursor is still there for the
        // next attempt.
        log("CONVERSATION_LIST_PAGE_FAILED", { more: true });
        bump();

        return;
      }

      generation.loaded = false;
      generation.failure = reason;
      bump();

      return;
    }

    const rows: ConversationListRow[] = [];

    for (const value of answer.rows) {
      const row = readRow(value, generation.agentId);

      if (row !== null) rows.push(row);
    }

    if (!more) generation.rows = [];

    const seen = new Set<string>();

    for (const row of generation.rows) seen.add(row.conversationId);

    const added: ConversationListRow[] = [];

    for (const row of rows) {
      if (seen.has(row.conversationId)) continue;

      seen.add(row.conversationId);
      added.push(row);
    }

    generation.rows = more ? [...generation.rows, ...added] : added;
    generation.cursor = answer.next;
    // A page that brings nothing new, or hands back the cursor it was asked
    // with, is the end of the list rather than a reason to ask again forever.
    generation.hasMore =
      answer.next !== null && (!more ? true : added.length > 0 && answer.next !== after);
    generation.loaded = true;
    generation.failure = null;

    if (!more) ensureSubscription(generation);

    bump();
  }

  /** Send this generation's subscribe frame once, when the first page landed. */
  function ensureSubscription(generation: Generation): void {
    const transport = options.transport;

    if (transport === null || generation.subscribed) return;

    generation.subscribed = true;
    transport.subscribe(
      frameOf("session.subscribe", generation.instanceId, {
        agentId: generation.agentId,
        pinned: [],
        hasMore: generation.hasMore,
      }),
    );
  }

  /** Read the legacy conversation of one generation, on that generation's token. */
  function issueLegacy(generation: Generation): void {
    const read = options.transport?.readLegacy;

    if (read === undefined) return;

    generation.legacyIssued += 1;

    const token = generation.legacyIssued;

    generation.legacyPending = token;
    generation.legacy = LEGACY_READING;
    bump();

    let answer: Promise<unknown>;

    try {
      answer = read({
        agentId: generation.agentId,
        conversationId: LEGACY_CONVERSATION_ID,
        limit: 1,
      });
    } catch (error) {
      answer = Promise.resolve({
        blocks: [],
        hasMore: false,
        cursor: null,
        error: messageOf(error),
      });
    }

    void answer.then(
      (reply) => {
        settleLegacy(generation, token, reply);
      },
      (error) => {
        settleLegacy(generation, token, {
          blocks: [],
          hasMore: false,
          cursor: null,
          error: messageOf(error),
        });
      },
    );
  }

  /** Apply one legacy answer, or drop it for naming anything but the present. */
  function settleLegacy(generation: Generation, token: number, reply: unknown): void {
    if (disposed || generation !== current || generation.legacyPending !== token) {
      log("CONVERSATION_LIST_STALE_LEGACY", {});

      return;
    }

    generation.legacyPending = null;

    const answer = readLegacyAnswer(reply);

    if (answer === null) {
      generation.legacy = { status: "failed", reason: UNREADABLE_LEGACY };
      bump();

      return;
    }

    if (answer.error !== null) {
      generation.legacy = { status: "failed", reason: answer.error };
      bump();

      return;
    }

    generation.legacy = answer.readable > 0 ? LEGACY_AVAILABLE : LEGACY_ABSENT;
    bump();
  }

  /** Drop one generation: its subscription goes, and its answers stop counting. */
  function retire(generation: Generation): void {
    generation.pending = null;
    generation.legacyPending = null;
    generation.loadingMore = false;

    if (generation.subscribed) {
      generation.subscribed = false;
      options.transport?.unsubscribe(frameOf("session.unsubscribe", generation.instanceId, {}));
    }
  }

  /** Re-read the first page of the present generation; rows are replaced. */
  function reload(): void {
    const generation = current;

    if (disposed || generation === null) return;

    generation.rows = [];
    generation.cursor = null;
    generation.hasMore = false;
    generation.loaded = false;
    generation.failure = null;
    generation.loadingMore = false;

    issuePage(generation, null, false);
  }

  return {
    get(): ConversationListReading {
      const open = openMarker();

      if (cachedReading !== null && cachedVersion === version && cachedOpen === open) {
        return cachedReading;
      }

      const next = current === null ? IDLE : listReading(current, open);

      cachedReading = next;
      cachedVersion = version;
      cachedOpen = open;

      return next;
    },

    getLegacy(): LegacyConversationReading {
      return current === null ? LEGACY_ABSENT : current.legacy;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      if (disposed) return;

      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      if (!isRecord(parsed) || parsed["t"] !== "session.view") return;

      const body = parsed["body"];

      if (!isRecord(body)) return;

      const generation = current;

      if (generation === null) return;

      if (body["selector"] !== NAV_SELECTOR) return;

      // The instance id names the generation that asked, so a frame sent to a
      // retired subscription -- including the same agent's earlier generation --
      // is dropped before its value can be read.
      if (body["instanceId"] !== generation.instanceId) {
        log("CONVERSATION_LIST_FOREIGN_VIEW", {});

        return;
      }

      const params = body["params"];

      if (
        isRecord(params) &&
        typeof params["agentId"] === "string" &&
        params["agentId"] !== generation.agentId
      ) {
        log("CONVERSATION_LIST_FOREIGN_VIEW", { agent: true });

        return;
      }

      const revision = body["revision"];

      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return;

      if (revision <= generation.viewRevision) {
        log("CONVERSATION_LIST_STALE_VIEW", {});

        return;
      }

      generation.viewRevision = revision;

      // A failed selector run is a newer answer with no rows to apply.
      if (typeof body["code"] === "string") return;

      const value = body["value"];

      if (!isRecord(value)) return;

      const rows = value["rows"];

      if (!Array.isArray(rows)) return;

      let applied = false;

      for (const entry of rows) {
        const badge = readBadge(entry);

        if (badge === null) continue;

        // A row that states another agent is not this generation's row, even
        // when the conversation id matches: every agent calls its primary
        // conversation `default`. A legacy row names no owner and is kept.
        if (badge.agentId !== null && badge.agentId !== generation.agentId) {
          log("CONVERSATION_LIST_FOREIGN_VIEW", { row: true });

          continue;
        }

        generation.badges.set(badge.conversationId, badge.reading);
        applied = true;
      }

      if (applied) bump();
    },

    watch(agentId: string | null): void {
      if (disposed) return;

      if (agentId === (current === null ? null : current.agentId)) return;

      if (current !== null) retire(current);

      current = null;

      if (agentId === null) {
        bump();

        return;
      }

      generations += 1;

      const generation: Generation = {
        ordinal: generations,
        agentId,
        instanceId: `${options.instanceId}${INSTANCE_SEPARATOR}${String(generations)}`,
        rows: [],
        cursor: null,
        hasMore: false,
        loaded: false,
        failure: null,
        loadingMore: false,
        pending: null,
        issued: 0,
        viewRevision: -1,
        badges: new Map(),
        subscribed: false,
        legacy: options.transport?.readLegacy === undefined ? LEGACY_ABSENT : LEGACY_READING,
        legacyPending: null,
        legacyIssued: 0,
      };

      current = generation;

      if (options.transport === null) {
        generation.failure = NO_ENGINE;
        bump();

        return;
      }

      bump();
      issuePage(generation, null, false);
      issueLegacy(generation);
    },

    loadMore(): void {
      const generation = current;

      if (disposed || generation === null || !generation.loaded || generation.failure !== null)
        return;
      if (!generation.hasMore || generation.cursor === null) return;
      if (generation.pending !== null || generation.loadingMore) return;

      issuePage(generation, generation.cursor, true);
    },

    refresh(): void {
      reload();
    },

    retry(): void {
      reload();
    },

    retryLegacy(): void {
      const generation = current;

      if (disposed || generation === null) return;

      issueLegacy(generation);
    },

    open(target: ConversationOpenTarget): void {
      options.onOpen?.(target);
    },

    openLegacy(): void {
      const generation = current;

      if (generation === null) return;

      options.onOpen?.({ agentId: generation.agentId, conversationId: LEGACY_CONVERSATION_ID });
    },

    syncOpenMarker(): void {
      if (disposed) return;

      if (openMarker() === cachedOpen) return;

      bump();
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      if (current !== null) retire(current);

      current = null;
      version += 1;
      listeners.clear();
    },
  };
}
