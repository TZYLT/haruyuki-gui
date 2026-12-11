/**
 * The panel's process lifecycle: the kill it owes when its tab closes, the retry
 * the engine's spawn window forces, and the start time both need.
 *
 * Why this is its own module
 *   No part of this is rendering. What a panel shows is the phase machine and the
 *   frame subscription; what a panel *owes* the engine is a kill, and the rules
 *   around it -- one turn of grace for a re-mount, a composite key so two engines'
 *   tabs are not confused, one retry because the engine drops a kill sent too soon
 *   after a spawn -- are a small decision table with a clock behind it. Keeping it
 *   beside the component made `panel.tsx` the largest file in the layer for no
 *   reason a reader could name.
 *
 * What stays here
 *   The map of owed kills, keyed by terminal id plus the host's engine scope. The
 *   kill that a tab close schedules, and the withdraw a re-mount performs. The
 *   second ask the Stop button and the close path both need when the session is
 *   younger than the engine's guard. And the hook that wires the three into the
 *   component without putting a timer in React state.
 *
 * Pure apart from the timers the engine's protocol requires: no DOM, no terminal.
 */

import { useCallback, useEffect, useRef } from "react";

import type { CommandOutcome, CommandSender } from "./commands.js";
import { killTerminal } from "./commands.js";
import type { TerminalPhase } from "./state.js";

/**
 * How long the engine ignores a kill after it spawned a session.
 *
 * The engine coalesces a spawn and a kill that arrive within two seconds of each
 * other: the duplicate spawn is answered with the pid it already has, and the kill
 * is dropped on the floor. A tab closed inside that window would therefore leave
 * its process running with nothing on screen able to reach it, so the client has
 * to ask again after the window ends.
 */
const ENGINE_SPAWN_GUARD_MS = 2000;

/** Slack added to the guard before the second ask, so the engine's clock has passed it. */
const KILL_RETRY_MARGIN_MS = 250;

/**
 * How long to wait before asking a second time, or `null` when one ask is enough.
 *
 * @param ageMs how long ago this panel saw the session start, or `null` when it
 *   did not see it start (a restored panel, or a spawn it never confirmed)
 * @returns the retry delay in milliseconds, or `null` for "the first ask counts"
 */
export function killRetryDelayMs(ageMs: number | null): number | null {
  // Unknown age is treated as old. Guessing "young" would make every restored
  // panel send a redundant second kill two seconds later; guessing "old" only
  // misses the retry for a session whose start this panel never observed, and
  // that session's tab was not the one closed inside the guard anyway.
  if (ageMs === null) return null;

  return ageMs < ENGINE_SPAWN_GUARD_MS
    ? ENGINE_SPAWN_GUARD_MS - ageMs + KILL_RETRY_MARGIN_MS
    : null;
}

/**
 * A kill owed for a panel that unmounted, keyed by the terminal it owns.
 *
 * Why the kill is scheduled instead of sent in the cleanup
 *   Unmounting means two different things here. Closing the tab has to end the
 *   process, or a shell keeps running with nothing on screen able to reach it.
 *   But a dock re-parenting a panel -- and every layout rebuild from a document,
 *   which the frame performs by replacing the whole grid -- unmounts and re-mounts
 *   the same component within one turn, and killing the session there would end
 *   the one the user just asked for. The cleanup cannot tell them apart, so it
 *   schedules the kill one turn later and a mount of the same terminal withdraws
 *   it first. A real close has no such mount, so its kill still runs.
 *
 * Why the key is composite
 *   A terminal id is only unique inside one engine generation. Two homes can carry
 *   the same tab id, and a window that switched engines keeps the ids its layout
 *   document named while the engine on the other end has never heard of them. With
 *   the id alone as the key, one home's mount withdraws another home's owed kill
 *   (the process leaks), and one home's unmount overwrites the entry of the other
 *   (that kill is lost). Appending the engine scope -- the home the runtime was
 *   started with plus its generation, read from the host -- keeps the two apart
 *   while still letting a re-mounted panel of the same scope withdraw its own
 *   kill. A scope is opaque here: this package may not know what a home is, only
 *   that the host can name the engine connection a terminal id belongs to.
 */
const deferredKills = new Map<string, () => void>();

/**
 * The key one owed kill is filed under.
 *
 * @param terminalId the terminal the kill names
 * @param engineScope the host's name for the engine the id is scoped to
 * @returns the composite key
 */
export function deferredKillKey(terminalId: string, engineScope: string): string {
  // The separator is a NUL because neither half may contain one: ids and scopes
  // arrive from the host, and a printable separator could make two pairs collide.
  return `${terminalId}\u0000${engineScope}`;
}

/**
 * Withdraw the kill owed by a previous unmount of the same terminal and engine.
 *
 * Called when a panel mounts. A real close has no mount behind it, so its kill
 * stays in the map and runs.
 *
 * @param key the composite key from {@link deferredKillKey}
 */
function withdrawDeferredKill(key: string): void {
  deferredKills.get(key)?.();
  deferredKills.delete(key);
}

/**
 * Ask for a session to end, and ask again if the engine would have ignored it.
 *
 * Used by both kill paths: the Stop action, and the tab close that is only
 * observable as an unmount. A stop or a close that happens within the spawn guard
 * is a real user request the engine silently drops, so asking once more after the
 * window is what makes it take effect. A session older than the guard is ended by
 * the first ask, and no retry is scheduled.
 *
 * @param send the command layer
 * @param terminalId the terminal to end
 * @param startedAt when this panel saw the session start, or `null` when it did not
 * @param onOutcome called with each ask's result
 * @param onSettled called once no further ask will be sent: immediately when the
 *   age needs no retry, and after the retry otherwise
 * @returns a function that cancels the second ask; the first has already been sent
 */
function killWithRetry(
  send: CommandSender,
  terminalId: string,
  startedAt: number | null,
  onOutcome: (outcome: CommandOutcome) => void = () => {},
  onSettled: () => void = () => {},
): () => void {
  void killTerminal(send, { terminalId }).then(onOutcome);

  const delay = killRetryDelayMs(startedAt === null ? null : Date.now() - startedAt);

  if (delay === null) {
    onSettled();

    return () => {};
  }

  const timer = setTimeout(() => {
    void killTerminal(send, { terminalId }).then(onOutcome);
    onSettled();
  }, delay);

  return () => {
    clearTimeout(timer);
  };
}

/** What the lifecycle hook needs from the panel. */
export interface TerminalLifecycleOptions {
  /** The command layer. */
  readonly send: CommandSender;

  /** The session this panel owns. */
  readonly terminalId: string;

  /**
   * The engine connection the terminal id is scoped to, when the host can name it.
   *
   * Read through a ref so a host that passes an inline arrow cannot re-run the
   * unmount effect on every render -- its cleanup would schedule a kill for a
   * panel that is still on screen.
   */
  readonly engineScope?: (() => string) | undefined;

  /** The phase the session is in, so a confirmed spawn can date the start. */
  readonly phase: TerminalPhase;

  /** Called with each kill's result, so a refused channel still reaches the notice. */
  readonly onKillOutcome: (outcome: CommandOutcome) => void;
}

/** What the panel may ask the lifecycle to do. */
export interface TerminalLifecycle {
  /**
   * Record that a spawn request left this panel.
   *
   * Called by the reopen path, because the engine's guard starts when the request
   * is received and a confirmation may arrive after the close.
   */
  readonly noteStart: () => void;

  /** End the running process, asking again if the spawn guard would drop the ask. */
  readonly stop: () => void;
}

/**
 * Wire the kill obligations of one panel to its lifetime.
 *
 * @param options the command layer, the terminal, the engine scope, and the phase
 * @returns the two actions the panel calls
 */
export function useTerminalLifecycle(options: TerminalLifecycleOptions): TerminalLifecycle {
  const { send, terminalId, phase } = options;

  const engineScopeRef = useRef(options.engineScope);
  engineScopeRef.current = options.engineScope;

  const onKillOutcomeRef = useRef(options.onKillOutcome);
  onKillOutcomeRef.current = options.onKillOutcome;

  /**
   * When this panel saw its current session start, on the client clock.
   *
   * Set when the spawn is asked for and again when the confirmation arrives (the
   * earlier value wins, because the engine's own start time is no later than the
   * answer it sends). The early write is the conservative side of the guard, and
   * the confirmation covers a session this panel did not ask for itself.
   */
  const startedAtRef = useRef<number | null>(null);

  /** Cancels the second ask a Stop press scheduled, if there is one. */
  const stopRetryRef = useRef<() => void>(() => {});

  const noteStart = useCallback(() => {
    startedAtRef.current = Date.now();
  }, []);

  // A confirmation may also be a frame this panel never asked for locally (a
  // reattached subscription, or a test driving frames straight into the reducer),
  // so the phase dates the start too.
  useEffect(() => {
    if (phase !== "running" || startedAtRef.current !== null) return;

    startedAtRef.current = Date.now();
  }, [phase]);

  // Mount: withdraw the kill a previous instance of this terminal owed. This is
  // what makes a development double-mount and a layout rebuild harmless; a real
  // close has no mount behind it, so its kill stays owed.
  useEffect(() => {
    withdrawDeferredKill(deferredKillKey(terminalId, engineScopeRef.current?.() ?? ""));
  }, [terminalId]);

  // Unmount: the tab closed, so the process is owed a kill. See `deferredKills`
  // for why it waits one turn and why the key carries the engine scope.
  useEffect(
    () => () => {
      // A retry left behind by the Stop button belongs to the session this panel
      // is leaving; the close path below takes over ending it.
      stopRetryRef.current();

      const key = deferredKillKey(terminalId, engineScopeRef.current?.() ?? "");
      let cancelRetry: () => void = () => {};

      const timer = setTimeout(() => {
        cancelRetry = killWithRetry(send, terminalId, startedAtRef.current, undefined, () => {
          deferredKills.delete(key);
        });
      }, 0);

      deferredKills.set(key, () => {
        clearTimeout(timer);
        cancelRetry();
      });
    },
    [send, terminalId],
  );

  const stop = useCallback(() => {
    stopRetryRef.current();
    stopRetryRef.current = killWithRetry(send, terminalId, startedAtRef.current, (outcome) =>
      onKillOutcomeRef.current(outcome),
    );
  }, [send, terminalId]);

  return { noteStart, stop };
}
