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
import { readPanelVisibility } from "./panel-visibility.js";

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

/*
 * The conversation seam lives next door now: one conversation's message list and
 * the two ways a page asks for it. It is imported and re-exported here because
 * every shell import of the store names this module, and a second import path for
 * the same subject would be a second place to look for it.
 */
export {
  createConversationFeedStore,
  readConversationHistory,
  readConversationIdentity,
} from "./conversation-store.js";
export type {
  ConversationFeedState,
  ConversationFeedStore,
  ConversationHistoryMessage,
  ConversationHistoryRequestMessage,
  ConversationIdentityMessage,
} from "./conversation-store.js";

// A re-export is not a binding, and this module builds the store and reads the
// two host publications itself. One import for the values it calls, kept beside
// the re-export so a reader sees both halves of the seam in one place.
import {
  createConversationFeedStore,
  readConversationHistory,
  readConversationIdentity,
} from "./conversation-store.js";
import type { ConversationFeedStore } from "./conversation-store.js";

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
    // The panel's own visibility is read here for the same reason as the two
    // families below: it is the shell's vocabulary, not a frame. It must be
    // consumed before the bridge sees it, or every time the editor switches
    // tabs the bridge counts an unknown kind as a malformed frame -- a
    // diagnostic that would read as a defect in the protocol.
    if (readPanelVisibility(event.data) !== null) return;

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
