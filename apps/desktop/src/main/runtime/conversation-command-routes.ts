import { dialog, type IpcMain } from "electron";
import { createWorkflowExecutionsReader, type ModCatalog } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import type { CommandLifecycle } from "../command/lifecycle.js";
import {
  createAgentCommandAssembly,
  createPublishedConnection,
  preferencePortOf,
  registerAgentCommandAskIpc,
  type AgentPreferenceStore,
} from "./agent-command-assembly.js";
import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";
import { publishedDraftHome } from "./draft-home-runtime.js";
import { registerFeedbackWiring } from "./feedback-wiring.js";
import { createMaintenanceCommandAssembly } from "./maintenance-command-assembly.js";
import { registerMaintenanceRecordsWiring } from "./maintenance-records-wiring.js";
import { registerModCommandIpc } from "./mod-command-ipc.js";
import type { SettingsActions } from "./settings-actions.js";
import { currentSettingsGeneration } from "./settings-actions-ipc.js";
import { createWorkflowExecutionsSend } from "./workflow-executions-send.js";
import { registerWorkflowRunsIpc } from "./workflow-runs-ipc.js";

interface ConversationCommandRouteOptions {
  readonly ipc: IpcMain;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: SenderLedger;
  readonly command: CommandLifecycle;
  readonly store: SessionStore;
  readonly settings: Pick<SettingsActions, "writeToolset" | "changes">;
  readonly catalog: () => ModCatalog | null;
  readonly commandsOf: (agentId: string) => readonly string[] | null;
  readonly preferences: AgentPreferenceStore | undefined;
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** Install the commands that are available only through a verified conversation pane. */
export function registerConversationCommandRoutes(
  options: ConversationCommandRouteOptions,
): () => void {
  const { ipc, bindings, ledger, command, store, log } = options;
  const routes = { ipc, bindings, ledger, log };
  const invoke: CommandLifecycle["invoke"] = (call) => command.invoke(call);
  const connection = () => (command.engineFacts.ready() ? publishedDraftHome() : null);

  const stopMods = registerModCommandIpc({
    ...routes,
    catalog: options.catalog,
    send: (request) => command.send(request),
    engine: command.engineFacts,
  });

  // The maintenance records route: the pane's background processes, the stop that
  // list enables, and the native question a stop needs before it is sent. It
  // reads the same merged-change hub the settings surface reads, so a forced
  // replay is observed in one order by both.
  const stopRecords = registerMaintenanceRecordsWiring({
    ...routes,
    invoke: (call) => command.invoke(call),
    changes: options.settings.changes,
    live: connection,
    dialog,
  });

  const maintenance = createMaintenanceCommandAssembly({
    ...routes,
    invoke,
    connection,
    commandsOf: options.commandsOf,
    conversation: (agentId, conversationId) => {
      const row = store.select({
        instanceId: "maintenance-command",
        selector: "view.conversationRow",
        params: { agentId, conversationId },
      }).value;

      if (
        typeof row !== "object" ||
        row === null ||
        !("state" in row) ||
        row.state !== "ok" ||
        !("streaming" in row) ||
        typeof row.streaming !== "boolean" ||
        !("approvals" in row) ||
        typeof row.approvals !== "number"
      ) {
        return null;
      }

      return { streaming: row.streaming, pendingApprovals: row.approvals };
    },
    dialog,
  });

  // The workflow-run read: the retained runs of the conversation a pane shows.
  // The route re-resolves the pane's claim and stamps the reading with the pair
  // it verified; the shared read in core owns the capability, the request and the
  // decoding, and this composition supplies only the sender over this process's
  // command client.
  const workflowRuns = createWorkflowExecutionsReader({
    send: createWorkflowExecutionsSend(invoke),
  });
  const stopWorkflowRuns = registerWorkflowRunsIpc({ ...routes, read: workflowRuns });

  // The local feedback report: one file in a documented folder, written here
  // because the renderer may not touch the file system. The route re-checks the
  // pane claim and the binding, exactly as the maintenance verbs do.
  const stopFeedback = registerFeedbackWiring({
    ...routes,
    engine: command.engineFacts,
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  const agent =
    options.preferences === undefined
      ? undefined
      : createAgentCommandAssembly({
          ...routes,
          invoke,
          preferences: preferencePortOf(options.preferences),
          connection: createPublishedConnection(connection),
          writeToolset: async (request) => {
            const generation = currentSettingsGeneration();
            const result = await options.settings.writeToolset(
              { ...request, generation },
              request.scope,
            );
            if (!result.ok) return result;
            if (
              generation !== currentSettingsGeneration() ||
              result.value.generation !== generation
            ) {
              return {
                ok: false,
                failure: { phase: "effect", code: "no-status", detail: null },
              };
            }
            return {
              ok: true,
              value: { ...result.value, generation: request.generation },
            };
          },
        });
  const stopAsk = registerAgentCommandAskIpc({
    ...routes,
    dialog: {
      showMessageBox: (request) =>
        dialog.showMessageBox({ ...request, buttons: [...request.buttons] }),
    },
  });

  return () => {
    stopAsk();
    agent?.dispose();
    maintenance.dispose();
    stopRecords();
    stopMods();
    stopFeedback();
    stopWorkflowRuns();
  };
}
