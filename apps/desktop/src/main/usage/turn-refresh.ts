/**
 * The usage read after one turn ends, and the follow-up that closes its race.
 *
 * ## Why one read per turn is not enough
 *
 * The engine writes the turn's ledger row at roughly the same instant it
 * publishes the `turn.finished` frame this shell reacts to. A read issued on
 * that edge can therefore reach the engine before the row is there and hold the
 * previous aggregate, while a read a moment later returns the new one -- which
 * is exactly what a manual refresh was observed to do. Nothing later asks
 * again: the page has no way to request a read at that moment, and the store is
 * deliberately not a poll.
 *
 * ## Why a grace and not a poll
 *
 * One follow-up read after a short grace is the smallest thing that makes the
 * two writes agree, and it costs one request per turn rather than a timer that
 * keeps asking. A turn that ends while the previous follow-up is still pending
 * replaces it instead of stacking a second one: the later turn-end read is the
 * newer statement, and two timers could only ask the same question twice.
 */

/** How long the engine is given to file the row before the follow-up read. */
export const TURN_END_REFRESH_GRACE_MS = 1000;

/** What the scheduler needs from the shell. */
export interface TurnEndRefreshOptions {
  /** Read one agent's aggregate; the shell's held contact, or a no-op promise. */
  readonly refresh: (agentId: string) => Promise<unknown>;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The scheduler the composition root calls on a turn-end edge. */
export interface TurnEndRefresh {
  /** Read now, then once more after the grace. Replaces a pending follow-up. */
  afterTurn(agentId: string): void;
  /** Drop every pending follow-up; the scheduler is inert afterwards. */
  dispose(): void;
}

/**
 * Build the turn-end usage scheduler.
 *
 * @param options the read to perform and the diagnostic sink
 * @returns the scheduler, to be called on the change consumer's turn-end edge
 */
export function createTurnEndRefresh(options: TurnEndRefreshOptions): TurnEndRefresh {
  const log = options.log ?? ((): void => undefined);

  /** One pending follow-up per agent: a second turn end replaces it. */
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  let disposed = false;

  /** Perform one read, reducing any failure to a diagnostic line. */
  function read(agentId: string): void {
    try {
      void options.refresh(agentId).catch((error: unknown) => {
        log("usage.turn-refresh.failed", {
          agentId,
          detail: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error: unknown) {
      // The read is a side effect of a frame that has already been delivered: a
      // shell whose contact throws must not turn the frame into a failure.
      log("usage.turn-refresh.threw", {
        agentId,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Drop one agent's pending follow-up, if it has one. */
  function cancel(agentId: string): void {
    const timer = pending.get(agentId);

    if (timer === undefined) return;

    clearTimeout(timer);
    pending.delete(agentId);
  }

  return {
    afterTurn(agentId) {
      if (disposed) return;

      read(agentId);
      cancel(agentId);

      const timer = setTimeout(() => {
        pending.delete(agentId);

        if (disposed) return;

        read(agentId);
      }, TURN_END_REFRESH_GRACE_MS);

      // A follow-up that is still waiting must not keep the app alive on quit.
      timer.unref?.();
      pending.set(agentId, timer);
    },

    dispose() {
      if (disposed) return;

      disposed = true;

      for (const timer of pending.values()) clearTimeout(timer);

      pending.clear();
    },
  };
}
