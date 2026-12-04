/**
 * The mod command asks one host has in flight, and how each one settles.
 *
 * Why this is beside the host rather than inside it
 *   The host's class already owns the lifecycle of a child, the correlation of
 *   commands, secrets and the ready waiters. A fourth pending table is the same
 *   idea on a different family, so it is kept as its own small object: the host
 *   supplies one `send` and one budget, and this file owns the timers, the
 *   op check and the three ways an ask ends -- an answer, a timeout, or the pipe
 *   that closed underneath it.
 *
 * Why the op is checked against the ask
 *   A reply echoes the call id and names its operation. The two operations carry
 *   different fields -- a read answers a reading, a run answers an outcome -- so
 *   a reply whose op disagrees with the ask is not that ask's answer even when
 *   the id matches. Settling it would hand a run's outcome to a read, which is a
 *   wrong state rather than a missing one.
 *
 * What this module deliberately does not do
 *   It mints no ids, builds no invokes and knows no catalog. A caller that never
 *   asks leaves it holding one empty map.
 */

import type { ModCommandDeclaration } from "@haruyuki/core";

import type { ModCommandInvoke, ModCommandReply } from "../core/mod-command-messages.js";
import {
  MOD_COMMAND_INVOKE_KIND,
  MOD_COMMAND_REPLY_KIND,
  type ModCommandIpcTarget,
  type ModCommandOp,
} from "../core/mod-command-messages.js";

/** One ask, as the caller builds it: the kind is this family's, not the caller's. */
export type ModCommandAsk =
  | {
      readonly callId: string;
      readonly op: "read";
      readonly target: ModCommandIpcTarget;
    }
  | {
      readonly callId: string;
      readonly op: "run";
      readonly target: ModCommandIpcTarget;
      readonly connection: number;
      readonly declaration: ModCommandDeclaration;
      readonly args: string;
    };

/** Read answers are cheap; a read that waits this long is a broken child. */
export const MOD_COMMAND_READ_TIMEOUT_MS = 10_000;

/** One ask waiting for its addressed reply. */
type PendingModCommand = {
  readonly op: ModCommandOp;
  readonly callId: string;
  readonly resolve: (reply: ModCommandReply) => void;
  readonly timer: NodeJS.Timeout;
};

/** What the tracker needs from the host it is installed on. */
export interface ModCommandTrackerOptions {
  /** Hand one message to the child; `false` when the pipe is gone. */
  readonly send: (message: ModCommandInvoke) => boolean;
  /** Budget for one run; the pipe's own command budget. */
  readonly runTimeoutMs: number;
}

/** The handle the host keeps. */
export interface ModCommandTracker {
  /**
   * Ask the child one question.
   *
   * @param ask the target, operation and payload
   * @returns the child's addressed answer; a failure is an `ok: false` arm
   */
  ask(ask: ModCommandAsk): Promise<ModCommandReply>;
  /**
   * Offer one inbound reply to the ask it names.
   *
   * @param reply the narrowed reply
   * @returns whether it settled an ask this tracker held
   */
  settle(reply: ModCommandReply): boolean;
  /**
   * Settle every ask with one pipe-level reason.
   *
   * @param detail the English sentence the page may show
   */
  fail(detail: string): void;
}

/**
 * Build one host's in-flight mod asks.
 *
 * @param options the send and the run budget
 * @returns the tracker
 */
export function createModCommandTracker(options: ModCommandTrackerOptions): ModCommandTracker {
  const pending = new Map<string, PendingModCommand>();

  return {
    ask(ask: ModCommandAsk): Promise<ModCommandReply> {
      const message: ModCommandInvoke = { kind: MOD_COMMAND_INVOKE_KIND, ...ask };

      const budget = ask.op === "read" ? MOD_COMMAND_READ_TIMEOUT_MS : options.runTimeoutMs;

      return new Promise<ModCommandReply>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(ask.callId);
          resolve({
            kind: MOD_COMMAND_REPLY_KIND,
            callId: ask.callId,
            op: ask.op,
            ok: false,
            reason: `no mod command reply within ${String(budget)} ms`,
          });
        }, budget);

        pending.set(ask.callId, { op: ask.op, callId: ask.callId, resolve, timer });

        if (options.send(message)) return;

        pending.delete(ask.callId);
        clearTimeout(timer);
        resolve({
          kind: MOD_COMMAND_REPLY_KIND,
          callId: ask.callId,
          op: ask.op,
          ok: false,
          reason: "the core child pipe is closed",
        });
      });
    },

    settle(reply: ModCommandReply): boolean {
      const waiting = pending.get(reply.callId);

      if (waiting === undefined || waiting.op !== reply.op) return false;

      pending.delete(reply.callId);
      clearTimeout(waiting.timer);
      waiting.resolve(reply);

      return true;
    },

    fail(detail: string): void {
      for (const [callId, waiting] of pending) {
        pending.delete(callId);
        clearTimeout(waiting.timer);
        waiting.resolve({
          kind: MOD_COMMAND_REPLY_KIND,
          callId: waiting.callId,
          op: waiting.op,
          ok: false,
          reason: detail,
        });
      }
    },
  };
}
