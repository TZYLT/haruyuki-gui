/**
 * The desktop's composition of the maintenance records route.
 *
 * Why this module exists
 *   The route owns attribution and classification, but it needs three things only
 *   this process has: the live command dispatcher, the merged change stream the
 *   forced replay arrives on, and a native dialog that can ask a person before a
 *   process is ended. This module is that seam. `main/runtime/conversation-command
 *   -routes.ts` names one registration and stays within its size budget, and a
 *   test replaces every port with a fake.
 *
 * Why the change stream is the settings hub's own
 *   This process forwards every merged change to one hub, and every surface that
 *   needs to observe frames reads that hub rather than subscribing to the command
 *   service a second time. A second subscription would be a second order of the
 *   same frames, which is exactly the drift the hub exists to prevent. The hub is
 *   handed in as a value, so a test drives it through a plain callback set.
 *
 * Why the confirmation is composed here
 *   The shared stop action states what it wants approved; only the host can ask.
 *   The sentence names the process id, the agent and the conversation it belongs
 *   to, and what the process is - a shell command, a monitor, a workflow run or a
 *   subagent task - so what a person approves is the row the engine just reported
 *   rather than a value the page remembered. A build without a dialog registers no
 *   confirmation at all, and the route then refuses a stop with a visible
 *   sentence and sends nothing.
 *
 * What this module deliberately does not do
 *   It imports no `electron` value: a test loads it in a plain Node process and
 *   passes a dialog-shaped fake. It keeps no list, no row and no state between
 *   requests, and it never re-sends a stop whose answer was lost.
 */

import type { BackgroundChangeStream, BackgroundProcessEnding, CommandReply } from "@haruyuki/core";

import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";
import {
  registerMaintenanceRecordsIpc,
  type MaintenanceRecordsConnection,
  type MaintenanceRecordsIpcMain,
} from "./maintenance-records-ipc.js";

/**
 * The one dialog call this assembly needs.
 *
 * Deliberately one method rather than Electron's `dialog` object: the assembly
 * runs in tests with a fake that answers a number, and a real host passes the
 * module itself because the shape below is a subset of `showMessageBox`.
 */
export interface MaintenanceRecordsDialog {
  showMessageBox(options: {
    readonly type: "warning";
    readonly title: string;
    readonly message: string;
    readonly detail: string;
    readonly buttons: string[];
    readonly defaultId: number;
    readonly cancelId: number;
  }): Promise<{ readonly response: number }>;
}

/** The two buttons of the stop question, in the order they are drawn. */
const STOP_BUTTONS = ["Cancel", "Stop"] as const;

/** The button index that agrees to the stop. */
const STOP_ACCEPTED = 1;

/** What the route needs from the process that owns it. */
export interface MaintenanceRecordsWiringDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MaintenanceRecordsIpcMain;
  /** The claims this process has verified. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /** Invoke one command on the live engine. */
  readonly invoke: (call: unknown) => Promise<CommandReply>;
  /** The merged change stream a forced replay arrives on. */
  readonly changes: BackgroundChangeStream;
  /** The connection this window is serving, or `null` before one is live. */
  readonly live: () => MaintenanceRecordsConnection | null;
  /** The host's native dialog, when this build has one. */
  readonly dialog?: MaintenanceRecordsDialog;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Describe one process for the confirmation sentence.
 *
 * @param ending what the row reported
 * @returns one English phrase naming the process
 */
function describeEnding(ending: BackgroundProcessEnding): string {
  if (ending.kind === "shell-command") return `a shell command (${ending.command})`;
  if (ending.kind === "monitor") return `a background monitor (${ending.description})`;
  if (ending.kind === "workflow") return `a workflow run (${ending.description})`;

  return `a ${ending.taskType} task (${ending.description})`;
}

/**
 * Build the native confirmation over one dialog.
 *
 * @param dialog the host's dialog
 * @returns the confirmation the route calls
 */
function confirmOf(dialog: MaintenanceRecordsDialog) {
  return async (request: {
    readonly agentId: string;
    readonly conversationId: string;
    readonly processId: string;
    readonly ending: BackgroundProcessEnding;
  }): Promise<boolean> => {
    const answer = await dialog.showMessageBox({
      type: "warning",
      title: `Stop ${request.processId}?`,
      message: `Stop background process ${request.processId}?`,
      detail: `Agent ${request.agentId}, conversation ${request.conversationId}. The process is ${describeEnding(
        request.ending,
      )}. Stopping it ends that process.`,
      buttons: [...STOP_BUTTONS],
      defaultId: 0,
      cancelId: 0,
    });

    return answer.response === STOP_ACCEPTED;
  };
}

/**
 * Register the maintenance records route over this process's facts.
 *
 * @param deps the ipc pair, the claim readers, the sender, the stream and the dialog
 * @returns the function that removes the handler
 */
export function registerMaintenanceRecordsWiring(deps: MaintenanceRecordsWiringDeps): () => void {
  const { dialog } = deps;

  return registerMaintenanceRecordsIpc({
    ipc: deps.ipc,
    bindings: deps.bindings,
    ledger: deps.ledger,
    send: (call) => deps.invoke(call),
    changes: deps.changes,
    live: deps.live,
    ...(dialog === undefined ? {} : { confirm: confirmOf(dialog) }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
}
