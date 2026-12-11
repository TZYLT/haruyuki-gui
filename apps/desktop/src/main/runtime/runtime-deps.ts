/**
 * Everything the composition root has to provide the runtime layer with.
 *
 * Split out of `shell.ts` so the controller's own file is about behaviour: this
 * interface is the contract between `main.ts` and the runtime, and it changes
 * when the composition root can supply something new, which is a different
 * occasion from a change to how a start is published.
 *
 * No Electron call is made here and nothing in this module executes: every field
 * is a value the caller already owns, which is what keeps the controller
 * testable without a launched shell.
 */

import type { BrowserWindow, IpcMain } from "electron";

import type { CrashRecord } from "../crash/records.js";
import type { EngineHost } from "../supervision/engine-host.js";
import type { SupervisionLog } from "../supervision/errors.js";
import type { QuitSupervisor } from "../supervision/quit.js";
import type { ConversationCommandInvoker } from "./conversation.js";
import type { ConversationPair } from "./conversation-start.js";
import type { PageIpcDeps } from "./page-ipc.js";
import type { HomeConflictHost } from "./home-conflict-wiring.js";

/** Everything `main.ts` has to provide; no Electron reads inside the caller. */
export interface RuntimeShellDeps {
  readonly window: BrowserWindow;
  readonly ipcMain: IpcMain;
  readonly userData: string;
  readonly appVersion: string;
  readonly appPath: string;
  /** `__dirname` of the built main bundle; used for the dev layout only. */
  readonly here: string;
  readonly logsDir: string;
  readonly onLog: SupervisionLog;
  readonly onCrash: (record: CrashRecord) => void;
  readonly quitSupervisor: QuitSupervisor | null;
  readonly onHost: (host: EngineHost | null) => void;
  /**
   * The command path, for the pair the shell shows.
   *
   * The runtime has to ask the engine which agent and conversation to read, and the
   * command service is the one client that may: it owns the one channel pool per
   * engine, so a second client here would be a second socket for the same agent.
   * Absent means the composition root supplied none, and the runtime records "no
   * conversation" rather than waiting for a client it will never get.
   */
  readonly commands?: ConversationCommandInvoker;
  /**
   * Told when an approval answer has been delivered, so the waiting row is
   * resolved.
   *
   * Absent while the composition root supplied no session: the answer is still
   * sent, and only the local bookkeeping is skipped.
   */
  readonly resolveApproval?: (requestId: string, approved: boolean) => boolean;
  /** Whether an agent still needs its first verified settings bind. */
  readonly isAgentPending?: (agentId: string) => Promise<boolean>;
  /**
   * The first-conversation hand-off a normal entry's new conversation needs.
   *
   * Absent means the composition root assembled no settings surface, and a
   * creation keeps the behavior it had before this seam existed.
   */
  readonly initializeConversation?: PageIpcDeps["initializeConversation"];
  /**
   * Told the moment a send has bound a runtime.
   *
   * The live content path needs the conversation id before the first frame of the
   * answer arrives, and it reads it from a cell the composition root owns. Waiting
   * for the first frame would be waiting for the thing this callback exists to
   * make possible, so the pair is published on the bind rather than on the send.
   *
   * Absent means no live path was assembled, and the pair stays inside the
   * runtime.
   */
  readonly onConversation?: (pair: ConversationPair) => void;
  /**
   * The draft verbs, from the layout channel that already owns the store.
   *
   * Absent means the composition root assembled no layout, and a page that asks
   * for its draft gets the refusal shape rather than a missing handler.
   */
  readonly drafts?: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
  };
  /**
   * The conflict surface, when a test drives it instead of the real dialogs.
   *
   * Absent in production: the controller builds it over the window's own dialog
   * and IPC registry, so the composition root passes no extra field and the
   * entry point does not have to know a takeover exists.
   */
  readonly homeConflict?: HomeConflictHost;
}
