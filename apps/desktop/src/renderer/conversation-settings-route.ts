/**
 * The settings entry a desktop conversation pane can offer its own command line.
 *
 * Why this exists beside the settings page host
 *   The settings page is one tab among several, and the provider that gives it
 *   its verbs is mounted around the frame so that tab can read them. A
 *   conversation command is a different path into the same page: `/config
 *   secret`, `/config experiments` and `/compact config` only open the page at a
 *   section, and `/cd` needs the page's working-directory write. Until now those
 *   commands could only answer when the settings page's own scope was resolved,
 *   which is a property of that tab. This module states the same facts on the
 *   transport every conversation pane already receives, so the command line does
 *   not depend on the other tab being mounted.
 *
 * Why it reuses the settings actions
 *   The write is the settings page's own verb, built by the same factory the page
 *   host calls. Nothing here names a channel, a claim or a scope rule: the main
 *   process authorises the write exactly as it authorises the page's control, and
 *   a second write path would be a second place for that authorisation to drift.
 *
 * Why the pair is the pane's
 *   The composition root resolved which agent owns the conversation this pane
 *   draws. That pair is a host fact, and it is the pair the page will show; the
 *   generation beside it is the main process's own reconnect boundary, read from
 *   the settings context channel so this side never counts one itself.
 *
 * Why a section is offered without a scope
 *   The flags say which routes this shell's settings page draws, not which values
 *   it has for them: a route whose body waits for a pair is still a route, and the
 *   page's own copy says what it is waiting for. Stating the pair only when this
 *   pane has one is what keeps a scoped write from being sent for a conversation
 *   this pane cannot name.
 */

import { useEffect, useMemo, useState } from "react";

import type { ConversationSettingsRoute } from "@haruyuki/ui";

import {
  createDesktopSettingsActions,
  readSettingsContext,
  subscribeSettingsGeneration,
  type SettingsActionsBridge,
} from "./settings-actions.js";

/** Ignore a bind request: this side only carries the page's existing verbs. */
function ignore(): void {
  return undefined;
}

/**
 * The preload's surface, read when the hook runs rather than when this module is
 * imported.
 *
 * `./boot.js` is the window's boot sequence: importing it reads the document,
 * finds the mount root and applies the theme. This module sits in the command
 * slot's import graph, which tests and the page load without a window, so it
 * reads the one member it needs at call time -- the same rule the crash page and
 * the diagnostics panel follow for a preload that may have failed to load.
 *
 * @returns the bridge, or `undefined` when no preload installed one
 */
function windowBridge(): SettingsActionsBridge | undefined {
  return typeof window === "undefined" ? undefined : window.haruyuki;
}

/**
 * Read the settings entry this window can offer a conversation command line.
 *
 * @param agentId the agent this pane shows, or `null` before one is resolved
 * @param conversationId the conversation this pane shows, or `null`
 * @returns the route, or `undefined` when the window has no bridge to a host
 */
export function useConversationSettingsRoute(
  agentId: string | null,
  conversationId: string | null,
): ConversationSettingsRoute | undefined {
  const bridge = windowBridge();
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (bridge === undefined) return;

    let live = true;

    void readSettingsContext(bridge).then((context) => {
      if (live) setGeneration((current) => Math.max(current, context.generation));
    });

    const unsubscribe = subscribeSettingsGeneration(bridge, (next) => {
      setGeneration((current) => Math.max(current, next));
    });

    return () => {
      live = false;
      unsubscribe();
    };
  }, [bridge]);

  const actions = useMemo(
    () => (bridge === undefined ? undefined : createDesktopSettingsActions(bridge, ignore, ignore)),
    [bridge],
  );

  return useMemo(() => {
    if (actions === undefined) return undefined;

    return {
      scope: agentId === null || conversationId === null ? null : { agentId, conversationId },
      generation,
      sections: {
        secrets: actions.secrets !== undefined,
        experiments: actions.experiments !== undefined,
        compaction: actions.compaction !== undefined,
      },
      writeCwd: actions.main.writeCwd,
    };
  }, [actions, agentId, conversationId, generation]);
}
