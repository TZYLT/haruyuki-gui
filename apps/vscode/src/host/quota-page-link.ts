/**
 * The context page's own direction: the plan quota and the memory statistics.
 *
 * ## Why one direction for two families
 *
 * Both questions belong to the same page and the same document, and the page
 * link dispatches by ownership: one object that answers "is this message mine"
 * keeps the link's receive path to one call. The two families stay separate
 * inside - a quota ask never reads memory and a memory ask never reads usage -
 * because they have different scopes (the account versus one agent) and
 * different request ids.
 *
 * ## Why the page link builds nothing else
 *
 * The context page's pressure, cost and pending readings do not cross this host's
 * message bus: the first two arrive as frames from the child, and the pending
 * report has its own document family. This direction therefore owns exactly the
 * two routes that need the command client and have no frame channel of their own.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createMemfsStats, type MemfsStats } from "./memfs-stats.js";
import { createQuotaChannel, type QuotaChannel } from "./quota-channel.js";

/** What this document's context-page direction needs. */
export interface QuotaPageLinkDeps {
  /** Post one message into this document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The pair the host confirmed for this document, or `null` before one. */
  readonly binding: () => { readonly agentId: string; readonly conversationId: string } | null;
  /** The clock, for the memory statistics' recent window. */
  readonly now?: () => number;
  /** Diagnostic sink: codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The context page's direction, as the page link drives it. */
export interface QuotaPageLink {
  /** Offer one inbound document message to whichever family owns it. */
  receive(raw: unknown): void;
  /** Release both families. Idempotent. */
  dispose(): void;
}

/**
 * Build the context page's direction for one document.
 *
 * @param deps the poster, the command route and the confirmed pair
 * @returns the direction the page link dispatches to
 */
export function createQuotaPageLink(deps: QuotaPageLinkDeps): QuotaPageLink {
  const quota: QuotaChannel = createQuotaChannel({
    invoke: deps.invoke,
    post: deps.post,
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  const memfs: MemfsStats = createMemfsStats({
    invoke: deps.invoke,
    binding: deps.binding,
    post: deps.post,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  return {
    receive(raw: unknown): void {
      if (quota.receive(raw)) return;

      memfs.receive(raw);
    },

    dispose(): void {
      quota.dispose();
      memfs.dispose();
    },
  };
}
