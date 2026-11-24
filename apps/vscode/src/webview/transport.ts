/**
 * The webview's transport seam: the bridge, the window listener, and the stores
 * React reads.
 *
 * The panel has these moving parts and this module is where they meet:
 *
 * - {@link createWebviewBridge} owns the message vocabulary and the version
 *   guard. It does not know how messages arrive, which keeps it testable
 *   without a window.
 * - The `window` `message` listener is the only inbound edge a webview has. It
 *   is attached once per session and every payload is handed straight to the
 *   bridge, unvalidated: the bridge is the one place that decides what a
 *   message is.
 * - The terminal router batches acknowledgements for rendered bytes. It sits
 *   here rather than in the bridge because batching is a rendering policy (one
 *   ack per 32 KiB plus a 16 ms deadline), while the bridge only knows how to
 *   write one message on the wire.
 * - The display preference travels on this same channel: the host publishes the
 *   axes it has stored, the panel answers with the pair a page's control chose.
 *   It is read here rather than added to the bridge because it is a shell
 *   preference, not part of the frame protocol: it has to be understood before
 *   the first `boot` and it stays module state of its own either way. The
 *   message still leaves through the same `acquireVsCodeApi()` handle, so this
 *   is a new message on the existing channel, not a second one.
 * - The conversation feed travels on it too: the host publishes which
 *   conversation the page shows, the page asks for a page and receives blocks
 *   parsed in the host, where `@haruyuki/core` can be imported.
 */

import { useSyncExternalStore } from "react";
import type { Block } from "@haruyuki/protocol";

import {
  FONT_SCALES,
  THEME_COMBINATIONS,
  createTerminalRouter,
  readFontScale,
  readTheme,
  useT,
  type BannerProps,
  type ConversationFeedStatus,
  type DisplayPrefs,
  type FontScale,
  type TermOutputBody,
  type TerminalNotice,
  type ThemeAttrs,
} from "@haruyuki/ui";

import {
  BRIDGE_VERSION_MISMATCH,
  createWebviewBridge,
  webviewApi,
  type BridgeSnapshot,
  type RoutedFrame,
  type WebviewBridge,
  type VsCodeApi,
} from "./bridge.js";
import { faultOf, type ShellFaultAction, type FaultInput } from "./errors/fault.js";

/**
 * Host to webview: the display preference this panel already had stored.
 *
 * Both axes are optional because the host publishes what the file holds. An axis
 * it does not name was never chosen, and the document has to keep following the
 * editor for it -- a publisher that filled the gap with a default would make the
 * panel boot in light/normal over a dark editor.
 */
export interface DisplayPrefsMessage {
  readonly kind: "display.prefs";
  /** The stored theme combination, when one was stored and is usable. */
  readonly theme?: ThemeAttrs;
  /** The stored density, when one was stored and is usable. */
  readonly fontScale?: FontScale;
}

/** Webview to host: the display preference a page's control chose. */
export interface DisplayPrefsChangeMessage {
  readonly kind: "display.prefs.set";
  /** The theme the user is looking at. */
  readonly theme: ThemeAttrs;
  /** The density the user is looking at. */
  readonly fontScale: FontScale;
}

/**
 * @param value one untrusted theme combination
 * @returns the combination, or `null` when the token layer has no such pair
 */
function narrowTheme(value: unknown): ThemeAttrs | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;

  for (const combination of THEME_COMBINATIONS) {
    if (combination.mode === record["mode"] && combination.contrast === record["contrast"]) {
      return combination;
    }
  }

  return null;
}

/**
 * @param value one untrusted density
 * @returns the density, or `null` when it is not one of the three steps
 */
function narrowFontScale(value: unknown): FontScale | null {
  for (const scale of FONT_SCALES) {
    if (scale === value) return scale;
  }

  return null;
}

/**
 * Read one host message as a display preference.
 *
 * A named axis that is not one the token layer defines refuses the whole message
 * rather than being dropped on its own: a publisher that named a value this
 * build cannot paint has a bug, and keeping the other half would show a pair
 * that was never sent.
 *
 * @param raw whatever reached the window listener, unvalidated
 * @returns the narrowed message, or `null` when it is not one
 */
export function readDisplayPrefs(raw: unknown): DisplayPrefsMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "display.prefs") return null;

  const theme = record["theme"] === undefined ? undefined : narrowTheme(record["theme"]);
  const fontScale =
    record["fontScale"] === undefined ? undefined : narrowFontScale(record["fontScale"]);

  if (theme === null || fontScale === null) return null;

  return {
    kind: "display.prefs",
    ...(theme === undefined ? {} : { theme }),
    ...(fontScale === undefined ? {} : { fontScale }),
  };
}

/**
 * The display preference a page reads, and the two ways it changes.
 *
 * The pair is an external store because the value can arrive from the host
 * between a render and its effect, and a consumer built from state would miss
 * exactly that change.
 */
export interface DisplayPrefsStore {
  /** The pair the panel is showing; stable between changes. */
  getSnapshot(): DisplayPrefs;

  /**
   * Observe changes.
   *
   * The listener is handed the new pair so a shell can paint it: the provider's
   * `onChange` covers what the user does, and this covers what the host sends.
   *
   * @param listener called synchronously after a change
   * @returns a function that removes this listener; calling it twice is safe
   */
  subscribe(listener: (prefs: DisplayPrefs) => void): () => void;

  /**
   * Adopt a pair the host published, without posting it back.
   *
   * @param published what the host says is stored
   */
  adopt(published: DisplayPrefsMessage): void;

  /**
   * Adopt a pair the user chose and ask the host to remember it.
   *
   * @param next the pair the page's control produced
   */
  choose(next: DisplayPrefs): void;
}

/**
 * Build the display store over the pair the document already shows.
 *
 * Reading the document rather than starting from the token defaults is what
 * makes the first render agree with the first paint: the shell has already
 * applied the editor's theme before React mounts, so the pair a page reads is
 * the pair on screen. The host's first publish then corrects it with anything
 * that was stored.
 *
 * @param post one change, on the channel this session already uses
 * @returns the store the panel reads
 */
function createDisplayPrefsStore(
  post: (message: DisplayPrefsChangeMessage) => void,
): DisplayPrefsStore {
  let state: DisplayPrefs = { theme: readTheme(), fontScale: readFontScale() };

  const listeners = new Set<(prefs: DisplayPrefs) => void>();

  /**
   * Replace the pair and wake every reader, or leave them asleep when the pair
   * did not move -- `useSyncExternalStore` needs the same object between reads.
   *
   * @param next the pair to show
   */
  function show(next: DisplayPrefs): void {
    if (
      next.theme.mode === state.theme.mode &&
      next.theme.contrast === state.theme.contrast &&
      next.fontScale === state.fontScale
    ) {
      return;
    }

    state = next;

    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // One reader's bug must not skip the others; there is no log here.
      }
    }
  }

  return {
    getSnapshot(): DisplayPrefs {
      return state;
    },

    subscribe(listener: (prefs: DisplayPrefs) => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    adopt(published: DisplayPrefsMessage): void {
      // An axis the host did not name stays where it is: it was never stored,
      // and the document is still following the editor for it.
      show({
        theme: published.theme ?? state.theme,
        fontScale: published.fontScale ?? state.fontScale,
      });
    },

    choose(next: DisplayPrefs): void {
      show(next);
      post({ kind: "display.prefs.set", theme: next.theme, fontScale: next.fontScale });
    },
  };
}

/**
 * Host to webview: which conversation the panel shows.
 *
 * Both ids are absent together when the host resolved and the engine named none;
 * a message never received means nobody has asked yet, which the page draws
 * differently.
 */
export interface ConversationIdentityMessage {
  readonly kind: "conversation.identity";
  /** The engine's id for the agent, when the host resolved one. */
  readonly agentId?: string;
  /** The engine's id for that agent's conversation, when the host resolved one. */
  readonly conversationId?: string;
}

/**
 * Host to webview: one page of history, or the reason it could not be read.
 *
 * The request id is what lets the store drop an answer it no longer waits on.
 */
export interface ConversationHistoryMessage {
  readonly kind: "conversation.history";
  /** The id the request carried. */
  readonly requestId: string;
  /** The page's blocks, oldest first; empty when `error` is set. */
  readonly blocks: readonly Block[];
  /** Whether the host reported an older page. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, for the next request, or `null`. */
  readonly cursor: string | null;
  /** The engine's own text when the page could not be read, else `null`. */
  readonly error: string | null;
}

/** Webview to host: ask for one page of the conversation's history. */
export interface ConversationHistoryRequestMessage {
  readonly kind: "conversation.history.request";
  /** Minted here and echoed in the answer, so two pending asks cannot collide. */
  readonly requestId: string;
  /** The oldest message id already held, absent for the newest page. */
  readonly before?: string;
  /**
   * The conversation to read, absent for the one this panel shows.
   *
   * A subagent's transcript is the message list of the run's own conversation,
   * which is a different id from the panel's. An absent key keeps the original
   * meaning so the conversation's own paging travels exactly as before.
   */
  readonly conversationId?: string;
}

/** @param value any value @returns whether it is a non-empty string */
function isName(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read one host message as an identity publication.
 *
 * @param raw whatever reached the window listener, unvalidated
 * @returns the narrowed message, or `null` when it is another kind or half a pair
 */
export function readConversationIdentity(raw: unknown): ConversationIdentityMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "conversation.identity") return null;

  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (agentId === undefined && conversationId === undefined) {
    return { kind: "conversation.identity" };
  }

  // Half a pair is not an identity, and the missing half must not be defaulted
  // here: a publisher with this bug cannot be allowed to clear a live page.
  if (!isName(agentId) || !isName(conversationId)) return null;

  return { kind: "conversation.identity", agentId, conversationId };
}

/**
 * Read one host message as a history answer.
 *
 * A reply with a usable id but an unreadable page becomes the error arm: the page
 * waits on that id, and dropping it would leave its control disabled forever.
 *
 * @param raw whatever reached the window listener, unvalidated
 * @returns the narrowed reply, or `null` when it is another kind or names no ask
 */
export function readConversationHistory(raw: unknown): ConversationHistoryMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "conversation.history") return null;

  const requestId = record["requestId"];

  if (!isName(requestId)) return null;

  const blocks = record["blocks"];
  const hasMore = record["hasMore"];
  const cursor = record["cursor"];
  const error = record["error"];

  const readable =
    Array.isArray(blocks) &&
    typeof hasMore === "boolean" &&
    (cursor === null || typeof cursor === "string") &&
    (error === null || typeof error === "string");

  if (!readable) {
    return {
      kind: "conversation.history",
      requestId,
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "the history reply could not be read",
    };
  }

  return {
    kind: "conversation.history",
    requestId,
    blocks: blocks as readonly Block[],
    hasMore: hasMore as boolean,
    cursor: cursor as string | null,
    error: error as string | null,
  };
}

/** What a page reads about its conversation's history. */
export interface ConversationFeedState {
  /** Which of the five states the host is in. */
  readonly status: ConversationFeedStatus;
  /** The blocks of every page loaded so far, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether another, older page exists. */
  readonly hasMore: boolean;
  /** The engine's own text when `status` is `error`; otherwise `null`. */
  readonly error: string | null;
}

/**
 * The conversation feed a page reads, and the one way it grows.
 *
 * An external store for the reason the display preference is one: a reply arrives
 * from the host between a render and its effect, and React state would miss it.
 */
export interface ConversationFeedStore {
  /** The state the page is showing; stable between changes. */
  getSnapshot(): ConversationFeedState;
  /** Observe changes; returns an idempotent unsubscribe. */
  subscribe(listener: (state: ConversationFeedState) => void): () => void;
  /** Adopt the identity the host published, loading the newest page for it. */
  adoptIdentity(published: ConversationIdentityMessage): void;
  /**
   * The pair this store adopted, or `null` before the host published one.
   *
   * Read rather than subscribed because the page asks for it at the moment it
   * sends, and a subscription would only tell it about changes it did not need.
   */
  identity(): { readonly agentId: string; readonly conversationId: string } | null;
  /** Adopt one page of history the host answered. */
  adoptHistory(published: ConversationHistoryMessage): void;
  /**
   * Ask for the next older page, or retry the failed one. Never rejects: it
   * settles when this request's answer is in.
   *
   * @returns once the request is answered, or at once when there is none to make
   */
  loadOlder(): Promise<void>;
  /**
   * Read one other conversation's newest page, once.
   *
   * A subagent's transcript is the message list of the conversation the run
   * itself names, which is not the conversation this panel shows. The request
   * travels on the same history route with that id attached: one message reader
   * for both, so the paging rules and the parsing cannot drift apart.
   *
   * The read is kept apart from the feed's own `state` on purpose. It is a
   * different conversation, and folding it in would either replace the page the
   * reader is looking at or append a stranger's messages to it. Nothing here
   * falls back to the panel's conversation when the named one fails: the caller
   * gets the failure and decides what to say.
   *
   * @param conversationId the conversation to read
   * @returns the page, or the reason it could not be read
   */
  readTranscript(conversationId: string): Promise<{
    readonly blocks: readonly Block[];
    readonly error: string | null;
  }>;
}

/** @param status the state to build @returns a state with no blocks */
function emptyFeed(status: "loading" | "unavailable"): ConversationFeedState {
  return { status, blocks: [], hasMore: false, error: null };
}

/**
 * Build the conversation store over the page's outbound handle.
 *
 * The first page is loaded by the adoption of an identity, not by the page: the
 * identity is the host's answer, and asking before it arrives would name a
 * conversation nobody chose.
 *
 * @param post one request, on the channel this session already uses
 * @returns the store the panel reads
 */
function createConversationFeedStore(
  post: (message: ConversationHistoryRequestMessage) => void,
): ConversationFeedStore {
  let state: ConversationFeedState = emptyFeed("loading");

  const listeners = new Set<(state: ConversationFeedState) => void>();

  /** The pair the page is reading, or `null` when there is none to read. */
  let identity: { readonly agentId: string; readonly conversationId: string } | null = null;
  /** The id of the request in flight, or `null` when none is. */
  let pending: string | null = null;
  /** Wakes the caller of `loadOlder` once the pending answer is in. */
  let settled: (() => void) | null = null;
  /** The cursor for the next older page; `null` asks for the newest page. */
  let nextBefore: string | null = null;
  /** Requests minted so far; also what keeps two ids from colliding. */
  let minted = 0;
  /**
   * Transcript reads waiting on an answer, by the id they were asked with.
   *
   * Separate from `pending`, which guards the feed's own one-at-a-time paging:
   * a transcript read is a different conversation and must not be refused
   * because the reader happens to be loading an older page behind the overlay.
   */
  const transcripts = new Map<
    string,
    (reply: { readonly blocks: readonly Block[]; readonly error: string | null }) => void
  >();

  /** @param next the state to show */
  function show(next: ConversationFeedState): void {
    state = next;

    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // One reader's bug must not skip the others; there is no log here.
      }
    }
  }

  /** Wake a caller awaiting the request that just ended. */
  function wake(): void {
    const resume = settled;

    settled = null;
    resume?.();
  }

  /** @param cursor the page's upper bound, or `null` for the newest page */
  function request(cursor: string | null): void {
    if (identity === null || pending !== null) return;

    minted += 1;
    pending = `panel-${String(minted)}`;
    nextBefore = cursor;

    post({
      kind: "conversation.history.request",
      requestId: pending,
      ...(cursor === null ? {} : { before: cursor }),
    });
  }

  return {
    identity() {
      // The pair this store adopted, for the page that has to address a message.
      // Read at send time rather than subscribed: a page asks once, when it sends.
      return identity === null
        ? null
        : { agentId: identity.agentId, conversationId: identity.conversationId };
    },

    getSnapshot(): ConversationFeedState {
      return state;
    },

    subscribe(listener: (state: ConversationFeedState) => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    adoptIdentity(published: ConversationIdentityMessage): void {
      if (!isName(published.agentId) || !isName(published.conversationId)) {
        // The host resolved and the engine named none; a caller awaiting an older
        // page is released rather than left on a control that never returns.
        identity = null;
        pending = null;

        show(emptyFeed("unavailable"));
        wake();

        return;
      }

      if (
        identity !== null &&
        identity.agentId === published.agentId &&
        identity.conversationId === published.conversationId
      ) {
        // The same pair again (a reload, or a settlement repeated after a restart)
        // is not a different conversation: asking would throw away loaded pages.
        return;
      }

      identity = { agentId: published.agentId, conversationId: published.conversationId };
      pending = null;
      nextBefore = null;

      // A caller awaiting the conversation just left is released here: its
      // request was dropped with that conversation.
      show(emptyFeed("loading"));
      wake();
      request(null);
    },

    adoptHistory(published: ConversationHistoryMessage): void {
      // A transcript read is waiting on this id rather than the feed's paging.
      // It is served first, and it never touches the feed's own state: it is a
      // different conversation, and folding it in would either replace the page
      // the reader is looking at or append a run's messages to it.
      const transcript = transcripts.get(published.requestId);

      if (transcript !== undefined) {
        transcripts.delete(published.requestId);

        transcript({ blocks: published.blocks, error: published.error });

        return;
      }

      // An answer to a request this page is no longer waiting on belongs to a
      // conversation it has left, or to an id it never minted.
      if (pending === null || published.requestId !== pending) return;

      pending = null;

      if (published.error !== null) {
        // What the reader already has stays: a failed older page is not a reason
        // to take the conversation away.
        show({
          status: "error",
          blocks: state.blocks,
          hasMore: state.hasMore,
          error: published.error,
        });
        wake();

        return;
      }

      // A `has_more` without a cursor cannot be followed: treat the end as reached.
      const hasMore = published.hasMore && published.cursor !== null;
      const blocks =
        state.blocks.length === 0 ? published.blocks : [...published.blocks, ...state.blocks];

      nextBefore = published.cursor;

      show({
        status: blocks.length === 0 && !hasMore ? "empty" : "ready",
        blocks,
        hasMore,
        error: null,
      });
      wake();
    },

    loadOlder(): Promise<void> {
      // Nothing to ask about, or one request already in flight: this closes the
      // gap between two clicks and one commit.
      if (identity === null || pending !== null) return Promise.resolve();

      const done = new Promise<void>((resolve) => {
        settled = resolve;
      });

      request(nextBefore);

      return done;
    },

    readTranscript(
      conversationId: string,
    ): Promise<{ readonly blocks: readonly Block[]; readonly error: string | null }> {
      // The id travels with the request, and the host reads exactly that
      // conversation. Nothing here substitutes the panel's own conversation when
      // it fails: the caller is told what went wrong and says so, rather than
      // being shown the page that is already behind the overlay.
      minted += 1;

      const requestId = `panel-transcript-${String(minted)}`;

      return new Promise((resolve) => {
        transcripts.set(requestId, resolve);

        post({
          kind: "conversation.history.request",
          requestId,
          conversationId,
        });
      });
    },
  };
}

/** What a caller may observe about the session the transport owns. */
export interface WebviewTransport {
  readonly bridge: WebviewBridge;
  /** The display preference the pages read, and the two ways it changes. */
  readonly displayPrefs: DisplayPrefsStore;
  /** The conversation history a page reads, and the way it asks for more. */
  readonly conversation: ConversationFeedStore;
  /**
   * Attach the view that renders one terminal.
   *
   * Terminal bytes are handed to it by the router; they never become React
   * state. Registering the same terminal again replaces the view.
   *
   * @param terminalId the terminal a view renders
   * @param write the emulator's own `write(text, done)`
   * @returns a function that detaches the view and drops its queued bytes
   */
  registerTerminal(terminalId: string, write: TerminalWrite): () => void;
  /**
   * Observe every frame that is not a terminal slice.
   *
   * The page's live conversation is the consumer: a `content.update` frame
   * arrives here as text and the store decodes what it owns. Subscription rather
   * than a constructor option because this transport is a single memoized
   * session shared by every page in the document.
   *
   * @param listener called with each routed frame
   * @returns a function that stops observing
   */
  onFrame(listener: (frame: RoutedFrame) => void): () => void;
  /** Counters for the terminal path, read-only. */
  readonly terminalStats: { readonly delivered: number; readonly noSink: number };
  /** Stop listening to the host and release every timer. Idempotent. */
  dispose(): void;
}

/** The one ability a terminal view has to offer. */
export type TerminalWrite = (text: string, done: () => void) => void;

/** Options a caller may inject; the last two exist for a test's timing. */
export interface WebviewTransportOptions {
  /** The page handle; omitted means "resolve the host global". */
  readonly api?: VsCodeApi | null;
  /** The object the listener is attached to. Defaults to the current `window`. */
  readonly events?: Pick<Window, "addEventListener" | "removeEventListener">;
  /** Where a dropped-bytes notice goes; omitted means "not shown". */
  readonly onNotice?: (notice: TerminalNotice) => void;
  /**
   * Every frame that is not a terminal slice.
   *
   * The page's live conversation is the one consumer: a `content.update` frame
   * arrives here as text and the store decodes what it owns. Absent means this
   * build shows no live answer, and the frames are simply not looked at.
   */
  readonly onFrame?: (frame: RoutedFrame) => void;
}

/**
 * Build one transport session.
 *
 * The listener is attached immediately, so a `boot` the host posts while this
 * module is still evaluating is not lost: a webview has no way to ask for a
 * replay except the visibility change the host already owns.
 *
 * @param options the injected page handle, event target and notice sink
 * @returns the transport, listening
 */
export function createTransport(options: WebviewTransportOptions = {}): WebviewTransport {
  const events = options.events ?? window;

  /**
   * The handle this session posts through.
   *
   * The same resolution the bridge uses, so a display change and a frame cannot
   * leave through two different handles: the host page forbids acquiring one
   * twice, and the second acquisition would be the one that throws.
   *
   * @returns the handle, or `null` when this page is not a webview
   */
  const page = (): VsCodeApi | null => (options.api === undefined ? webviewApi() : options.api);

  const displayPrefs = createDisplayPrefsStore((message) => {
    const handle = page();

    if (handle === null) return;

    try {
      handle.postMessage(message);
    } catch {
      // A disposed panel is the normal reason this throws; the pair is already
      // applied locally, so losing the write changes what survives a reload and
      // nothing else.
    }
  });

  const conversation = createConversationFeedStore((message) => {
    const handle = page();

    if (handle === null) return;

    try {
      handle.postMessage(message);
    } catch {
      // The request is lost with the panel; nothing here can answer it.
    }
  });

  const router = createTerminalRouter({
    ack: (ack) => {
      bridge.ackTerminal(ack);
    },
    onNotice: (notice) => {
      options.onNotice?.(notice);
    },
  });

  /** Everyone observing routed frames; the live conversation is the consumer. */
  const frameListeners = new Set<(frame: RoutedFrame) => void>();

  const bridge = createWebviewBridge({
    ...(options.api === undefined ? {} : { api: options.api }),
    onTerminal: (slice) => {
      router.deliver(slice as TermOutputBody);
    },
    onFrame: (frame) => {
      for (const listener of [...frameListeners]) listener(frame);
    },
  });

  const onMessage = (event: MessageEvent): void => {
    const published = readDisplayPrefs(event.data);

    if (published !== null) {
      // Read here rather than in the bridge: the bridge decides what a *frame*
      // message is, and this one is not part of that protocol. It is dropped
      // into the store instead of reaching the bridge, which would count a kind
      // it does not know as a malformed frame.
      displayPrefs.adopt(published);

      return;
    }

    // The conversation family is read here for the same reason: it is the shell's
    // own vocabulary, not a frame.
    const identity = readConversationIdentity(event.data);

    if (identity !== null) {
      conversation.adoptIdentity(identity);

      return;
    }

    const history = readConversationHistory(event.data);

    if (history !== null) {
      conversation.adoptHistory(history);

      return;
    }

    bridge.receive(event.data);
  };

  events.addEventListener("message", onMessage);

  let disposed = false;

  return {
    bridge,
    displayPrefs,
    conversation,

    onFrame(listener: (frame: RoutedFrame) => void): () => void {
      frameListeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        frameListeners.delete(listener);
      };
    },

    registerTerminal(terminalId: string, write: TerminalWrite): () => void {
      return router.register(terminalId, { write });
    },

    get terminalStats(): { readonly delivered: number; readonly noSink: number } {
      const stats = router.stats;

      return { delivered: stats.delivered, noSink: stats.noSink };
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      events.removeEventListener("message", onMessage);
      router.dispose();
      bridge.dispose();
    },
  };
}

/** Built on the first request; `null` until then so a failure is not cached. */
let transport: WebviewTransport | null = null;

/**
 * The transport every consumer in this webview shares.
 *
 * One per panel session: the store, the terminal views and the handshake verdict
 * all describe one page, so a second instance would be a second page's worth of
 * state with no page to show it.
 *
 * @returns the listening transport
 */
export function webviewTransport(): WebviewTransport {
  transport ??= createTransport();

  return transport;
}

/**
 * Read the display preference in a component.
 *
 * The session is an argument rather than always the shared one so a shell can be
 * mounted over a transport of its own -- which is the only way to watch a change
 * reach a fake page handle.
 *
 * @param session the transport this component reads through
 * @returns the pair the panel is showing
 */
export function useDisplayPrefsState(session: WebviewTransport): DisplayPrefs {
  const store = session.displayPrefs;

  return useSyncExternalStore<DisplayPrefs>(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * Read the bridge verdict in a component.
 *
 * The bridge notifies on a change and caches its snapshot between changes, so a
 * React consumer sees a stable value and re-renders once per observable change
 * rather than once per message.
 *
 * @returns the verdict and counters this panel currently believes
 */
export function useBridge(): BridgeSnapshot {
  const bridge = webviewTransport().bridge;

  return useSyncExternalStore<BridgeSnapshot>(bridge.subscribe, bridge.snapshot, bridge.snapshot);
}

/**
 * The shell fault the panel should render, or `undefined` when there is none.
 *
 * Read from the same store as {@link useBridge}, so a phase and its failure can
 * never disagree: the transport hands on what the bridge accepted, and the rule
 * for when that is a page lives in `./errors/fault.ts`.
 *
 * @returns the failure, or `undefined` while the shell is not faulted
 */
export function useShellFault(): FaultInput | undefined {
  const snapshot = useBridge();

  return faultOf({
    phase: snapshot.status?.phase ?? null,
    failure: snapshot.status?.failure,
  });
}

/**
 * Send one answer from the fault page back to the host.
 *
 * Bound to the bridge rather than to an `AppFrame` slot: the answers on that page
 * reach the editor's own surfaces, which the bridge's action message already
 * carries.
 *
 * @param action the action name the page decided on
 */
export function sendShellFaultAction(action: ShellFaultAction): void {
  webviewTransport().bridge.sendAction(action);
}

/**
 * The notice a rejected bridge earns, or `undefined` while it is usable.
 *
 * The sentence comes from the catalogue and the reject code travels as data:
 * this module has no way to add a key of its own (the catalogue belongs to the
 * shared package), and inventing an English sentence here would be exactly the
 * second copy of the copy the message keys exist to prevent. What the user needs
 * is that the panel stopped and why, and the catalogue's generic error sentence
 * says both once the code is filled in.
 *
 * @returns the banner to render, or `undefined` when the bridge is usable
 */
export function useBridgeNotice(): BannerProps | undefined {
  const t = useT();
  const snapshot = useBridge();

  if (snapshot.state !== "rejected") return undefined;

  const code = snapshot.code ?? BRIDGE_VERSION_MISMATCH;

  return { tone: "danger", message: t("error.withCode", { code }), "data-testid": "bridge-notice" };
}
