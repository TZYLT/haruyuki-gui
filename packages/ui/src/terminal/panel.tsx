/**
 * The terminal panel: one xterm instance, one toolbar, and the wiring between
 * them and the engine.
 *
 * What this file is allowed to know
 *   It knows *where* bytes come from (the keyboard, the clipboard) and *when* a
 *   phase changed. It does not decide what a keystroke means (`translateKey`),
 *   how many lines a paste is (`translatePaste`), what a phase change is
 *   (`reducePhase`), or how a command leaves the process (`sendInput`). Each of
 *   those is a pure function it calls. That split is why the rules can be tested
 *   without a DOM, and why this file reads as wiring: there is no escape
 *   sequence, no phase transition and no input capability name written below.
 *
 * The two paths into the shell, and the one that had to be closed
 *   A keystroke reaches the engine through xterm's `onData`: xterm already mapped
 *   the key, already decided the composition is over, and hands over the finished
 *   payload. The panel forwards that payload through `translateKey`.
 *
 *   A paste is different, and this is the part worth reading twice. xterm
 *   installs its own `paste` listener on its textarea and on its root element,
 *   and that listener writes the clipboard into the terminal immediately. It has
 *   no idea this product asks before running several commands. Those bytes would
 *   then arrive as `onData` like any other keystroke -- on the *keystroke* path,
 *   which never counts lines and never asks. The panel therefore listens for
 *   `paste` on its own container in the capture phase and stops the event there.
 *   Capture runs outside-in, so this listener sees the event before xterm's
 *   listeners, which sit on descendants and run on the way back up;
 *   `stopPropagation` keeps xterm's handler from writing those bytes at all. The
 *   clipboard text is then handed to `translatePaste`, which is the function that
 *   knows about confirmation.
 *
 *   Without that interposition there would be two live paste paths, one asking
 *   and one not, and a test proving that multi-line pastes ask first would stay
 *   green while the bypass ran.
 *
 * Why the panel owns no terminal output
 *   Output belongs to the emulator's buffer. Holding it in React state would turn
 *   every frame into a re-render, which is the one thing a terminal cannot
 *   afford.
 *
 * What the panel owns besides the emulator: the process's two ends
 *   The keyboard belongs to the tab that is in front, so the panel focuses its
 *   terminal whenever the host says it is the active one. The process itself must
 *   not outlive the tab: unmounting is the only signal a dock gives a closing
 *   panel, so the panel schedules a `terminal.kill` there and withdraws it if the
 *   same panel mounts again in the same commit (see `panel-lifecycle.ts`).
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import type { TerminalRouter } from "../bridge/terminal.js";
import { Dialog } from "../components/index.js";
import { useT } from "../i18n/index.js";
import { resizeTerminal, sendInput, spawnTerminal } from "./commands.js";
import type { CommandFailure, CommandOutcome, CommandSender } from "./commands.js";
import { translatePaste } from "./exit.js";
import { createTerminalHost } from "./host.js";
import type { TerminalDimensions, TerminalHost } from "./host.js";
import { attachTerminalOutput } from "./output.js";
import { decisionForStroke } from "./panel-input.js";
import { useTerminalLifecycle } from "./panel-lifecycle.js";
import { useTerminalFeedSubscription } from "./panel-signals.js";
import { initialPanelState, useTerminalPanelState } from "./panel-state.js";
import type { TerminalPhase } from "./state.js";
import { reducePhase } from "./state.js";
import type { TerminalPanelState, TerminalSignal } from "./state.js";
import { FONT_MAX, FONT_MIN, TerminalToolbar, toolbarAvailability } from "./toolbar.js";
import { ensureTerminalStyles } from "./styles.js";

export { decisionForStroke } from "./panel-input.js";
export { initialPanelState } from "./panel-state.js";

/**
 * The keystroke that clears a shell's screen.
 *
 * A form feed, which is what the readline-style line editors bind to "clear"
 * (Control+L). Typing a `clear` command instead would be a guess about which
 * binary exists in the shell's `PATH`, and it would leave the command in history;
 * this is the interaction the user meant.
 */
const CLEAR_SCREEN = "\f";

/** Columns for a panel that has not measured itself. */
const DEFAULT_COLS = 80;

/** Rows for a panel that has not measured itself. */
const DEFAULT_ROWS = 24;

/**
 * A command that was never handed over, and why.
 *
 * Only the two reasons that are not about a session: a missing channel and a
 * missing capability. The third reason, `engine-rejected`, is a failed attempt and
 * lives in the phase instead.
 */
export interface TerminalRefusal {
  readonly reason: Extract<CommandFailure, "channel-unavailable" | "not-implemented">;
  /**
   * Why, when the command layer had something to say. Spelled `string | undefined`
   * rather than optional because this interface is compiled twice: this package
   * turns `exactOptionalPropertyTypes` off, while the shell that imports it
   * inherits it on. An optional property means "may be absent" to one and
   * "must be absent, not undefined" to the other, so the same object literal
   * type-checks in one program and fails in the other.
   */
  readonly detail: string | undefined;
}

/** What the panel needs from its host. */
export interface TerminalPanelProps {
  /**
   * The session this panel owns. Allocated once by the host and reused on reopen.
   */
  readonly terminalId: string;
  /**
   * The engine connection this terminal id is scoped to, when the host can name it.
   *
   * Read as an opaque token and used only to key a kill owed by an unmounted
   * panel. A terminal id is unique inside one engine, not across engines: two homes
   * may carry the same tab id, and a window that switched engines keeps the ids its
   * layout document named while the engine on the other end has never heard of
   * them. Without this, one home's re-mount withdraws another home's owed kill (the
   * process leaks) and one home's unmount overwrites the other's entry (that kill
   * is lost).
   *
   * A function rather than a value because it is read when a kill is scheduled or
   * withdrawn, not when the component renders: the host knows which engine is on
   * the other end, and a layout rebuild can mount the replacement before any
   * re-render has happened.
   *
   * Omitted by a host that cannot name one; the key is then the terminal id alone,
   * which is the old behaviour for a shell with a single engine.
   */
  readonly engineScope?: () => string;
  /**
   * The xterm stylesheet.
   *
   * Read by the shell, because this package has no filesystem. Passed as text
   * rather than as a URL because there is no CSS loader either, and an
   * asynchronously fetched sheet arrives after `open` -- too late for the
   * composition overlay.
   */
  readonly css: string;
  /** Where to start the shell. Omitted means the engine's own start directory. */
  readonly cwd?: string;
  /** The command layer. Injected so this file has no dependency on the engine. */
  readonly send: CommandSender;
  /**
   * Whether the engine is connected.
   *
   * Read by the panel rather than stored by the state machine: it is an input to
   * a decision, not something that happened to the session. It decides which of
   * the two idle sentences the toolbar shows.
   */
  readonly engineReady: boolean;
  /**
   * Ask for a session as soon as one can be started.
   *
   * A page that is the terminal starts one on open; a panel embedded beside other
   * content leaves this false so mounting it does not spawn a process the user did
   * not ask for. The request goes through the same {@link reopen} path a click
   * uses, so the phase machine sees one kind of start and a second one cannot
   * arrive behind it.
   */
  readonly autoStart?: boolean;
  /**
   * Whether this panel's tab is the one in front.
   *
   * Defaults to true because a panel mounted without a dock around it is the
   * only thing on screen. A host that keeps several tabs mounted passes the
   * frame's `active` flag instead, and the panel moves the keyboard into its
   * terminal each time it comes back: the terminal of a background tab keeps
   * painting, but it is the visible one the user expects to type into.
   */
  readonly active?: boolean;
  /**
   * The terminal router this panel's output arrives on.
   *
   * Optional because a host may not have one -- this package must mount and take
   * keys without a bridge. When it is present the panel registers a sink for
   * `terminalId` and unregisters it on unmount, which is the only path by which an
   * engine's bytes reach the screen.
   */
  readonly router?: TerminalRouter;

  /** Called when the user asks to search the scrollback. */
  readonly onSearch?: () => void;
  /** Called when the user asks to export the buffer. */
  readonly onExport?: () => void;
  /** Called when the user asks to open this directory in the system terminal. */
  readonly onOpenExternal?: () => void;
  /**
   * The phase to start from.
   *
   * A host that has already received frames for this session -- a remount while
   * the shell is still live, or a panel restored from a snapshot -- has no way to
   * replay them, and starting from `idle` would show a running shell as never
   * having started. Defaults to the idle state.
   */
  readonly initialPhase?: Pick<TerminalPanelState, "phase" | "pid" | "exitCode" | "failureDetail">;
  /**
   * Registers a receiver for engine frames.
   *
   * Pushed frames are the only evidence a terminal exists: a resolved
   * `spawnTerminal` means the request left this process and nothing more. The
   * panel therefore cannot poll for them, and the host hands it a subscription
   * instead. Each frame it delivers is fed to the same pure reducer every other
   * change goes through.
   *
   * @param receive called once per frame; the return value unsubscribes
   * @returns an unsubscribe function
   */
  readonly subscribe?: (receive: (signal: TerminalSignal) => void) => () => void;
}

/**
 * The terminal panel.
 *
 * @param props panel props
 * @returns the panel element
 */
export function TerminalPanel({
  terminalId,
  engineScope,
  css,
  cwd,
  send,
  engineReady,
  autoStart,
  active = true,
  router,
  onSearch,
  onExport,
  onOpenExternal,
  initialPhase,
  subscribe,
}: TerminalPanelProps): ReactElement {
  const t = useT();
  ensureTerminalStyles();

  const { state, dispatch, setFontSize } = useTerminalPanelState({
    ...initialPanelState(terminalId, cwd),
    ...initialPhase,
  });

  // The panel subscribes because engine frames are the only evidence a session
  // exists. The subscription is live end to end: the host's frame source delivers
  // a frame, the feed translates it, and this reducer decides whether it means
  // anything.
  //
  // The feed is shared, so the subscription filters by this panel's terminal id;
  // see `panel-signals.ts` for why the filter lives there and not only in the
  // reducer.
  useTerminalFeedSubscription({ subscribe, terminalId, dispatch });

  /** The dialog a multi-line paste is waiting behind, or `null`. */
  const [pendingPaste, setPendingPaste] = useState<{
    readonly text: string;
    readonly lines: number;
  } | null>(null);

  /** Whether the overflow menu is open. */
  const [menuOpen, setMenuOpen] = useState(false);

  /**
   * Whether the terminal's own right-click menu is open.
   *
   * Why this menu lives in this file and not in `toolbar.tsx`
   *   The two look like the same kind of thing -- a set of actions -- and they are
   *   not. The toolbar is *standing*: it is always on screen, it describes what
   *   can be done to the session, and every one of its items is gated on the
   *   phase. This menu is *contextual*: it opens where the pointer is, it
   *   describes what can be done to a *selection*, and its items are gated on
   *   whether a selection exists rather than on the phase. Moving it next to the
   *   toolbar would invite the next reader to "unify" them, and the unification
   *   would have to pick one gating rule for both -- which is wrong for whichever
   *   one it was not picked for.
   *
   *   It also depends on this component's host instance (`getSelection`,
   *   `selectAll`, the clipboard read), which the toolbar never sees. A menu that
   *   had to be handed the emulator to work is not a toolbar item.
   *
   * The panel supplies this menu rather than the browser's, because three of its
   * four items are things only this component can do: the selection lives in
   * xterm, and a copy has to reach the clipboard a paste is read from.
   */
  const [contextMenuOpen, setContextMenuOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<TerminalHost | null>(null);
  const lastSizeRef = useRef<TerminalDimensions | null>(null);

  /**
   * The state as it is right now, for handlers that outlive a render.
   *
   * `onData` is installed once, at mount, and must not send with a phase captured
   * a hundred renders ago: the phase decides whether `sendInput` may write.
   */
  const stateRef = useRef(state);
  stateRef.current = state;

  /**
   * The stroke xterm saw just before the data event it is about to fire.
   *
   * `onData` carries only the finished payload; by then the modifiers that decide
   * whether the payload may travel are gone. xterm fires `onKey` immediately
   * before the data event for the same stroke, so recording it is exact rather
   * than a guess.
   */
  const lastKeyRef = useRef<{ readonly key: string; readonly domEvent: KeyboardEvent | null }>({
    key: "",
    domEvent: null,
  });

  /**
   * Whether an input method owns the input right now.
   *
   * xterm already refuses to send anything while a composition is open, so this is
   * a second line rather than the mechanism. It exists because the exit
   * function's composition rule is otherwise impossible to assert end to end: a
   * test can hold this flag up and prove no call reaches the sender.
   */
  const composingRef = useRef(false);

  /**
   * The last command the panel could not carry, in the words the user needs.
   *
   * A notice rather than a phase, because two of the three failures are not
   * failures of a session: an unavailable channel and a missing capability never
   * reached the engine, so there is no session to fail. Putting them in the phase
   * would print "the shell could not be started" for a build that cannot start
   * one yet. It is cleared as soon as a command is carried, so a stale message
   * cannot describe an attempt that has since succeeded.
   */
  const [refusal, setRefusal] = useState<TerminalRefusal | null>(null);

  /**
   * Route one command's outcome.
   *
   * The whole reason this exists: `spawnTerminal` and friends resolve with a
   * discriminated outcome, and the panel used to discard it with `void`. A
   * refused spawn then left the phase in `starting` forever -- the panel said
   * "starting the shell" and meant "waiting for a frame that will never come".
   *
   * @param outcome what the command layer reported
   * @param phase the phase the command was sent from, for the suppressed message
   */
  const settleCommand = useCallback(
    (outcome: CommandOutcome, phase: TerminalPhase) => {
      switch (outcome.kind) {
        case "sent":
          // Handed over, nothing else. The terminal exists only when the engine
          // pushes the frame that says so, which arrives as a `spawned` signal.
          setRefusal(null);
          return;

        case "suppressed":
          // Typing while the shell starts is ordinary: no session could receive
          // it, and neither a phase change nor a notice is warranted.
          void phase;
          return;

        case "failed":
          switch (outcome.reason) {
            case "engine-rejected":
              // The engine answered and said no. This is a real failure of this
              // attempt, so it belongs in the phase -- and the text is kept
              // verbatim, because it is the only clue the user has.
              dispatch({ kind: "rejected", detail: outcome.detail ?? "" });
              return;

            case "channel-unavailable":
              // "Cannot send right now", not "it failed". The shell's readiness
              // already owns the connected/disconnected transition, and a second
              // owner would fight it -- so this is a notice. The start it was
              // announced for is withdrawn, because nothing is in flight.
              setRefusal({ reason: outcome.reason, detail: outcome.detail });
              dispatch({ kind: "start-withdrawn" });
              return;

            case "not-implemented":
              // A capability this build does not have. Retrying is pointless, so
              // the notice says so and the optimistic `starting` is withdrawn:
              // leaving it would keep the panel saying "starting the shell" with
              // no request behind it.
              setRefusal({ reason: outcome.reason, detail: outcome.detail });
              dispatch({ kind: "start-withdrawn" });
              return;
          }
      }
    },
    [dispatch],
  );

  // The process lifecycle: the kill a tab close owes, the withdraw a re-mount
  // performs, and the retry the engine's spawn window forces. See
  // `panel-lifecycle.ts` for the decision table and the timers.
  const { noteStart, stop } = useTerminalLifecycle({
    send,
    terminalId,
    engineScope,
    phase: state.phase,
    onKillOutcome: (outcome) => settleCommand(outcome, stateRef.current.phase),
  });

  /** Send bytes the exit functions have already decided on. */
  const transmit = useCallback(
    (data: string) => {
      // `sendInput` re-checks the phase, so a payload produced one frame before
      // the phase moved cannot reach a dead session. Passing the live phase
      // rather than a captured one is what makes that check meaningful.
      void sendInput(send, { terminalId, data }, stateRef.current.phase).then((outcome) => {
        settleCommand(outcome, stateRef.current.phase);
      });
    },
    [send, settleCommand, terminalId],
  );

  /** Ask the engine to open a session, or to open it again. */
  const reopen = useCallback(() => {
    // The session's age starts here rather than at the confirmation: the engine
    // spawns on receipt, so waiting from the request is the conservative side of
    // its guard. See `killRetryDelayMs`.
    noteStart();

    // The phase moves first and the request follows: a second click while the
    // request is in flight finds the panel already in `starting`, and the reducer
    // then refuses a second spawn rather than putting two behind one panel.
    dispatch({ kind: "spawn-requested" });

    const cols = hostRef.current?.terminal.cols ?? DEFAULT_COLS;
    const rows = hostRef.current?.terminal.rows ?? DEFAULT_ROWS;

    void spawnTerminal(send, {
      terminalId,
      cols,
      rows,
      ...(cwd === undefined ? {} : { cwd }),
    }).then((outcome) => {
      // The phase moved optimistically above, so a refusal has to move it back:
      // otherwise a spawn the command layer never carried leaves the panel
      // claiming a start that is not in flight.
      settleCommand(outcome, "starting");
    });
  }, [cwd, dispatch, noteStart, send, settleCommand, terminalId]);

  // A terminal page is expected to have a shell when it opens, and the engine can
  // only be asked once it is reachable. Routing this through `reopen` rather than
  // sending a second kind of spawn keeps one owner of the phase transition: the
  // toolbar and this effect request the same thing, and the reducer refuses the
  // second request while the first is in flight.
  useEffect(() => {
    if (autoStart !== true || !engineReady) return;
    if (stateRef.current.phase !== "idle") return;

    reopen();
  }, [autoStart, engineReady, reopen]);

  /**
   * Clear the emulator's viewport and scrollback.
   *
   * Deliberately not routed through `transmit`: this is the one clear the
   * emulator owns, so it works for a shell whose terminfo cannot clear (cmd.exe,
   * `TERM=dumb`) and for a session that already exited. The shell is not told,
   * because it is not being asked to do anything.
   */
  const clearScrollback = useCallback((): void => {
    setMenuOpen(false);
    hostRef.current?.terminal.clear();
  }, []);

  /** Apply a paste the exit function has already ruled on. */
  const applyPaste = useCallback(
    (text: string) => {
      const decision = translatePaste(text, { confirmed: true });

      if (decision.action === "send") transmit(decision.data);
    },
    [transmit],
  );

  /** Offer a paste: send it, or ask about it first. */
  const offerPaste = useCallback(
    (text: string) => {
      const decision = translatePaste(text, { confirmed: false });

      if (decision.action === "send") {
        transmit(decision.data);
        return;
      }

      setPendingPaste({ text, lines: decision.lines });
    },
    [transmit],
  );

  /** Measure the terminal container and tell the engine when the grid changes. */
  const applyMeasuredSize = useCallback((): void => {
    const host = hostRef.current;

    if (host === null) return;

    const measured = host.measure();

    if (measured === null) return;

    const lastSize = lastSizeRef.current;
    if (lastSize !== null && lastSize.cols === measured.cols && lastSize.rows === measured.rows) {
      return;
    }

    lastSizeRef.current = measured;

    // Not phase-gated on purpose (see `resizeTerminal`): the first measurement
    // legitimately names a session that may not exist yet, and the engine drops
    // a resize for an unknown terminal instead of failing it.
    void resizeTerminal(send, { terminalId, cols: measured.cols, rows: measured.rows }).then(
      (outcome) => {
        settleCommand(outcome, stateRef.current.phase);
      },
    );
  }, [send, settleCommand, terminalId]);

  /* ---------------------------------------------------------------- mount */

  useEffect(() => {
    const container = containerRef.current;

    if (container === null) return;

    lastSizeRef.current = null;

    // A host owns exactly one instance and refuses to be reused after disposal,
    // so a remount builds a new one. Creating it here rather than in state keeps
    // the imperative object out of React's snapshot: a re-render must not build
    // a second terminal.
    // 3000 is the product's choice (the document weighs memory against history and
    // lands mid-range), measured by the probe at worst 21 ms and 0.57 MB against a
    // 300 ms / 4 MB budget. The library default stays at 1000 because a consumer
    // that did not choose should not pay three times the scrollback.
    const host = createTerminalHost({
      css,
      scrollback: 3000,
      fontSize: stateRef.current.fontSize,
    });
    hostRef.current = host;
    host.open(container);

    const terminal = host.terminal;

    const onKey = terminal.onKey(({ key, domEvent }) => {
      lastKeyRef.current = { key, domEvent: domEvent ?? null };
    });

    const onData = terminal.onData((data) => {
      const stroke = lastKeyRef.current;

      // `null` is the exit function's "this stroke produces no bytes", and it is
      // the only reason a keystroke stops here.
      const decision = decisionForStroke({
        key: stroke.key,
        domEvent: stroke.domEvent,
        data,
        isComposing: composingRef.current,
      });

      if (decision !== null) transmit(decision);
    });

    // Composition is tracked on the container rather than on xterm's internals,
    // which are not exposed. Both events bubble from the textarea xterm owns, so
    // the capture-phase listener sees them wherever focus sits inside the panel.
    const onCompositionStart = (): void => {
      composingRef.current = true;
    };

    const onCompositionEnd = (): void => {
      composingRef.current = false;
    };

    // The interposition described at the top of this file: capture phase, on the
    // container, and it stops the event before xterm's own paste listeners run.
    const onPaste = (event: ClipboardEvent): void => {
      const text = event.clipboardData?.getData("text/plain");

      if (text === undefined) return;

      event.preventDefault();
      event.stopPropagation();

      offerPaste(text);
    };

    container.addEventListener("compositionstart", onCompositionStart, true);
    container.addEventListener("compositionend", onCompositionEnd, true);
    container.addEventListener("paste", onPaste as EventListener, true);

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(applyMeasuredSize);

    resizeObserver?.observe(container);
    // An observer is only notified asynchronously, and a panel that mounts into an
    // already-sized box must not wait one animation frame to be correct.
    applyMeasuredSize();

    // The wire that carries the engine's bytes onto the screen. Registered here
    // rather than in a second effect so it shares this host's lifetime exactly: a
    // sink outliving its emulator would confirm output that was painted into a
    // torn-down buffer, which tells the peer to discard bytes nobody saw.
    //
    // `write` is passed as a closure over `terminal` rather than the object, so the
    // sink cannot keep pointing at a previous mount's instance.
    const output =
      router === undefined
        ? null
        : attachTerminalOutput({
            terminalId,
            router,
            write: (text, done) => {
              terminal.write(text, done);
            },
            formatNotice: (bytes) => t("component.terminal.droppedBytes", { bytes }),
          });

    return () => {
      resizeObserver?.disconnect();
      container.removeEventListener("compositionstart", onCompositionStart, true);
      container.removeEventListener("compositionend", onCompositionEnd, true);
      container.removeEventListener("paste", onPaste as EventListener, true);

      onKey.dispose();
      onData.dispose();

      // Before the emulator goes: unregistering first means the router stops
      // handing this sink slices, so nothing arrives between the two calls.
      output?.dispose();

      host.dispose();
      hostRef.current = null;
      lastSizeRef.current = null;
    };
  }, [applyMeasuredSize, css, offerPaste, transmit, router, terminalId, t]);

  // Keep xterm's fontSize synchronized with toolbar changes and refit the grid.
  useEffect(() => {
    const host = hostRef.current;

    if (host === null) return;

    host.terminal.options.fontSize = state.fontSize;
    applyMeasuredSize();
  }, [state.fontSize, applyMeasuredSize]);

  // The keyboard follows the tab. A dock shows one tab and leaves the others
  // mounted, so the terminal of the tab the user just switched to is visible but
  // no control owns the keyboard; without this the first keystroke goes nowhere.
  // Re-run on every transition, not only on mount, because the focus moved away
  // with the tab that was in front before.
  useEffect(() => {
    if (!active) return;

    hostRef.current?.focus();
  }, [active]);

  /**
   * Copy the terminal's current selection.
   *
   * Written through the same clipboard a paste is read from. With nothing
   * selected this does nothing rather than writing an empty string: a copy
   * gesture on an empty selection must not destroy what the user had there.
   */
  const copySelection = useCallback(() => {
    const selection = hostRef.current?.terminal.getSelection() ?? "";

    if (selection === "") return;

    void globalThis.navigator?.clipboard?.writeText(selection);
  }, []);

  /** Select the whole buffer. */
  const selectAll = useCallback(() => {
    hostRef.current?.terminal.selectAll();
  }, []);

  /**
   * Paste from the clipboard through the same gate a keystroke paste uses.
   *
   * The read is asynchronous, so the decision -- send, or ask -- happens once it
   * settles. It calls `offerPaste` rather than `translatePaste` directly: there is
   * exactly one place that decides whether a paste needs confirmation, and this
   * entry is not special enough to be a second one. That is what makes the
   * right-click paste and the shortcut paste the same path.
   */
  const pasteFromClipboard = useCallback(() => {
    const clipboard = globalThis.navigator?.clipboard;

    if (clipboard === undefined) return;

    void clipboard.readText().then((text) => {
      if (text !== "") offerPaste(text);
    });
  }, [offerPaste]);

  /* --------------------------------------------------------------- render */

  /** The overflow menu's items, in the order the host supplied them. */
  const moreItems: { readonly key: string; readonly label: string; readonly run: () => void }[] =
    [];

  if (onSearch !== undefined) {
    moreItems.push({ key: "search", label: t("component.terminal.menu.search"), run: onSearch });
  }

  if (onExport !== undefined) {
    moreItems.push({ key: "export", label: t("component.terminal.menu.export"), run: onExport });
  }

  if (onOpenExternal !== undefined) {
    moreItems.push({
      key: "external",
      label: t("component.terminal.menu.openExternal"),
      run: onOpenExternal,
    });
  }

  return (
    <section
      className="ui-terminal"
      data-phase={state.phase}
      aria-label={t("component.terminal.a11y.region")}
    >
      <TerminalToolbar
        phase={state.phase}
        exitCode={state.exitCode}
        failureDetail={state.failureDetail}
        engineReady={engineReady}
        cwd={state.cwd}
        fontSize={state.fontSize}
        onReopen={reopen}
        onStop={stop}
        onClear={() => {
          setMenuOpen(false);
          transmit(CLEAR_SCREEN);
        }}
        onClearAll={clearScrollback}
        onFontSize={setFontSize}
        onMore={() => setMenuOpen((open) => !open)}
      />

      {/* A command that was never handed over says so here rather than in the
          phase: there is no session to fail, and the toolbar would otherwise
          print "the shell could not be started" for a build that cannot start one
          yet. Announced live, because the user pressed a button and nothing else
          on screen changes. */}
      {refusal === null ? null : (
        <p className="ui-terminal__notice" role="status">
          {refusal.reason === "not-implemented"
            ? t("component.terminal.noticeNotImplemented")
            : t("component.terminal.noticeChannelUnavailable")}
        </p>
      )}

      {menuOpen && moreItems.length > 0 ? (
        <div className="ui-terminal__menu" role="menu">
          {moreItems.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                item.run();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="ui-terminal__screen"
        style={{ fontSize: `${state.fontSize}px` }}
        onContextMenu={(event) => {
          // The browser's menu is replaced rather than opened, because two of its
          // items would be wrong here: it cannot see xterm's selection, and its
          // paste would bypass the line count this product asks about.
          event.preventDefault();
          setContextMenuOpen(true);
        }}
        onClick={() => setContextMenuOpen(false)}
      />

      {contextMenuOpen ? (
        <div className="ui-terminal__context-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            disabled={(hostRef.current?.terminal.getSelection() ?? "") === ""}
            onClick={() => {
              setContextMenuOpen(false);
              copySelection();
            }}
          >
            {t("component.terminal.menu.copy")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenuOpen(false);
              pasteFromClipboard();
            }}
          >
            {t("component.terminal.menu.paste")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenuOpen(false);
              selectAll();
            }}
          >
            {t("component.terminal.menu.selectAll")}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!toolbarAvailability(state.phase).canClear}
            onClick={() => {
              setContextMenuOpen(false);
              transmit(CLEAR_SCREEN);
            }}
          >
            {t("component.terminal.action.clear")}
          </button>
        </div>
      ) : null}

      {pendingPaste === null ? null : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingPaste(null);
          }}
          title={t("component.terminal.paste.confirmTitle", { lines: pendingPaste.lines })}
          footer={
            <>
              <button type="button" onClick={() => setPendingPaste(null)}>
                {t("common.action.cancel")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const pending = pendingPaste;

                  setPendingPaste(null);
                  applyPaste(pending.text);
                }}
              >
                {t("common.action.confirm")}
              </button>
            </>
          }
        >
          <p>{t("component.terminal.paste.confirmMessage", { lines: pendingPaste.lines })}</p>
        </Dialog>
      )}
    </section>
  );
}
