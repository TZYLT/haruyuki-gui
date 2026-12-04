/**
 * The desktop shell's maintenance-command composition: the shared verbs over
 * this process's live readings, the claim-only renderer route, and the native
 * question a recompile needs before any cache is cleared.
 *
 * Why the composition lives here
 *   The route module attributes a request to a pane and the shared verbs own the
 *   gates, the send and the settlement, but neither knows a process. The command
 *   dispatcher, the trusted connection, the runtime's advertisement and the
 *   conversation's guard facts are all facts of this process. This module is the
 *   callable seam: the composition root supplies the four readers and the
 *   dialog, and receives the two objects it needs -- the verbs a menu action can
 *   call and one disposer for the teardown.
 *
 * Why every reading is a function, not a value
 *   A home switch, an engine restart, a moved conversation and a reloaded
 *   advertisement all change the answers. The shared verbs fence each run
 *   against whatever is live at that moment, so capturing a reading when this
 *   assembly is built would make every later command run against the state of
 *   the first second of the app. The readers are handed through unchanged, which
 *   also means a throwing reader stays "cannot prove" rather than becoming a
 *   fabricated value.
 *
 * Why the advertisement is supplied rather than watched
 *   The runtime's `supported_commands` list belongs to the connection that sent
 *   it, and it moves when the device frame does. The composition root already
 *   reads it through the store selector the page subscribes to; a second copy
 *   kept here would keep answering after the store had withdrawn the answer at a
 *   connection boundary. So this module asks on every run and never remembers.
 *
 * Why the native question is composed here
 *   The shared verb's `confirm` flag is an API precondition, not an agreement:
 *   only the host can ask a person. This module turns the host's dialog into the
 *   narrow confirmation the route calls, and it names the target in the sentence
 *   so what the reader approves is the conversation the recompile will use. A
 *   build with no dialog registers no confirmation at all, which makes the route
 *   refuse a recompile with a visible sentence and send nothing.
 *
 * What this module deliberately does not do
 *   It imports no `electron`, opens no window, reads no transcript and keeps no
 *   store. It never re-sends an unknown outcome, never clears a "waiting for
 *   recompile" marker itself (the shared rule decides that), and never adds a
 *   message to the conversation: doctor's answer is the injected turn the stream
 *   already draws.
 */

import type {
  AgentCommandInvoker,
  AgentConnection,
  MaintenanceConversationState,
} from "@haruyuki/core";

import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";
import { MAINTENANCE_COMMAND_CHANNEL as SHARED_MAINTENANCE_CHANNEL } from "../../shared/channels/maintenance-command.js";
import {
  createDesktopMaintenanceCommands,
  registerMaintenanceCommandIpc,
  type DesktopMaintenanceCommands,
  type MaintenanceCommandIpcMain,
  type MaintenanceNativeConfirm,
} from "./maintenance-command-ipc.js";

/**
 * The one dialog call this assembly needs.
 *
 * Deliberately one method rather than Electron's `dialog` object: the assembly
 * runs in tests with a fake that answers a number, and a real host passes the
 * module itself because the shape below is a subset of `showMessageBox`.
 */
export interface MaintenanceConfirmDialog {
  /** Show one modal question and answer which button was pressed. */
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

/** The two buttons of the recompile question, in the order they are drawn. */
const RECOMPILE_BUTTONS = ["Cancel", "Recompile"] as const;

/** The button index that agrees to the recompile. */
const RECOMPILE_ACCEPTED = 1;

/**
 * The pair the runtime publishes once a home is active.
 *
 * Structural rather than imported from the draft-home module: this assembly only
 * needs the two fields, and naming them here keeps the seam usable by a test and
 * by whatever process publishes the pair.
 */
export interface PublishedHomeScope {
  /** The opaque home token the draft keys and the command targets carry. */
  readonly home: string;
  /** The activation counter, counted from one. */
  readonly generation: number;
}

/**
 * Turn the published scope into the connection reader the shared verbs fence on.
 *
 * The shared module reads the connection at each fence and treats a throw as "no
 * current connection"; a `null` published pair is exactly that, so it becomes the
 * throw rather than a wildcard. A malformed pair is passed through, where the
 * shared module's own validation refuses it.
 *
 * @param read the process's current scope, or `null` before one is published
 * @returns a reader the maintenance owner accepts
 */
export function createLiveConnection(read: () => PublishedHomeScope | null): () => AgentConnection {
  return () => {
    const scope = read();

    if (scope === null) throw new Error("no engine connection is current");

    return { home: scope.home, generation: scope.generation };
  };
}

/**
 * Turn the host's native dialog into the narrow confirmation the route calls.
 *
 * The question is the host's own text rather than renderer text: a page may ask
 * for a recompile, but it may not write the sentence a person approves. The
 * target is named so the approval and the run are about the same conversation,
 * and cancelling is the default and the escape answer so a stray Enter cannot
 * clear a cache.
 *
 * @param dialog the host's modal surface
 * @returns the confirmation the maintenance route awaits
 */
export function createNativeRecompileConfirm(
  dialog: MaintenanceConfirmDialog,
): MaintenanceNativeConfirm {
  return async (request) => {
    const answer = await dialog.showMessageBox({
      type: "warning",
      title: "Recompile conversation",
      message: `Recompile the conversation in ${request.agentId}?`,
      detail: [
        `Conversation: ${request.conversationId}`,
        "",
        "Recompiling clears this conversation's cached prompt and may cost another model call.",
      ].join("\n"),
      buttons: [...RECOMPILE_BUTTONS],
      defaultId: 0,
      cancelId: 0,
    });

    return answer.response === RECOMPILE_ACCEPTED;
  };
}

/** Everything the assembly needs from the process that owns it. */
export interface MaintenanceCommandAssemblyDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MaintenanceCommandIpcMain;
  /** The live command dispatcher the rest of the shell already sends on. */
  readonly invoke: AgentCommandInvoker;
  /**
   * The trusted connection the window is serving, or `null` when none is.
   *
   * Read at each fence, not captured: a home switch or an engine restart must be
   * observed. A missing pair refuses the run as a stale connection rather than
   * sending on a remembered link.
   */
  readonly connection: () => PublishedHomeScope | null;
  /**
   * The runtime's advertised remote command ids for one agent, or `null`.
   *
   * Supplied from the connection-scoped advertisement the page also reads, so
   * this route and the page cannot offer different commands for one link.
   */
  readonly commandsOf: (agentId: string) => readonly string[] | null;
  /** The busy and waiting-approval facts for one conversation, or `null`. */
  readonly conversation: (
    agentId: string,
    conversationId: string,
  ) => MaintenanceConversationState | null;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /**
   * The host's native confirmation.
   *
   * Absent means this build cannot ask a person: a recompile is then refused
   * with a visible sentence instead of being sent without consent.
   */
  readonly dialog?: MaintenanceConfirmDialog;
  /** Override the route's channel; defaults to the module's own name. */
  readonly channel?: string;
  /** Diagnostic sink; codes and ids only, never a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** What one assembly holds: the verbs, and the way to stop answering. */
export interface MaintenanceCommandAssembly {
  /** The verbs this process reaches, for a menu action or a second surface. */
  readonly commands: DesktopMaintenanceCommands;
  /** Remove the renderer route; idempotent. */
  dispose(): void;
}

/**
 * Build the verbs and register the claim-only route over them.
 *
 * The owner and the route are built together because they are one object to the
 * shell: a menu action and a renderer request must reach the same in-flight
 * table, or the single-flight rule would hold for one surface and not the other.
 *
 * @param deps the dispatcher, the live readings, the claims and the dialog
 * @returns the verbs and the route's disposer
 */
export function createMaintenanceCommandAssembly(
  deps: MaintenanceCommandAssemblyDeps,
): MaintenanceCommandAssembly {
  const commands = createDesktopMaintenanceCommands({
    invoke: deps.invoke,
    connection: createLiveConnection(deps.connection),
    commandsOf: deps.commandsOf,
    conversation: deps.conversation,
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  // Built once from the host's dialog, so a second request cannot use a
  // different question than the first. A build with no dialog leaves the port
  // absent, which the route reports as an unconfirmed recompile with nothing
  // sent.
  const confirm = deps.dialog === undefined ? undefined : createNativeRecompileConfirm(deps.dialog);

  const remove = registerMaintenanceCommandIpc({
    ipc: deps.ipc,
    commands,
    bindings: deps.bindings,
    ledger: deps.ledger,
    // Registered under the allowlist's own name rather than the route's default:
    // the preload admits the page's call under that string, and the two must not
    // be able to drift into two spellings of one channel.
    channel: deps.channel ?? SHARED_MAINTENANCE_CHANNEL,
    ...(confirm === undefined ? {} : { confirm }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  let disposed = false;

  return {
    commands,
    dispose() {
      if (disposed) return;

      disposed = true;
      remove();
    },
  };
}

/** The default channel this assembly registers, for a composition that logs it. */
export const MAINTENANCE_COMMAND_ASSEMBLY_CHANNEL = SHARED_MAINTENANCE_CHANNEL;
