/**
 * The settings entry a VS Code conversation document can offer its command line.
 *
 * Why the document needs one at all
 *   The settings page mounts its own provider inside its own document, so a
 *   conversation document is its sibling rather than its child: it reads no
 *   settings verbs. `/config secret`, `/config experiments` and `/compact config`
 *   only open the page at a route, so all three need is the statement that this
 *   build draws that route -- and then the page's own document mounts with the
 *   providers it already has.
 *
 * Why the pair and the generation are stated
 *   The panel host resolved which agent owns the conversation on screen. The pair
 *   is that host's fact, not this document's, and the generation on the route is
 *   the one a settings write is fenced with: while the host has stated a live
 *   context, its generation is the one every write is stamped with, and before
 *   that it is the generation the panel's advertisement carried. A route without
 *   a pair states no scope rather than a guessed one.
 *
 * Why there is a working-directory write here
 *   `/cd` needs the settings page's own write verb. A conversation document never
 *   mounts the page's bridge, so the host answers the same settings family for a
 *   conversation document too (see the host's conversation settings link). This
 *   module states the write only after the host has stated this pane's live
 *   context, and it reuses that host's `writeCwd` action unchanged: one write
 *   path, the page's own pair/generation fence, and the engine's own read-back.
 *   A route with no live context keeps saying only that this build draws the
 *   page, because a write posted before the host is bound could not be kept.
 */

import { useMemo } from "react";

import type { ConversationSettingsRoute } from "@haruyuki/ui";

import { useConversationSettingsWrite } from "./conversation-settings-write.js";

/**
 * The routes this shell's settings page always draws.
 *
 * The page's own action groups are the gate: this host supplies the secrets, the
 * experiment switchboard and the compaction verbs unconditionally, so all three
 * routes are in the layout. A group the host stopped supplying would have to
 * change this constant with it, which is why it is stated once, here, rather than
 * inferred from a message this document cannot read.
 */
const SETTINGS_SECTIONS = {
  secrets: true,
  experiments: true,
  compaction: true,
} as const;

/**
 * Read the settings entry this document can offer its command line.
 *
 * @param agentId the agent the panel host resolved, or `null` before it does
 * @param conversationId the conversation the panel host resolved, or `null`
 * @param generation the generation the panel's advertisement carried
 * @returns the route; always present, because this build always registers the page
 */
export function useConversationSettingsRoute(
  agentId: string | null,
  conversationId: string | null,
  generation: number,
): ConversationSettingsRoute {
  const settings = useConversationSettingsWrite(agentId !== null && conversationId !== null);
  const live = settings?.context ?? null;
  // A write may only be offered for the pair the host itself stated: another
  // pane's context is the old pane's fact, and an unbound one is no target yet.
  const sameScope =
    live !== null &&
    live.scope !== null &&
    live.scope.agentId === agentId &&
    live.scope.conversationId === conversationId;

  return useMemo(
    () => ({
      scope: agentId === null || conversationId === null ? null : { agentId, conversationId },
      generation: live === null ? generation : live.generation,
      sections: SETTINGS_SECTIONS,
      ...(sameScope && settings !== null ? { writeCwd: settings.writeCwd } : {}),
    }),
    [agentId, conversationId, generation, live, sameScope, settings],
  );
}
