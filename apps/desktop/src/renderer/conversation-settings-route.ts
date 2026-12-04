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
 *   host calls. Nothing here names a channel or a scope rule: the main process
 *   authorises the write exactly as it authorises the page's control, and a
 *   second write path would be a second place for that authorisation to drift.
 *
 * Why the pane's claim travels with the write
 *   The pair above says which conversation this pane draws, but the main process
 *   cannot attribute a pair in a request to one pane of a window: every pane of
 *   one window arrives over the same sender. It authorises a scoped write against
 *   the pair it has actually verified, and its own remembered pair only moves
 *   when a send or a ready transition binds one. A conversation opened from the
 *   native tree, or one re-activated after another tab, can therefore be on
 *   screen before the remembered pair has moved -- the write would be refused as
 *   naming a session the window is not showing even though the pane is. The pane
 *   already holds a verified claim for exactly that moment, so the route presents
 *   that claim: the same record the toolset and maintenance commands present.
 *   The write is still the settings page's verb, the pair and generation are
 *   still the pane's, and the main process still verifies the claim itself.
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
 * Wrap the window's bridge so a settings request can present this pane's claim.
 *
 * Why the token is read when a request is composed
 *   A claim is verified after the pane first renders and is replaced when the
 *   pane re-binds, so a token captured while this object was built would be the
 *   token of the binding before the one on screen. The getter reads the pane's
 *   current token at the moment a settings action builds its envelope, which is
 *   also the moment it reads the pair it stamps.
 *
 * Why a missing token is not turned into a pair
 *   A request with no claim is the request the shell has always sent, and the
 *   main process decides it against the pair it remembers. Substituting the
 *   pane's pair would be the assertion this bridge exists to avoid; the getter
 *   omits the field instead and leaves the decision where it belongs.
 *
 * @param bridge the window's bridge
 * @param claim the pane's claim, read at request time
 * @param agentId the agent this pane shows, or `null` before one is resolved
 * @returns the bridge slice the settings actions use
 */
function withPaneClaim(
  bridge: SettingsActionsBridge,
  claim: () => string | null,
  agentId: string | null,
): SettingsActionsBridge {
  return {
    invoke: (channel, payload) => bridge.invoke(channel, payload),
    on: (channel, listener) => bridge.on(channel, listener),
    get scopeClaim() {
      const token = claim();

      return token === null || agentId === null ? undefined : { token, agentId };
    },
  };
}

/**
 * Read the settings entry this window can offer a conversation command line.
 *
 * @param agentId the agent this pane shows, or `null` before one is resolved
 * @param conversationId the conversation this pane shows, or `null`
 * @param claim the verified claim this pane holds, read at request time
 * @returns the route, or `undefined` when the window has no bridge to a host
 */
export function useConversationSettingsRoute(
  agentId: string | null,
  conversationId: string | null,
  claim: () => string | null,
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

  const actions = useMemo(() => {
    if (bridge === undefined) return undefined;

    return createDesktopSettingsActions(withPaneClaim(bridge, claim, agentId), ignore, ignore);
  }, [agentId, bridge, claim]);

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
