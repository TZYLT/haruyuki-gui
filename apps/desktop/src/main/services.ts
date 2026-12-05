/**
 * The services that need the bridge host and the window's `userData`.
 *
 * `main.ts` is already a composition root for the window, protocol, settings and
 * menus; keeping the layout and command assembly here keeps it under the file
 * limit without hiding either lifetime rule:
 *
 *   - layout is loaded before a renderer can ask for it, and a failed load is a
 *     degraded session (the window still opens with LAYOUT_UNAVAILABLE);
 *   - the command IPC exists before an engine does, so a click during startup
 *     gets a refusal rather than a missing-handler rejection.
 *
 * The session assembly lives here for a third reason that is also structural:
 * its store needs the bridge sink, its control-frame consumer has to be reachable
 * from the submit path, and neither may be built by the composition root itself.
 * The two hooks are therefore installed from this module -- the bridge's consume
 * hook through a setter, the change consumer into the command lifecycle -- so
 * `main.ts` keeps owning the window and nothing else.
 */

import { BrowserWindow, type IpcMain } from "electron";
import { isReservedConversationCommandName } from "@haruyuki/ui/commands/catalog";
import type { ModCatalog } from "@haruyuki/core";
import { registerConversationCommandRoutes } from "./runtime/conversation-command-routes.js";
import type { AgentPreferenceStore } from "./runtime/agent-command-assembly.js";
import { createCompactionSettingsActions } from "./runtime/compaction-settings-ipc.js";
import { publishedDraftHome } from "./runtime/draft-home-runtime.js";

import { createBurstScheduler, createSessionStore } from "@haruyuki/core";
import { mapRuntimeStart, startContextLimitWrites } from "@haruyuki/core";
import type { MergerChange } from "@haruyuki/core";
import type {
  CommandCall,
  CommandRequest,
  CommandResult,
  UsageAggregateContact,
} from "@haruyuki/core";
import type { RuntimeScope } from "@haruyuki/core";
import type { SessionSettingsChanges } from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import { createLayoutWiring, type LayoutWiring } from "./layout/wiring.js";
import { DEFAULT_LAYOUT, PAGE_IDS } from "./layout/catalog.js";
import { createCommandLifecycle, type CommandLifecycle } from "./command/lifecycle.js";
import { COMMAND_UNAVAILABLE } from "./command/lifecycle.js";
import { createSettingsCapabilityGuard } from "./command/settings-capabilities.js";
import type { CommandAuthorizeRequest } from "./command/register.js";
import { createSessionWiring, type DesktopSessionWiring } from "./session/wiring.js";
import type { ReloadAvailability } from "./session/wiring.js";
import { createContentStream, type ContentStream } from "./runtime/content-stream.js";
import {
  createCurrentConversation,
  type CurrentConversation,
} from "./runtime/current-conversation.js";
import {
  createPaneBindingRegistry,
  createPaneReloadPolicy,
  createSenderLedger,
  currentShellConversation,
  rememberShellConversation,
  type ConversationCommandInvoker,
  type PaneBindingRegistry,
  type SenderLedger,
} from "./runtime/conversation.js";
import {
  createSettingsActions,
  noticePathFor,
  pendingAgentsPathFor,
  type SettingsActions,
} from "./runtime/settings-actions.js";
import { createAgentPendingProbe, createPendingAgents } from "./runtime/settings-pending.js";
import {
  bumpSettingsGeneration,
  currentSettingsGeneration,
  registerSettingsActionsIpc,
  setSettingsGenerationSink,
} from "./runtime/settings-actions-ipc.js";
import { SETTINGS_CHANNELS, USAGE_CHANNELS } from "../shared/bridge.js";
import type { BridgeWiring } from "./bridge/wire.js";
import type { CommandReply } from "@haruyuki/core";
import {
  registerConversationBindIpc,
  installConversationListStore,
} from "./runtime/page-channels.js";
import { registerUsageIpc } from "./usage/ipc.js";
import { createTurnEndRefresh } from "./usage/turn-refresh.js";
import { registerContextLimitIpc } from "./runtime/context-limit-action.js";
import { registerConversationWriteIpc } from "./runtime/conversation-write-ipc.js";
import { registerConversationModelIpc } from "./runtime/conversation-model-action.js";
import { registerContextPendingIpc } from "./runtime/context-pending.js";
import { registerMessageSearchWiring } from "./runtime/message-search-wiring.js";
import { registerMemoryTopicWiring } from "./runtime/memory-topic-wiring.js";

/** What the composition root keeps for the app's lifetime. */
export interface ShellServices {
  /** Null when the layout document could not be assembled. */
  readonly layout: LayoutWiring | null;
  readonly command: CommandLifecycle;
  /** The selector frames' shell half: control-frame consumer and change sink. */
  readonly session: DesktopSessionWiring;
  /**
   * The live content path: merged changes in, drawable blocks out.
   *
   * Exposed rather than kept private because the send path writes the
   * conversation into it, and the renderer reads the frames that come out.
   */
  readonly content: ContentStream;
  /** The one cell naming the conversation the page is showing. */
  readonly conversation: CurrentConversation;
  /** The claims that say which conversation each pane of the window shows. */
  readonly bindings: PaneBindingRegistry;
  /** The production verbs the shared settings page is injected with. */
  readonly settings: SettingsActions;
  /** Whether an agent was created but has not completed its first verified bind. */
  readonly isAgentPending: (agentId: string) => Promise<boolean>;
}

/**
 * The services this app built, reachable from callbacks that outlive them.
 *
 * The runtime shell reports the conversation it bound from a callback that runs
 * after the composition root's own scope is gone, and the live content path
 * needs that conversation before it can address a frame to a page. A cell rather
 * than a returned handle because the callback cannot be handed one.
 */
const built: { current: ShellServices | null } = { current: null };

/**
 * The diagnostic sink, kept beside the services.
 *
 * `serviceDeps` is called by the runtime shell's own assembly, which happens after
 * the composition root returns, so a fragment it returns cannot close over that
 * scope. The sink is a plain function and holds no state, so keeping the newest
 * one here is enough.
 */
const sink: { log: (code: string, detail?: Record<string, unknown>) => void } = {
  log: (): void => undefined,
};

/**
 * The services this app built, or `null` before they exist.
 */
export function currentServices(): ShellServices | null {
  return built.current;
}

/** Record the conversation the send path bound, for the live frame path. */
export function noteConversation(conversationId: string): void {
  built.current?.conversation.set(conversationId);
}

/**
 * The shell dependencies that only exist once the services do.
 *
 * A function rather than fields at the call site because `exactOptionalPropertyTypes`
 * forbids passing `undefined` for an absent member: the spread is the only shape
 * that omits a key rather than clearing it.
 *
 * @returns the two dep fragments the runtime shell takes optionally
 */
export function serviceDeps(): {
  readonly onConversation: (pair: { readonly conversationId: string }) => void;
  readonly resolveApproval?: (requestId: string, approved: boolean) => boolean;
  readonly isAgentPending?: (agentId: string) => Promise<boolean>;
  /**
   * The first-conversation hand-off a normal entry's new conversation needs.
   *
   * The settings actions own the only route to the bind action
   * (`CONVERSATION_ACTION_CAPABILITIES.bind`), so this is the same path the
   * settings page's explicit bind takes.
   */
  readonly initializeConversation?: SettingsActions["initializeConversation"];
  readonly drafts?: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
  };
} {
  const layout = built.current?.layout ?? null;

  return {
    onConversation: (pair) => noteConversation(pair.conversationId),
    ...(layout === null ? {} : { drafts: layout.channel }),
    // An answered approval leaves the live set now, not whenever the engine next
    // stops listing it. Absent while no services were built: the answer still
    // goes out.
    ...(built.current === null
      ? {}
      : {
          isAgentPending: (agentId: string): Promise<boolean> =>
            built.current?.isAgentPending(agentId) ?? Promise.resolve(false),
          initializeConversation: (agentId, conversationId, zeroHistory) => {
            const held = built.current;

            return held === null
              ? Promise.resolve({ ok: false as const, detail: "the settings route is unavailable" })
              : held.settings.initializeConversation(agentId, conversationId, zeroHistory);
          },
          resolveApproval: (requestId: string, approved: boolean): boolean => {
            const held = built.current;

            if (held === null) return false;

            const entity = held.session.settleApproval(requestId);

            // A press that resolves nothing is worth one line, and only then: it
            // means the page drew a bar for a request this side could not find, so
            // the answer reached the engine and the card cannot move. It is silent
            // otherwise because a healthy press is the common case.
            if (entity === null) {
              sink.log("approval.unresolved", {
                approved,
                waiting: held.session.pendingApprovals().length,
              });
            }

            if (entity === null) return false;

            // The block has to leave the approval gate here, because the engine
            // sends nothing between an answer and the result: no "started" frame,
            // and a tool that prints nothing sends no interim one either. Without
            // this the card and the turn both keep saying "waiting for approval"
            // for as long as the tool runs -- which is what a real run reported,
            // and why a restart appeared to fix it (history carries the answer).
            //
            // The claim is the shell's, not the engine's: it names the call and
            // the verdict, and any real status that arrives afterwards replaces it.
            if (entity.toolCallId !== null) {
              held.content.applyApprovalAnswers([{ toolCallId: entity.toolCallId, approved }]);
            }

            return true;
          },
        }),
  };
}

/**
 * The diagnostic sink the bookkeeping writes through.
 *
 * @param code the diagnostic code
 * @param detail counters and ids, never message text
 */
type LogSink = (code: string, detail?: Record<string, unknown>) => void;

/**
 * The conversation a start call named, as the caller stated it.
 *
 * A start carries its scope as top-level ids on the wire; the command call keeps
 * them in `runtime`. This is the fallback the core's own reply reader uses when
 * the answer itself echoes no conversation.
 *
 * @param call an untrusted command call
 * @returns the conversation id, or `null` when the call named none
 */
function requestedConversationOf(call: unknown): string | null {
  if (typeof call !== "object" || call === null) return null;

  const runtime = (call as Readonly<Record<string, unknown>>)["runtime"];

  if (typeof runtime !== "object" || runtime === null) return null;

  const conversationId = (runtime as Readonly<Record<string, unknown>>)["conversation_id"];

  return typeof conversationId === "string" && conversationId !== "" ? conversationId : null;
}

/**
 * File the context ceilings a successful start answer stated.
 *
 * A side effect only: the reply travels back to its caller untouched, a refusal
 * files nothing, and a write that throws is reported rather than allowed to
 * change the command's outcome. The ceiling is handed back unresolved by the
 * core -- highest-priority layer first -- and the store's own three-layer rule is
 * what decides which one the page divides by.
 *
 * No capability name is read here, deliberately. `startContextLimitWrites` is
 * empty for any answer that is not an `answered` start carrying a window, and the
 * core's reply reader refuses an answer that names no bound runtime -- so the
 * shape of the answer is what identifies it, and the shell does not have to name
 * a wire command it never sends.
 *
 * @param store the session store the page reads through
 * @param call the command call the reply answers
 * @param reply the command's answer
 */
function fileContextLimits(store: SessionStore, call: unknown, reply: CommandReply): void {
  const writes = startContextLimitWrites(reply);

  if (writes.length === 0) return;

  const bound = mapRuntimeStart(reply, {
    known: null,
    conversationId: requestedConversationOf(call) ?? "",
  });

  if (!bound.ok || bound.pair.conversationId === "") return;

  // The engine lists conversations, and the agent-direct one is addressable
  // without ever appearing in that listing. A start answer names the pair, so the
  // entity the context view reads is filed from the answer's own statement -- but
  // only when nothing is held yet: a listing row carries the activity time a pair
  // cannot supply, and replacing a listed row with this one would erase it.
  if (store.getSnapshot().conversations.get(bound.pair.conversationId) === undefined) {
    store.ingestConversations(
      [{ id: bound.pair.conversationId, agent_id: bound.pair.agentId }],
      // Not a listing page: there may be more behind it, so nothing absent from
      // this one row may be read as gone.
      { hasMore: true },
    );
  }

  for (const write of writes) {
    // The answer named the pair it bound. Filing the ceiling for the agent as well
    // as the conversation keeps it on that pair: two agents' `default` share one
    // conversation id, and an id-only write would let one start's ceiling answer
    // for the other agent's page.
    store.setContextLimit(bound.pair.conversationId, write.limit, write.source, bound.pair.agentId);
  }
}

/**
 * Take the context facts one command answer carries, without touching it.
 *
 * The caller's promise is the one returned; this only observes its settled
 * value. A rejection, a refusal and a malformed answer are all left alone, and a
 * throw from the bookkeeping is reduced to one log line: a diagnostic must never
 * become the reason a send failed.
 *
 * @param store the session store the page reads through
 * @param call the untrusted command call
 * @param answer the promise the lifecycle returned to its caller
 * @param log the diagnostic sink
 */
function observeContextAnswer(
  store: SessionStore,
  call: unknown,
  answer: Promise<CommandReply>,
  log: LogSink,
): void {
  void answer.then(
    (reply) => {
      try {
        fileContextLimits(store, call, reply);
      } catch (error: unknown) {
        log("context.limit.failed", {
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    () => {
      // The rejection belongs to the caller; nothing was filed because nothing
      // was answered.
    },
  );
}

/**
 * Turn one client request into the command layer's call.
 *
 * The command layer owns the envelope and the runtime carrier; this adapter only
 * renames the two fields. A request that already carries a runtime keeps it, and
 * a device-wide one stays unscoped rather than being given an empty pair. It is
 * the same rename the settings port performs, kept here because the usage read
 * is this module's own dependency and the settings port's copy is private to it.
 *
 * @param request the client-level request
 * @returns the command-layer call
 */
function callOf(request: CommandRequest): CommandCall {
  return {
    capability: request.capability,
    body: request.body as Record<string, unknown>,
    ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
  };
}

/**
 * Classify one command answer for the usage port.
 *
 * The port speaks the engine client's error vocabulary, while the dispatcher
 * answers with its own three arms. Every dispatcher refusal is a request the
 * engine or the command layer refused, so `REJECTED` is the honest class; the
 * detail carries the distinction for a reader without inventing a code. This is
 * the same reading the settings port makes, for the same reason.
 *
 * @param reply the command's answer
 * @returns the channel-shaped result the usage reader consumes
 */
function resultOf(reply: CommandReply): CommandResult {
  if (reply.ok) {
    return reply.completion === "accepted"
      ? { ok: true, data: undefined, raw: undefined }
      : { ok: true, data: reply.data, raw: reply.data };
  }

  return {
    ok: false,
    error: {
      code: reply.code === "NOT_CONNECTED" ? "NOT_CONNECTED" : "REJECTED",
      detail: reply.detail ?? `the command was refused (${reply.code})`,
      ...(reply.engineText === undefined || reply.engineText === null
        ? {}
        : { engineText: reply.engineText }),
    },
  };
}

/**
 * Whether one merged change closes a turn.
 *
 * The aggregate is a ledger roll-up, so a turn ending is the first moment its
 * numbers can have moved. `message.complete` is not the edge: a turn that ran a
 * tool keeps going after its last message, and the engine still owes the ledger
 * the tool's usage.
 *
 * @param change one merged change
 * @returns whether a turn ended
 */
function isTurnEnd(change: MergerChange): boolean {
  return change.kind === "turn.finished" || change.kind === "turn.stopped";
}

/**
 * Wrap one command lifecycle with the context bookkeeping.
 *
 * Exported as the seam its test drives: the wrapper is deliberately transparent,
 * and a test that only exercised the helper underneath would not prove that the
 * answer a caller receives is the one the lifecycle produced.
 *
 * The observation deliberately does not compare a capability name. A shell may
 * not spell a wire command -- the capability gate rejects the literal, and the
 * core exports no per-name constant to compare against -- so the *shape* of the
 * answer is what identifies a start: `startContextLimitWrites` is empty unless
 * the answer is an answered start that states a window, and `mapRuntimeStart`
 * refuses an answer that names no bound runtime. Keep it that way; replacing the
 * shape check with a name would put a capability literal back in the shell.
 *
 * @param lifecycle the command lifecycle every caller in this process shares
 * @param store the session store the page reads through
 * @param log the diagnostic sink
 * @returns the same lifecycle, with one side effect beside `invoke`
 */
export function withContextWrites(
  lifecycle: CommandLifecycle,
  store: SessionStore,
  log: LogSink,
): CommandLifecycle {
  return {
    onHost: (host) => lifecycle.onHost(host),
    invoke: (call) => {
      const answer = lifecycle.invoke(call);

      observeContextAnswer(store, call, answer, log);

      return answer;
    },
    send: (request) => lifecycle.send(request),
    engineFacts: lifecycle.engineFacts,
    dispose: () => lifecycle.dispose(),
  };
}

/** Build the layout subsystem and the command channel around one bridge host. */
export async function createShellServices(options: {
  readonly migrateRailPreferences?: (value: {
    readonly leftHidden?: boolean;
    readonly rightHidden?: boolean;
  }) => Promise<boolean>;
  readonly agentPreferences?: AgentPreferenceStore;
  readonly userData: string;
  readonly ipc: IpcMain;
  readonly host: BridgeWiring;
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}): Promise<ShellServices> {
  sink.log = options.log;

  // The settings page lives above the frame, so its generation push is
  // window-wide rather than tied to one pane. Sending to every open window is
  // harmless -- only the main window mounts the page -- and it means a window
  // created after a boundary still asks for the current value on mount.
  setSettingsGenerationSink((generation) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;

      window.webContents.send(SETTINGS_CHANNELS.changed, generation);
    }
  });

  let layout: LayoutWiring | null = null;

  try {
    layout = await createLayoutWiring({
      userData: options.userData,
      host: options.host,
      knownPageIds: PAGE_IDS,
      defaultDoc: DEFAULT_LAYOUT,
      ...(options.migrateRailPreferences === undefined
        ? {}
        : { migrateRailPreferences: options.migrateRailPreferences }),
      log: options.log,
    });
  } catch (error: unknown) {
    // A layout that cannot be assembled is a degraded session, not a failed
    // boot: the window still opens, and the renderer sees LAYOUT_UNAVAILABLE.
    options.log("layout.wiring.failed", {
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  // The cell the store hands its advertisement contact into, read lazily by the
  // session adapter above. Declared before the store because the store's own
  // construction calls the hook that fills it.
  const advertisementCell: { current: import("@haruyuki/core").ReloadAdvertisement | null } = {
    current: null,
  };

  // One store for the app, not one per engine: it outlives the engine that fed
  // it, and the change consumer below is what keeps it fed across a rebuild.
  //
  // The burst scheduler is what keeps a fast producer from costing a frame per
  // change: without it the store answers every change synchronously, so the
  // windowing rule would exist only in its own tests while the shipped shell
  // pushed at event rate. It is passed here rather than defaulted inside the
  // store so the store stays free of host timers and a test can drive the clock.
  //
  // The store is named rather than inlined because one more writer needs it: a
  // successful runtime start states the conversation's context ceiling, and the
  // store's `setContextLimit` is the one place a denominator is filed.
  // The usage contact, for the same reason as the advertisement above: it is
  // handed out while the store is being built, and the command path it reads
  // through is built below. The contact is held here for the two IPC channels
  // that answer from it and for the turn-end refresh; nothing else in this
  // module reads it.
  const usageCell: { current: UsageAggregateContact | null } = { current: null };

  let modCatalog: ModCatalog | null = null;
  const store = createSessionStore({
    ...createBurstScheduler(),
    isReservedCommandName: isReservedConversationCommandName,
    onModCatalog: (catalog) => {
      modCatalog = catalog;
    },
    // The contact is kept in a cell rather than captured here because the store
    // hands it out while it is being built, and the adapter around it does not
    // exist yet. Reading it lazily also means the adapter cannot hold a copy
    // that stops being the one the store publishes through.
    onReloadAdvertisement: (advertisement) => {
      advertisementCell.current = advertisement;
    },
    // The engine's usage aggregate: one held answer per agent, three states.
    // The port is late-bound because the store exists before any channel does.
    usagePort: {
      send: async (request) => {
        try {
          const answer =
            commandCell.invoke?.(callOf(request)) ?? Promise.resolve(COMMAND_UNAVAILABLE);

          return resultOf(await answer);
        } catch {
          return {
            ok: false,
            error: {
              code: "SEND_FAILED",
              detail: "the command path threw instead of answering",
            },
          };
        }
      },
    },
    onUsageAggregate: (usage) => {
      usageCell.current = usage;
    },
  });

  // One read per turn end, plus one follow-up after the engine has had time to
  // file the ledger row. The follow-up is not a poll: the engine writes the row
  // at about the same instant it publishes the turn-end frame, so the immediate
  // read can win that race and hold the previous aggregate -- which is exactly
  // what a live window showed -- while a manual refresh a moment later answered
  // with the new totals.
  const turnRefresh = createTurnEndRefresh({
    refresh: (agentId) => usageCell.current?.refresh(agentId) ?? Promise.resolve(),
    log: options.log,
  });

  const session = createSessionWiring({
    store,
    send: options.host.send,
    log: options.log,
    reloadAdvertisement: () => advertisementCell.current,
    // The same command client every other page-facing request goes through, so the
    // device state this asks for arrives on the connection that pane is bound to.
    // A cell for the same reason the verifier uses one: the lifecycle that owns the
    // client is built below, and a claim arrives long after both exist.
    reloadInvoke: (call) => commandCell.invoke?.(call) ?? Promise.resolve(COMMAND_UNAVAILABLE),
  });

  // The listing handler files the rows it fetches into this store, so the snapshot
  // holds the conversation entities a page's context view reads. The installer is
  // a call rather than a parameter on that registrar because its one call site is
  // the runtime shell, which is already at its size limit and cannot grow a
  // dependency.
  installConversationListStore(store);

  // The bridge's consume hook is installed after registration on purpose: the
  // hook reads a mutable cell there, so a consumer built once the store exists
  // still takes its frames, and no handler is ever re-registered.
  options.host.setControlFrameHook(session.onControlFrame);

  // The conversation the live page shows, and the content stream that feeds it.
  // Both are built before the command lifecycle because that lifecycle forwards
  // the stream's consumer into whatever service it builds next.
  const conversation = createCurrentConversation();
  const content = createContentStream({
    scopeLegacyDefault: true,
    send: options.host.send,
    log: options.log,
  });

  // The pane claims. Built before the command lifecycle because that lifecycle's
  // authorisation hook is what reads them: a claim verified by one engine is not
  // a claim about the next one, so the registry is told when the engine changes.
  //
  // The verifier is a cell rather than a direct reference because the command
  // client is built below: a claim arrives over IPC, long after both exist, so
  // the indirection costs one property read and lets the registry be created in
  // the order that keeps the authorisation hook's dependencies explicit.
  const commandCell: { invoke: ConversationCommandInvoker | null } = { invoke: null };

  /** The claim channel's disposer, filled once the lifecycle above it exists. */
  const claimChannel: { current: (() => void) | null } = { current: null };

  /**
   * The settings channel's disposer.
   *
   * A cell for the same reason as the claim channel: the teardown hook is built
   * with the lifecycle, while the registrar needs the command client that
   * lifecycle creates.
   */
  const settingsChannel: { current: (() => void) | null } = { current: null };

  /**
   * The usage channels' disposer.
   *
   * A cell for the third time and the same reason: the teardown hook belongs to
   * the lifecycle built before the contact the handlers answer with is read, so
   * the disposer is filled once the registrar has run.
   */
  const usageChannel: { current: (() => void) | null } = { current: null };

  /**
   * The context-window write channel's disposer.
   *
   * The same cell and the same reason: its route is registered after the
   * lifecycle that hosts the dispatcher, so the teardown hook written with the
   * lifecycle has to read the disposer through a cell rather than capture it.
   */
  const contextLimitChannel: { current: (() => void) | null } = { current: null };
  const conversationWriteChannel: { current: (() => void) | null } = { current: null };
  const conversationModelChannel: { current: (() => void) | null } = { current: null };

  /** The pending-prefix report channel's disposer; a cell for the same reason. */
  const contextPendingChannel: { current: (() => void) | null } = { current: null };
  let disposeConversationCommands: (() => void) | undefined;
  let disposeMessageSearch: (() => void) | undefined;

  const bindings = createPaneBindingRegistry({
    invoke: (call) => commandCell.invoke?.(call) ?? Promise.resolve(COMMAND_UNAVAILABLE),
    log: options.log,
  });

  // The window each claim belongs to, and the document generation it was made
  // in. Built beside the registry because the two answer one question together:
  // a token is never resolved without the sender it was issued to.
  const ledger = createSenderLedger({
    onLost: (senderKey) => {
      bindings.releaseSender(senderKey);
    },
    log: options.log,
  });

  // The settings page's window onto merged changes. It is one hub rather than a
  // second subscription to the command service because the command lifecycle
  // already owns the stream: every consumer is fed from the same callback, so
  // two pages cannot see two different orders of the same frames.
  const settingsListeners = new Set<(change: MergerChange) => void>();
  const settingsChanges: SessionSettingsChanges = {
    subscribe(callback) {
      settingsListeners.add(callback);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        settingsListeners.delete(callback);
      };
    },
  };

  const lifecycle = createCommandLifecycle({
    ipc: options.ipc,
    send: options.host.send,
    log: options.log,
    // The reload authorisation. Injected here rather than decided in the command
    // layer because the rule needs two things this module owns: the pane claims,
    // and the runtime's own pair. The command layer keeps its envelope; this
    // module is the one place that knows what a pane is.
    authorize: createSettingsCapabilityGuard(
      createPaneReloadPolicy({
        bindings,
        ledger,
        availabilityOf: (agentId) => session.availabilityOf(agentId),
        log: options.log,
      }),
    ),
    onMergerChange: (change) => {
      session.onMergerChange(change);

      for (const listener of settingsListeners) {
        try {
          listener(change);
        } catch (error: unknown) {
          // A settings consumer that throws is one page's bug; the live session
          // still has to receive the frame and the stream must keep flowing.
          options.log("settings.change-consumer.failed", {
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }

      // The one place that knows which calls are really waiting. Every tool call is
      // projected as an approval request whether or not anybody will be asked, so
      // the message type cannot say it; the engine's pending list can, and it
      // changes on these same frames.
      const waiting: string[] = [];

      for (const entity of session.pendingApprovals()) {
        if (entity.toolCallId !== null) waiting.push(entity.toolCallId);
      }

      content.applyPendingApprovals(waiting);

      // A turn ending is the first moment the ledger roll-up can have moved, so
      // this is the one refresh per turn -- issued now and once more after a
      // short grace, because the engine files the row at about the same instant
      // it publishes this frame and the immediate read can otherwise keep the
      // previous aggregate. The scheduler replaces a pending follow-up rather
      // than stacking one. The aggregate is per agent and this process serves one
      // window, so the window's agent is the one to ask; an agent with no held
      // conversation is no request at all.
      if (isTurnEnd(change)) {
        const agentId = currentShellConversation()?.agentId ?? null;

        if (agentId !== null) turnRefresh.afterTurn(agentId);
      }
    },
    onContentChange: content.ingest,
    // A new engine is taking over: the previous round's advertisement is invalid
    // from this point, even if the previous engine died without saying so.
    onHostBegin: () => {
      // A settings reading from the previous engine is not a fact about this one.
      // Bump before the new service exists so an in-flight page request cannot
      // confirm a write against the engine that just ended.
      bumpSettingsGeneration();
      session.beginEngineRound();

      // A pane that is still open is still a pane this shell serves: the new engine
      // has published nothing yet, so the pairs those panes hold are asked for
      // again. Reading them from the registry is what keeps this to panes that are
      // actually open -- a closed pane is not interest, and its pair is not asked.
      session.reprime(bindings.pairs());
    },
    // The engine is usable again inside the same host. Nothing about a pane moved,
    // so no claim will arrive to announce its interest: the pairs those panes hold
    // are asked for again, which is how a reading that was given up on after a long
    // outage becomes available without a new window or a new engine host.
    onEngineReady: () => {
      // Coming back from an outage is a new connection boundary even though the
      // host object is the same. The page has to re-read rather than confirm a
      // write from the connection that was lost.
      bumpSettingsGeneration();
      session.reprime(bindings.pairs());
    },
    // The engine stopped being usable. Both reports land on the same idempotent
    // gate in the session adapter, so an engine that closes and is then replaced
    // costs one withdrawal rather than two.
    onEngineGone: (reason) => {
      // The connection behind every settings reading just ended. Refusing a
      // request stamped with the previous generation is the only way a write is
      // not confirmed against an engine that can no longer answer.
      bumpSettingsGeneration();
      session.withdrawReload(reason);
      // A pair verified against the engine that just ended is not a fact about
      // the next one: the claim would let a pane address a conversation the new
      // engine may not hold at all.
      bindings.revokeAll(reason);
    },
    // One agent's socket ended while the engine is still up. Only that agent's
    // advertisement is withdrawn: rebasing here would claim every other runtime's
    // answer is stale too, and a second publication would follow for a value that
    // had not moved.
    onAgentClosed: (event) => {
      // One member rather than two calls, because the order is the rule: the
      // advertisement is withdrawn before anything asks the runtime again. The panes
      // are read from the registry -- they are the ones that did not move, which is
      // exactly why no claim will arrive to ask on their behalf.
      session.agentLinkClosed(event.agentId, {
        requested: event.requested,
        pairs: bindings.pairs(),
      });
    },
    // Off unless asked for: the raw stream is thousands of lines, and the only
    // question it answers is whether a message's text was ever sent at all.
    logRawFrames: process.env["HARUYUKI_LOG_RAW_FRAMES"] === "1",
    // The command lifecycle is the shell's only guaranteed teardown call, so the
    // session's subscriptions are released from there. The alternative is another
    // call in the composition root, which is the file this assembly keeps small.
    //
    // The claim channel and the ledger are released through a cell because they
    // are built after this lifecycle: they answer IPC, and the lifecycle that
    // hosts their authorisation hook has to exist first.
    onDispose: () => {
      disposeConversationCommands?.();
      disposeConversationCommands = undefined;
      disposeMessageSearch?.();
      disposeMessageSearch = undefined;
      session.dispose();
      turnRefresh.dispose();
      ledger.dispose();
      claimChannel.current?.();
      claimChannel.current = null;
      settingsChannel.current?.();
      settingsChannel.current = null;
      usageChannel.current?.();
      usageChannel.current = null;
      contextLimitChannel.current?.();
      contextLimitChannel.current = null;
      conversationWriteChannel.current?.();
      conversationWriteChannel.current = null;
      conversationModelChannel.current?.();
      conversationModelChannel.current = null;
      contextPendingChannel.current?.();
      contextPendingChannel.current = null;
    },
  });

  const command = withContextWrites(lifecycle, store, options.log);

  commandCell.invoke = (call) => command.invoke(call);

  // The claim channel outlives engines: a claim is about a pane, and panes do not
  // go away when the engine does. Registered here rather than in the runtime shell
  // because the registry it writes into is built here, and two registrations of one
  // channel would answer differently depending on which ran first.
  claimChannel.current = registerConversationBindIpc({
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
      // turn-end edge above.
      void usageCell.current?.refresh(binding.agentId);
    },
  });

  // The usage section's two channels. Registered here rather than with the
  // bridge's own handlers because the contact they answer with is built with the
  // session store, which exists only after the layout and command assemblies.
  // The push goes through the same read channel: a turn ending moves the held
  // answer in this process, and the page has no way to ask at that moment.
  usageChannel.current = registerUsageIpc({
    ipc: options.ipc,
    contact: () => usageCell.current,
    currentAgent: () => currentShellConversation()?.agentId ?? null,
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
    changes: settingsChanges,
    currentScope: currentShellConversation,
    generation: currentSettingsGeneration,
    rememberConversation: rememberShellConversation,
    noticePath: noticePathFor(options.userData),
    pending,
    log: options.log,
  });

  disposeConversationCommands = registerConversationCommandRoutes({
    ipc: options.ipc,
    bindings,
    ledger,
    command,
    store,
    settings,
    catalog: () => modCatalog,
    commandsOf: (agentId) => advertisementCell.current?.commandsOf(agentId) ?? null,
    preferences: options.agentPreferences,
    log: options.log,
  });

  settingsChannel.current = registerSettingsActionsIpc({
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
  contextLimitChannel.current = registerContextLimitIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    store,
    bindings,
    ledger,
    log: options.log,
  });
  conversationWriteChannel.current = registerConversationWriteIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
    bindings,
    ledger,
  });
  disposeMessageSearch = registerMessageSearchWiring(options.ipc, lifecycle, bindings, ledger);
  registerMemoryTopicWiring(options.ipc, lifecycle, bindings, ledger);
  conversationModelChannel.current = registerConversationModelIpc({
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
  contextPendingChannel.current = registerContextPendingIpc({
    ipc: options.ipc,
    invoke: (call) => command.invoke(call),
  });

  const services: ShellServices = {
    layout,
    command,
    session,
    content,
    conversation,
    bindings,
    settings,
    isAgentPending: createAgentPendingProbe(pending),
  };

  built.current = services;

  return services;
}
