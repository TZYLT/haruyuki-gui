/**
 * The plan-quota section's read, answered by the desktop's main process.
 *
 * ## Why the main process asks
 *
 * The engine connection lives here, and the reader that turns its answer into a
 * snapshot is the core's own (`createChatGPTUsageReader`) - it owns the target
 * validation, the bounds, the refusal classification and the rule that a withheld
 * percentage stays withheld. This module contributes only the route: one channel,
 * an untrusted request, and the reply the renderer's bridge carries.
 *
 * ## Why the answer is the reader's shape, not the page's state
 *
 * The page's four states are decided by `quotaStateOfFailure`, which is the
 * page's own rule and available only in the renderer. Re-deciding it here would
 * put one classification in two processes, and the two would drift until a
 * refusal was worded differently depending on whether it crossed a frame or a
 * channel. The main process therefore forwards the setthat the reader produced:
 * a reading, or a classified failure with the engine's own sentence.
 *
 * ## Why the capability never appears here
 *
 * The request body is built by the core reader, so this file sends a capability
 * it never names. That is the same rule every page-facing route follows: adding
 * a capability must not require a shell change, and a shell that wrote the wire
 * name down would be the place a rename broke.
 *
 * ## Why the target is not the caller's
 *
 * The plan usage read has two provider stores, and the desktop is connected to
 * one engine whose store is the local one. Letting a renderer name the target
 * would let one pane read an account the window is not showing, so the route
 * states `local` once and forwards only the refresh flag.
 */

import {
  createChatGPTUsageReader,
  type ChatGPTUsageReadRequest,
  type ChatGPTUsageSettled,
} from "@haruyuki/core";

import {
  QUOTA_CHANNELS,
  readQuotaReadRequest,
  type QuotaReadReply,
} from "../../shared/channels/quota.js";
import { callOf, resultOf } from "../services/command-port.js";
import type { ConversationCommandInvoker } from "./conversation.js";

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface QuotaIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the registrar takes. */
export interface QuotaIpcDeps {
  readonly ipc: QuotaIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: ConversationCommandInvoker | undefined;
}

/** The provider store the desktop reads. Never the caller's choice. */
const DESKTOP_USAGE_TARGET = "local" as const;

/** The sentence a request that named an unusable body is answered with. */
const BAD_REQUEST = "The quota read needs a request whose forceRefresh is a boolean.";

/**
 * Answer one read.
 *
 * A missing command client is "no route", not a failure: nothing was asked and
 * nothing about the account is known, and the page's treatment for that is to
 * draw nothing. A body this build cannot read is a caller bug and is answered as
 * a classified request failure rather than as a route that does not exist.
 *
 * @param invoke the command client, or `undefined` when the shell has none yet
 * @param request the narrowed request
 * @returns the reading, the classified failure, or the news that no route exists
 */
export async function readQuota(
  invoke: ConversationCommandInvoker | undefined,
  request: ChatGPTUsageReadRequest,
): Promise<QuotaReadReply> {
  if (invoke === undefined) return { ok: false, kind: "no-route" };

  const reader = createChatGPTUsageReader({
    send: async (sent) => resultOf(await invoke(callOf(sent))),
  });

  const settled: ChatGPTUsageSettled = await reader.read(request);

  return settled.ok
    ? { ok: true, reading: settled.value }
    : { ok: false, kind: "failure", failure: settled.failure };
}

/**
 * Register the quota channel.
 *
 * Registered beside the other command-backed routes because it answers from the
 * same provider - the command client the runtime already holds, which exists
 * before the engine answers a single call. A request that arrives while the
 * engine is still starting therefore comes back as a classified failure the page
 * can show, not as a missing handler.
 *
 * @param deps the IPC registry and the command client
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerQuotaIpc(deps: QuotaIpcDeps): () => void {
  deps.ipc.handle(QUOTA_CHANNELS.read, async (_event, raw) => {
    const request = readQuotaReadRequest(raw);

    if (request === null) {
      return {
        ok: false,
        kind: "failure",
        failure: { code: "invalid-request", message: BAD_REQUEST },
      } satisfies QuotaReadReply;
    }

    return readQuota(deps.invoke, {
      target: DESKTOP_USAGE_TARGET,
      ...(request.forceRefresh === undefined ? {} : { forceRefresh: request.forceRefresh }),
    });
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(QUOTA_CHANNELS.read);
  };
}
