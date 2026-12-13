/**
 * Every IPC route this shell registers, in the order the lifecycle requires.
 *
 * The routes are not one family: claims, usage, settings, context, conversation
 * writes and the pending-prefix report are each answered by a different piece,
 * and three of them are registered after the command lifecycle because the
 * authorisation hook the lifecycle owns is what reads their claims. Keeping the
 * registrations in one file means that order is read top to bottom instead of
 * being spread across the composition root.
 *
 * The disposers are filed into the cells the lifecycle's teardown reads, so the
 * routes registered after it are still released by it.
 */

import { BrowserWindow, type IpcMain } from "electron";

import { registerConversationCommandRoutes } from "../runtime/conversation-command-routes.js";
import type { AgentPreferenceStore } from "../runtime/agent-command-assembly.js";
import { createCompactionSettingsActions } from "../runtime/compaction-settings-ipc.js";
import { publishedDraftHome } from "../runtime/draft-home-runtime.js";
import { currentShellConversation, rememberShellConversation } from "../runtime/conversation.js";
import {
  createSettingsActions,
  noticePathFor,
  pendingAgentsPathFor,
  type SettingsActions,
} from "../runtime/settings-actions.js";
import { createAgentPendingProbe, createPendingAgents } from "../runtime/settings-pending.js";
import {
  currentSettingsGeneration,
  registerSettingsActionsIpc,
} from "../runtime/settings-actions-ipc.js";
import { registerConversationBindIpc } from "../runtime/page-channels.js";
import { registerContextLimitIpc } from "../runtime/context-limit-action.js";
import { registerConversationWriteIpc } from "../runtime/conversation-write-ipc.js";
import { registerConversationModelIpc } from "../runtime/conversation-model-action.js";
import { registerContextPendingIpc } from "../runtime/context-pending.js";
import { registerMessageSearchWiring } from "../runtime/message-search-wiring.js";
import { registerMemoryTopicWiring } from "../runtime/memory-topic-wiring.js";
import { registerUsageIpc } from "../usage/ipc.js";
import { registerQuotaIpc } from "../runtime/quota-ipc.js";
import { registerQueueRemoveIpc } from "../runtime/queue-remove-ipc.js";
import { registerWorkspaceTreeIpc } from "../runtime/workspace-tree-ipc.js";
import { USAGE_CHANNELS } from "../../shared/bridge.js";
import type { ShellCommandPath } from "./lifecycle.js";
import type { ChannelDisposers } from "./disposers.js";
import type { LogSink } from "./context-writes.js";
import type { ShellSessionAssembly } from "./session-assembly.js";

/** What the routes are registered over. */
export interface ShellIpcOptions {
  readonly ipc: IpcMain;
  readonly userData: string;
  readonly log: LogSink;
  readonly agentPreferences?: AgentPreferenceStore;
  readonly assembly: ShellSessionAssembly;
  readonly path: ShellCommandPath;
  readonly disposers: ChannelDisposers;
}

/** The handles the routes are the only constructor of. */
export interface ShellIpcSurface {
  /** The production verbs the shared settings page is injected with. */
  readonly settings: SettingsActions;
  /** Whether an agent was created but has not completed its first verified bind. */
  readonly isAgentPending: (agentId: string) => Promise<boolean>;
}

/**
 * Register every IPC route the shell answers, and report the two handles only
 * this registration can build.
 *
 * @param options the IPC surface, the assembled session half and the disposers
 * @returns the settings actions and the pending-agent probe
 */
export function registerShellIpc(options: ShellIpcOptions): ShellIpcSurface {
  const { store, session, bindings, ledger, usageCell, advertisementCell, modCatalog } =
    options.assembly;
  const { command, lifecycle } = options.path;
  const { disposers } = options;

  // The claim channel outlives engines: a claim is about a pane, and panes do not
  // go away when the engine does. Registered here rather than in the runtime shell
  // because the registry it writes into is built here, and two registrations of one
  // channel would answer differently depending on which ran first.
  disposers.claim.current = registerConversationBindIpc({
    ipc: options.ipc,
    bindings,
    ledger,
    log: options.log,
    // The first moment a conversation is a fact rather than a pane's claim: the
    // pair has just been verified against this engine. Asking here is what makes
    // the reload action reachable on a pane that has merely been opened, and it
    // asks for the state instead of assuming it.
    onClaimed: (binding) => {
      session.primeReload(binding);

      // A pane has just bound, which is the moment a page can start showing this
      // agent's ledger. One read here rather than a poll: the next one is the
      // turn-end edge the lifecycle reports.
      void usageCell.current?.refresh(binding.agentId);
    },
  });

  // The usage section's two channels. Registered here rather than with the
  // bridge's own handlers because the contact they answer with is built with the
  // session store, which exists only after the layout and command assemblies.
  // The push goes through the same read channel: a turn ending moves the held
  // answer in this process, and the page has no way to ask at that moment.
  disposers.usage.current = registerUsageIpc({
    ipc: options.ipc,
    contact: () => usageCell.current,
    currentAgent: () => currentShellConversation()?.agentId ?? null,
    resolveClaim: (sender, key, token) => bindings.resolve(key, ledger.generationOf(sender), token),
    ledger,
    broadcast: (state) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || window.webContents.isLoading()) continue;

        window.webContents.send(USAGE_CHANNELS.state, state);
      }
    },
    log: options.log,
  });

  // The production verbs the shared settings page injects. Built after the
  // command cell is filled so every verb goes through the same dispatcher as the
  // rest of the shell; the wire capability names stay inside the shared actions,
  // never in the renderer.
  const pending = createPendingAgents(pendingAgentsPathFor(options.userData));
  const settings = createSettingsActions({
    invoke: (call) => command.invoke(call),
    changes: options.assembly.settingsChangeHub.changes,
    currentScope: currentShellConversation,
    generation: currentSettingsGeneration,
    rememberConversation: rememberShellConversation,
    noticePath: noticePathFor(options.userData),
    pending,
    log: options.log,
  });

  disposers.conversationCommands.current = registerConversationCommandRoutes({
    ipc: options.ipc,
    bindings,
    ledger,
    command,
    store,
    settings,
    catalog: () => modCatalog(),
    commandsOf: (agentId) => advertisementCell.current?.commandsOf(agentId) ?? null,
    preferences: options.agentPreferences,
    log: options.log,
  });

  disposers.settings.current = registerSettingsActionsIpc({
    ipc: options.ipc,
    actions: settings,
    compaction: (agentId) =>
      createCompactionSettingsActions({
        invoke: (call) => command.invoke(call),
        agentId,
        connection: () => {
          const scope = publishedDraftHome();
          if (scope === null || !command.engineFacts.ready()) throw new Error("engine unavailable");
          return { home: scope.home, generation: currentSettingsGeneration() };
        },
        log: options.log,
      }),
    ledger,
    resolveClaim: (sender, key, token) => bindings.resolve(key, ledger.generationOf(sender), token),
    currentScope: currentShellConversation,
    generation: currentSettingsGeneration,
    log: options.log,
  });

  // The context window's one write, mounted beside the settings verbs it shares a
  // dispatcher with. It is its own route rather than one more settings action
  // because the agent-update capability is settings-only on the renderer's
  // channel, while the write is reachable from an ordinary conversation pane --
  // and because the store has to be given the same number the engine took. The
  // pane claim travels with the request, so the route writes only a conversation
  // the sending pane has already had verified.
  disposers.contextLimit.current = registerContextLimitIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    store,
    bindings,
    ledger,
    log: options.log,
  });
  disposers.conversationWrite.current = registerConversationWriteIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    bindings,
    ledger,
  });
  disposers.messageSearch.current = registerMessageSearchWiring(
    options.ipc,
    lifecycle,
    bindings,
    ledger,
  );
  registerMemoryTopicWiring(options.ipc, lifecycle, bindings, ledger);
  disposers.conversationModel.current = registerConversationModelIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    bindings,
    ledger,
    generation: currentSettingsGeneration,
  });

  // The pending-prefix report: one read, answered from the same command client.
  // It is a route of its own because the engine's refusal (a backend without a
  // frozen prefix answers `not_supported`) must reach the page as "nobody could
  // answer", and an empty payload would read as "nothing is waiting".
  disposers.contextPending.current = registerContextPendingIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
  });

  // The plan-quota section's read. Registered beside the usage pair because it is
  // the same kind of provider: an engine-backed aggregate the page draws, asked
  // for on demand rather than pushed. A request that arrives before the engine
  // answers comes back as a classified failure the section can show.
  disposers.quota.current = registerQuotaIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
  });

  // The workspace data plane's subtree and file reads. The file tree and the file
  // viewer both read through this one pair, so the route is registered with the
  // other command-backed handlers rather than beside either surface.
  disposers.workspaceTree.current = registerWorkspaceTreeIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    // A workspace read is answered only for a window this process tracks, and
    // only under the home the runtime published. The ledger is the same one every
    // other scoped route resolves its sender through.
    ledger,
  });

  // The queue's one write: drop a parked turn from the pane that presents it. It
  // is registered here rather than beside the memory route because the claim it
  // verifies is a pane binding, and this file is where the binding registry and
  // the sender ledger are already in scope.
  disposers.queueRemove.current = registerQueueRemoveIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    bindings,
    ledger,
  });

  return {
    settings,
    isAgentPending: createAgentPendingProbe(pending),
  };
}
