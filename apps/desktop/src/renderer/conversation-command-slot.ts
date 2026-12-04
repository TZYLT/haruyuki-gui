/**
 * The hook one transport host calls to build its pane's command slot.
 *
 * Why the host keeps one call site
 *   The host already grows every time a command family is wired, and each family
 *   brings its own store, its own binding facts and its own late-answer guard.
 *   Keeping that assembly in a module means the host states the inputs once and
 *   a new family adds a section here rather than another block in a file the
 *   whole shell renders. The file-size budget is the visible symptom; the real
 *   cost is that a reader could no longer see one binding assembled in one place.
 *
 * Why this is a hook and not a plain function
 *   Two of its inputs are stores that must be followed while the pane lives: the
 *   runtime's supported-command reading and the mod declarations. The watch
 *   effect and the derived declaration belong to the same lifetime as the slot,
 *   so they live here and the host does not restate them.
 *
 * What stays in the host
 *   Every fact only the host holds -- the bridge, the pane's pair, the home and
 *   its activation, the claim token, the directory sink -- and the family hooks
 *   whose stores are provided by the window's boundaries. This module never reads
 *   a context of its own. The settings entry is the one section it states itself,
 *   because it is a fact about the window rather than a command family: see
 *   `conversation-settings-route.ts`.
 *
 * What this module deliberately does not do
 *   It builds no IPC route, decides no run and keeps no receipt. It composes the
 *   sections, and the sections answer for the paths they advertise; the main
 *   process re-checks every gate behind them.
 */

import { useEffect, useMemo, useRef } from "react";

import type { ConversationTransport, ReloadCommandResult } from "@haruyuki/ui";

import { buildPaneCommandTransports, type PaneCommandInput } from "./agent-command-pane-wiring.js";
import {
  composePaneCommands,
  sectionOf,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import { useConversationSettingsRoute } from "./conversation-settings-route.js";
import type { ModCommandView } from "./workspace-mod-commands.js";
import type { WorkspaceModCommandWiring } from "./workspace-mod-command-wiring.js";
import {
  supportedDeclarationOf,
  type WorkspaceSupportedCommands,
} from "./workspace-supported-commands.js";

/** What the host supplies to build one pane's command slot. */
export interface PaneCommandSlotInput extends Omit<PaneCommandInput, "maintenanceDeclaration"> {
  /** This pane's reading of the remote commands its runtime advertised. */
  readonly supportedCommands?: WorkspaceSupportedCommands | null | undefined;
  /** The runtime-declared mod commands this pane was given by its boundary. */
  readonly modCommands: WorkspaceModCommandWiring | null;
  /** The projection the mod slot is built from, or `null` before one exists. */
  readonly modCommandView: ModCommandView | null;
  /** The section objects other families contribute, in dispatch order. */
  readonly sections?: readonly (PaneCommandSection | undefined)[];
}

/**
 * Build the `commands` slot one page reads.
 *
 * @param input the window's bridge, the pane's facts, its claim and the sections
 * @returns the transport the page reads, or `undefined` when no family contributes
 */
export function usePaneCommandSlot(input: PaneCommandSlotInput): ConversationTransport["commands"] {
  const { supportedCommands, modCommands, modCommandView, sections, ...pane } = input;
  const { agentId } = input;

  // Follow this pane's agent for the runtime's supported-command reading. A pane
  // that switches agent withdraws the previous answer and asks for the new one,
  // and a closed pane keeps no subscription for an agent nobody shows.
  useEffect(() => {
    if (supportedCommands === null || supportedCommands === undefined) return;

    supportedCommands.watch(agentId);

    return () => {
      supportedCommands.unwatch();
    };
  }, [agentId, supportedCommands]);

  /**
   * The declaration the maintenance half is gated on, read at press time.
   *
   * `undefined` when this window has no such reading: the maintenance half is
   * then not built at all, and the page draws its own "not wired" sentence
   * instead of a refusal naming a list the window never held.
   */
  const maintenanceDeclaration = useMemo(
    () =>
      supportedCommands === null || supportedCommands === undefined
        ? undefined
        : (agent: string) => supportedDeclarationOf(supportedCommands.get(), agent),
    [supportedCommands],
  );

  const base = useMemo(
    () =>
      buildPaneCommandTransports({
        ...pane,
        ...(maintenanceDeclaration === undefined ? {} : { maintenanceDeclaration }),
      }),
    [
      pane.session,
      pane.bridge,
      pane.agentId,
      pane.conversationId,
      pane.home,
      pane.generation,
      pane.claim,
      pane.onDirectory,
      pane.subagents,
      pane.focusToolset,
      maintenanceDeclaration,
    ],
  );

  // The claim is read at press time rather than captured at composition: a
  // re-bind replaces the token this pane presents, and the mod section must hand
  // the route the token it holds when the command is pressed.
  const claimRef = useRef(pane.claim);
  claimRef.current = pane.claim;

  const mods = useMemo<PaneCommandSection | undefined>(() => {
    if (modCommandView === null || modCommands === null) return undefined;

    const words = modCommands.runtimeWords();

    if (words.length === 0) return undefined;

    return {
      supports: (path) => modCommands.supports(path),
      run: (path, args): Promise<ReloadCommandResult> =>
        modCommands.run(path, args, () => claimRef.current()),
      runtimeWords: words,
    };
  }, [modCommandView, modCommands]);

  // The settings entry the command line opens. It is not a command family: it
  // states the page's scope, its generation and the one write `/cd` uses, and the
  // page reads it off the slot when it decides whether a settings command is
  // wired here. The pane's claim travels beside the pair: it is the only thing
  // the main process can attribute to this pane, so the write is authorised for
  // the conversation on screen rather than for the pair the window last
  // remembered.
  const settingsRoute = useConversationSettingsRoute(pane.agentId, pane.conversationId, pane.claim);

  const settings = useMemo<PaneCommandSection | undefined>(
    () => (settingsRoute === undefined ? undefined : { settings: settingsRoute }),
    [settingsRoute],
  );

  return useMemo(
    () =>
      composePaneCommands(
        {
          homeId: pane.home,
          connectionGeneration: pane.generation === null ? null : String(pane.generation),
          agentId: pane.agentId,
          conversationId: pane.conversationId,
        },
        sectionOf(base),
        mods,
        settings,
        ...(sections ?? []),
      ),
    [pane.home, pane.generation, pane.agentId, pane.conversationId, base, mods, settings, sections],
  );
}
