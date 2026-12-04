/**
 * The window's half of the maintenance commands: the bridge route behind them
 * and the declaration they are gated on.
 *
 * Why the channel is named here
 *   The main process owns the handler and the shared adapter owns the verb shape;
 *   the window is the caller. The channel is therefore spelled once, in the
 *   shared channel module, and the bridge allowlist carries the same string. This
 *   module is the only renderer file that hands a maintenance request to it, so
 *   no page module has to know a route name to run `/doctor`.
 *
 * Why the declaration is read here and not in the page
 *   The runtime's advertisement is a fact about the connection behind an agent,
 *   and the pane's supported-command store already follows it for the agent the
 *   pane shows. The page may only say which command the reader typed; whether the
 *   runtime stated that command is the window's reading. Passing the reading in
 *   as a function, rather than a captured list, is what keeps a later frame
 *   visible to a press that has not happened yet.
 *
 * Why no key is composed here
 *   The page files one binding's receipt under one key, whichever family produced
 *   it, and the shared composition helper composes that key from the host's
 *   confirmed binding. A second spelling in this module would file the same
 *   pane's progress under two slots.
 *
 * What this module deliberately does not do
 *   It does not confirm a recompile (the native dialog belongs to the main
 *   process), does not re-send an unknown outcome, and does not decide whether a
 *   command may run: the route re-checks the claim, the connection, the
 *   declaration, the conversation guard and the consent. The declaration passed
 *   here can only turn a request into a visible refusal one step earlier.
 */

import { MAINTENANCE_COMMAND_CHANNEL } from "../shared/channels/maintenance-command.js";
import {
  buildMaintenanceCommandTransport,
  type MaintenanceCommandBinding,
  type MaintenanceCommandDeclaration,
  type MaintenanceCommandPorts,
  type MaintenanceCommandWireRequest,
  type WorkspaceMaintenanceCommandTransport,
} from "./workspace-maintenance-commands.js";

/** The one member of the preload bridge this route uses. */
export interface MaintenanceCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the window supplies to build one pane's maintenance transport. */
export interface WindowMaintenanceCommandInput {
  /** The preload bridge; this module never names another channel. */
  readonly bridge: MaintenanceCommandBridge;
  /** The agent this pane shows; the transport is not built without one. */
  readonly agentId: string;
  /** The conversation this pane shows; the transport is not built without one. */
  readonly conversationId: string;
  /** The engine home the runtime published. */
  readonly home: string;
  /** The activation of that home the window is serving. */
  readonly generation: number;
  /** The pane claim presenting this pane, read at request time. */
  readonly claim: () => string | null;
  /** The agent the window shows now, for the late-answer guard. */
  readonly currentAgentId: () => string | null;
  /** The conversation the window shows now, for the late-answer guard. */
  readonly currentConversationId?: () => string | null;
  /** What the runtime advertises for one agent, from the pane's own reading. */
  readonly readDeclaration: (agentId: string) => MaintenanceCommandDeclaration;
  /** The receipt key the pane already files its commands under. */
  readonly scopeKey?: string;
  /** Diagnostic sink; codes and ids only, never the reader's text. */
  readonly log?: (code: string, detail?: Readonly<Record<string, unknown>>) => void;
}

/**
 * Build the maintenance transport one pane reads.
 *
 * @param input the bridge, the confirmed binding, the claim and the reading
 * @returns the transport over `bridge:control.maintenance.command`
 */
export function buildWindowMaintenanceCommandTransport(
  input: WindowMaintenanceCommandInput,
): WorkspaceMaintenanceCommandTransport {
  const binding: MaintenanceCommandBinding = {
    agentId: input.agentId,
    conversationId: input.conversationId,
    home: input.home,
    generation: input.generation,
  };

  const ports: MaintenanceCommandPorts = {
    invoke: (request: MaintenanceCommandWireRequest) =>
      input.bridge.invoke(MAINTENANCE_COMMAND_CHANNEL, request),
    claim: input.claim,
    currentAgentId: input.currentAgentId,
    ...(input.currentConversationId === undefined
      ? {}
      : { currentConversationId: input.currentConversationId }),
    readDeclaration: input.readDeclaration,
    ...(input.log === undefined ? {} : { log: input.log }),
  };

  return buildMaintenanceCommandTransport({
    binding,
    ports,
    scopeKey:
      input.scopeKey ??
      JSON.stringify([input.home, input.generation, input.agentId, input.conversationId]),
  });
}
