/**
 * The settings entries a conversation's own command line can reach.
 *
 * Why the settings page is not a parent here
 *   The settings page is a sibling of the conversation in both shells: its verbs
 *   are injected into its own subtree, so a conversation page reads no provider
 *   and cannot answer `/config secret`, `/config experiments`, `/compact config`
 *   or `/cd` from one. The host states the same facts on the command transport it
 *   already hands the page -- its pair, its generation, the routes the settings
 *   page draws and the one working-directory write -- and this hook reads them.
 *
 * Why both sources are read
 *   When the settings page is the thing hosting the commands, its injection is
 *   the live pair the page verifies, and that path keeps working unchanged. The
 *   route is what a shell that mounts no provider above the conversation can
 *   state. Either source must name this pane's pair before a scoped write uses
 *   it; the experiment switchboard is the one entry that is device-wide rather
 *   than the pair's.
 *
 * What this module deliberately does not do
 *   It writes nothing itself: the one verb it adds is the settings page's own
 *   `writeCwd`, passed through, so `/cd` has one authorisation path and not a
 *   second one the main process would have to learn.
 */

import { useMemo } from "react";

import type {
  ConversationCommandTransport,
  ConversationSettingsRoute,
} from "../conversation-transport.js";
import { normalizeGeneration } from "../settings/contract.js";
import { useOptionalSettingsPageInjection } from "../settings/provider.js";
import type { SettingsSectionId } from "../settings/settings-layout.js";

/** One `/cd` write: the settings verb, the pair and the generation it stamps. */
interface CwdWrite {
  readonly writeCwd: NonNullable<ConversationSettingsRoute["writeCwd"]>;
  readonly scope: { readonly agentId: string; readonly conversationId: string };
  readonly generation: number;
}

/**
 * Resolve settings entries from the host's route or the settings page's injection.
 *
 * The route on the transport is the host's own answer, so it is preferred: the
 * settings page is a sibling of the conversation and its provider is not above
 * every page in every shell, while the transport always is. The injection is
 * still read, because when the settings page itself hosts the commands it is the
 * live pair the page verifies; either source must name this conversation before a
 * scoped write may use it.
 *
 * @param commands the host's transport, whose `settings` route states what can open
 * @param agentId the agent this page shows
 * @param conversationId the conversation this page shows
 * @returns the section map and a transport that also answers the one settings write
 */
export function useConversationSettingsCommands(
  commands: ConversationCommandTransport | undefined,
  agentId: string | null,
  conversationId: string | null,
) {
  const settings = useOptionalSettingsPageInjection();
  const route = commands?.settings;
  const injectedScope = settings?.scope;
  const routeScope = route?.scope ?? null;
  const injectedSameScope =
    injectedScope?.agentId === agentId && injectedScope?.conversationId === conversationId;
  const routeSameScope =
    routeScope !== null &&
    routeScope.agentId === agentId &&
    routeScope.conversationId === conversationId;
  const secrets =
    (injectedSameScope && settings?.actions.secrets !== undefined) === true ||
    (routeSameScope && route?.sections.secrets === true);
  // The experiment switchboard is device-wide rather than scoped to a session, so
  // its availability is the host's capability and not this pane's pair.
  const experiments =
    settings?.actions.experiments !== undefined || route?.sections.experiments === true;
  const compaction =
    (injectedSameScope &&
      settings?.compactionScope !== undefined &&
      settings.actions.compaction !== undefined) === true ||
    (routeSameScope && route?.sections.compaction === true);

  const cwdWrite = useMemo<CwdWrite | null>(() => {
    if (
      routeSameScope &&
      route !== undefined &&
      route.scope !== null &&
      route.writeCwd !== undefined
    ) {
      return {
        writeCwd: route.writeCwd,
        scope: route.scope,
        generation: normalizeGeneration(route.generation),
      };
    }

    if (injectedSameScope && settings !== null && injectedScope !== undefined) {
      return {
        writeCwd: settings.actions.main.writeCwd,
        scope: injectedScope,
        generation: normalizeGeneration(settings.generation),
      };
    }

    return null;
  }, [injectedSameScope, injectedScope, route, routeSameScope, settings]);

  const sectionFor = useMemo(
    () =>
      (path: string): SettingsSectionId | undefined => {
        if (path === "config connect") return "providers";
        if (path === "config secret" && secrets) return "secrets";
        if (path === "config experiments" && experiments) return "experiments";
        if (path === "compact config" && compaction) return "compaction";
        return undefined;
      },
    [compaction, experiments, secrets],
  );

  const transport = useMemo<ConversationCommandTransport | undefined>(() => {
    if (commands === undefined || cwdWrite === null) return commands;
    return {
      ...commands,
      supports: (path) => path === "cd" || commands.supports(path),
      async run(path, args) {
        if (path !== "cd") return commands.run(path, args);
        const result = await cwdWrite.writeCwd({
          scope: cwdWrite.scope,
          generation: cwdWrite.generation,
          cwd: args,
        });
        if (!result.ok) {
          return result.failure.phase === "effect"
            ? { kind: "unknown" }
            : { kind: "refused", reason: result.failure.detail };
        }
        return result.value.cwd === null
          ? { kind: "unknown" }
          : { kind: "completed", output: result.value.cwd };
      },
    };
  }, [commands, cwdWrite]);

  return { sectionFor, transport };
}

/** Keep a value pasted into a secret command out of shared and on-disk drafts. */
export function stripConversationSecretValue(draft: string): string {
  const match = /^(\s*\/(?:config\s+secret|secret)\s+set\s+[^\s=]+)(?:\s+|=)/i.exec(draft);
  return match?.[1] ?? draft;
}
