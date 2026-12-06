/**
 * The desktop's production settings actions.
 *
 * Why this module is not the IPC registrar
 *   The registrar owns one question -- may this sender make this call, and is
 *   the payload the shape the page documented -- and this module owns the other
 *   one: how a narrow page verb becomes one engine command and how the answer is
 *   projected back. Keeping them apart is what lets the authorisation rules be
 *   tested without a socket and the projections be tested without a window.
 *
 * Why the shared factories are used instead of the command layer directly
 *   The page's verbs are already published by `@haruyuki/core`, with the
 *   decoding, credential scrubbing and scope checks that belong to them. A
 *   desktop copy would be a second answer to "what does a provider row look
 *   like", and the two would drift the first time the wire moved. This module
 *   therefore supplies ports and maps the resulting values, nothing more.
 *
 * Why no credential is kept here
 *   `connectProvider` passes the typed secret into the shared action and then
 *   drops the request. The shared action scrubs every returned failure against
 *   that secret, and this module never logs, caches or persists the request.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  asPermissionMode,
  createAgentAdvancedSettings,
  createHiddenTranscripts,
  createProviderSettingsActions,
  createEmbeddingSettingsActions,
  createRecallSettingsActions,
  createSessionSettings,
  mapMessageListPage,
} from "@haruyuki/core";
import type {
  CommandCall,
  CommandReply,
  CommandRequest,
  CommandResult,
  HiddenTranscriptActions,
  ProviderSettingsActions,
  RecallIndexStatus,
  RecallSettingsActions,
  SessionSettingsActions,
} from "@haruyuki/core";
import type {
  AgentCreateReply,
  AgentCreateRequest,
  AgentRow,
  AllowAllNoticeState,
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenReadResult,
  ModelEntry,
  ProviderConnectRequest,
  ProviderRow,
  RecallAck,
  RecallBuildPhase,
  RecallReadResult,
  RecallScope,
  RecallStatusView,
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionToolsetWriteRequest,
  Settled,
  SettingsPageActions,
} from "@haruyuki/ui";

import type { SettingsContext, SettingsScope } from "../../shared/bridge.js";
import { discardCreatedAgent } from "../command/settings-cleanup.js";
import { createAdvancedSettingsActions } from "./settings-advanced-actions.js";
import {
  createEmbeddingSettingsVerbs,
  type EmbeddingVerbSet,
} from "./settings-actions-embedding.js";
import {
  createPassiveRecallVerbs,
  type PassiveRecallVerbs,
} from "./settings-actions-passive-recall.js";
import { createRecallCorpusVerbs, type CorpusVerbSet } from "./settings-actions-recall-corpus.js";
import { readModelCatalogue } from "./catalog-window.js";
import { createFirstConversation } from "./first-conversation.js";
import { createPendingAgents, type PendingAgents } from "./settings-pending.js";
import { createDeviceReads } from "./settings-reads.js";

/** One scoped page request, before it has been authorised. */
export interface SettingsActionScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the action module needs from the process that owns it. */
export interface SettingsActionDeps {
  /** The live command dispatcher. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The merged-change stream, already filtered to this window's frames. */
  readonly changes: Parameters<typeof createSessionSettings>[0]["changes"];
  /** The pair this window currently shows, or `null` before one is bound. */
  readonly currentScope: () => SettingsActionScope | null;
  /** The connection generation the host is currently serving. */
  readonly generation: () => number;
  /** Remember a pair the ordinary Composer's next send must use. */
  readonly rememberConversation: (pair: SettingsActionScope) => void;
  /** Where the per-agent notice acknowledgements are kept. */
  readonly noticePath: string;
  /**
   * Where created agents waiting for their first verified bind are recorded.
   *
   * Optional so a test can build the actions without a second fixture; the
   * production wiring always supplies the real file beside `noticePath`.
   */
  readonly pendingPath?: string;
  /**
   * The marker store when the process shares one with another surface.
   *
   * A send that targets a pending agent must see the same in-memory view as the
   * settings handoff; two stores over one file would each cache their own copy.
   */
  readonly pending?: PendingAgents;
  /** Optional diagnostic sink; never receives a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
/**
 * The secret verbs, taken from the settings page's own action contract.
 *
 * Naming them through {@link SettingsPageActions} keeps one declaration of the
 * shapes: the page, the renderer adapter and this process all speak the type the
 * contract published, so a field renamed for the page breaks this file too.
 */
type SecretVerbSet = NonNullable<SettingsPageActions["secrets"]>;

/** The device-wide experiment verbs, declared by the same contract. */
type ExperimentVerbSet = NonNullable<SettingsPageActions["experiments"]>;

/** The nine page verbs plus the host-only handoff and context read. */
export interface SettingsActions extends CorpusVerbSet {
  /**
   * The merged-change stream every scoped read observes.
   *
   * Handed out rather than kept private because this process forwards frames
   * through one hub: another route that has to wait on a device replay must read
   * the same order, and a second subscription would be a second order of the same
   * frames.
   */
  readonly changes: SettingsActionDeps["changes"];
  readonly context: () => SettingsContext;
  readonly readProviders: () => Promise<Settled<readonly ProviderRow[]>>;
  readonly connectProvider: (
    request: ProviderConnectRequest,
  ) => Promise<Settled<readonly ProviderRow[]>>;
  readonly disconnectProvider: (request: {
    readonly providerId: string;
  }) => Promise<Settled<readonly ProviderRow[]>>;
  readonly readModels: () => Promise<Settled<readonly ModelEntry[]>>;
  readonly readAgents: () => Promise<Settled<readonly AgentRow[]>>;
  readonly createAgent: (request: AgentCreateRequest) => Promise<Settled<AgentCreateReply>>;
  readonly readAllowAllNotice: (
    agentId: string,
    verified?: SettingsActionScope,
  ) => Promise<Settled<AllowAllNoticeState>>;
  readonly dismissAllowAllNotice: (
    agentId: string,
    verified?: SettingsActionScope,
  ) => Promise<Settled<AllowAllNoticeState>>;
  readonly readSession: (
    request: SessionReadRequest,
    verified?: SettingsActionScope,
  ) => Promise<Settled<SessionReading>>;
  readonly writeCwd: (
    request: SessionCwdWriteRequest,
    verified?: SettingsActionScope,
  ) => Promise<Settled<SessionReading>>;
  readonly writeToolset: (
    request: SessionToolsetWriteRequest,
    verified?: SettingsActionScope,
  ) => ReturnType<SessionSettingsActions["writeToolset"]>;
  readonly writePermissionMode: (
    request: SessionModeWriteRequest,
    verified?: SettingsActionScope,
  ) => Promise<Settled<SessionReading>>;
  readonly recallRead: (
    scope: RecallScope,
    generation: number,
    verified?: SettingsActionScope,
  ) => Promise<RecallReadResult>;
  readonly recallSetEnabled: (
    scope: RecallScope,
    enabled: boolean,
    generation: number,
    verified?: SettingsActionScope,
  ) => Promise<RecallAck>;
  readonly recallBuild: (
    scope: RecallScope,
    full: boolean,
    generation: number,
    verified?: SettingsActionScope,
  ) => Promise<RecallAck>;
  readonly recallCancel: (
    scope: RecallScope,
    generation: number,
    verified?: SettingsActionScope,
  ) => Promise<RecallAck>;
  readonly hiddenList: (
    agentId: string,
    generation: number,
    verified?: SettingsActionScope,
  ) => Promise<HiddenListResult>;
  readonly hiddenRead: (
    agentId: string,
    conversationId: string,
    generation: number,
    verified?: SettingsActionScope,
  ) => Promise<HiddenReadResult>;
  readonly bindAgent: (
    agentId: string,
  ) => Promise<
    | { readonly ok: true; readonly pair: SettingsScope }
    | { readonly ok: false; readonly detail: string }
  >;
  /**
   * Initialize a conversation an ordinary entry created, when its agent needs it.
   *
   * The steps are the hand-off `bindAgent` runs, bound to the created pair rather
   * than to the agent's direct conversation.
   */
  readonly initializeConversation: (
    agentId: string,
    conversationId: string,
    zeroHistory: boolean,
  ) => Promise<
    | { readonly ok: true; readonly pair: SettingsScope }
    | { readonly ok: false; readonly detail: string }
  >;
  /**
   * The agent-secrets verbs.
   *
   * The typed value leaves this process exactly once, in the apply request; the
   * list projection is key names only and the shared action drops the engine's
   * plaintext pairs at its own boundary.
   */
  readonly secrets: SecretVerbSet;
  /**
   * The device-wide experiment verbs.
   *
   * Both answer the whole switchboard; experiments carry no runtime scope, so
   * the connection generation is the only fence this process can place.
   */
  readonly experiments: ExperimentVerbSet;
  /**
   * The vector-index settings verbs.
   *
   * They read and write the stored settings behind the index -- the config, the
   * device block, the connection patch and the stored spaces -- over the same
   * connection and behind the same pair/generation fence as the recall verbs.
   */
  readonly embedding: EmbeddingVerbSet;
  /**
   * The passive-recall verbs: the lexical `recall_settings_*` family a turn
   * consults, never the vector index's switch or build.
   */
  readonly passiveRecall: (agentId: string) => PassiveRecallVerbs;
}

/** A failed projection the page can show, attributed to its phase. */
function failed<T>(phase: "read" | "save", detail: string): Settled<T> {
  return { ok: false, failure: { phase, detail } };
}

/**
 * Turn one client request into the command layer's call.
 *
 * The command layer owns the envelope and the runtime carrier; this adapter only
 * renames the two fields. A request that already carries a runtime keeps it --
 * the shared actions build one for every scoped verb -- and a device-wide one
 * stays unscoped rather than being given an empty pair.
 */
function callOf(request: CommandRequest): CommandCall {
  return {
    capability: request.capability,
    body: request.body as Record<string, unknown>,
    ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
  };
}

/**
 * Classify one command refusal for the shared action's port.
 *
 * The port speaks the engine client's error vocabulary, while the dispatcher
 * answers with its own three arms. Every dispatcher refusal is a request the
 * engine or the command layer refused, so `REJECTED` is the honest class; the
 * detail carries the distinction for a reader without inventing a code.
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

/** Whether a value is a plain record. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Map the shared provider catalogue rows onto the page's rows. */
function providerRowsOf(rows: readonly ProviderRowSource[]): readonly ProviderRow[] {
  return rows.map((row) => ({
    id: row.id,
    displayName: row.displayName,
    fields: row.fields.map((field) => ({
      key: field.key,
      secret: field.secret,
      required: field.required,
    })),
    // A stored row is not a live check, and this desktop has no deep verifier
    // wired yet. Saying `unchecked` is the truthful state, not a hidden failure.
    configured: row.connected,
    verification: "unchecked",
  }));
}

/** The subset of the shared provider row this projection reads. */
interface ProviderRowSource {
  readonly id: string;
  readonly displayName: string;
  readonly fields: readonly {
    readonly key: string;
    readonly secret: boolean;
    readonly required: boolean;
  }[];
  readonly connected: boolean;
}

/** Read one credential field out of the page's typed values. */
function fieldOf(fields: Readonly<Record<string, string>>, key: string): string | null {
  const value = fields[key];

  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * The per-agent notice record.
 *
 * It is a reader acknowledgement, not a permission fact, so it is kept beside
 * the app's other settings rather than in the engine's home. The file holds only
 * agent ids; a malformed file is reported as `unreadable` instead of being
 * treated as empty, because "could not read" must not redraw a notice the
 * reader already closed.
 */
function createNoticeStore(file: string) {
  let cache: Set<string> | null = null;
  let unreadable = false;
  let writing: Promise<void> = Promise.resolve();

  async function load(): Promise<Set<string> | null> {
    if (cache !== null) return cache;
    if (unreadable) return null;

    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      const record = recordOf(raw);
      const dismissed = record?.["dismissed"];

      if (!Array.isArray(dismissed) || dismissed.some((id) => typeof id !== "string")) {
        unreadable = true;
        return null;
      }

      cache = new Set(dismissed as string[]);
      return cache;
    } catch (error: unknown) {
      const code = recordOf(error)?.["code"];

      if (code === "ENOENT") {
        cache = new Set();
        return cache;
      }

      unreadable = true;
      return null;
    }
  }

  return {
    async read(agentId: string): Promise<AllowAllNoticeState> {
      const known = await load();

      if (known === null) return "unreadable";

      return known.has(agentId) ? "dismissed" : "open";
    },

    async dismiss(agentId: string): Promise<AllowAllNoticeState> {
      const known = await load();

      if (known === null) return "unreadable";

      known.add(agentId);

      writing = writing
        .catch(() => undefined)
        .then(async () => {
          await writeFile(
            file,
            JSON.stringify({ dismissed: [...known].sort() }, null, 2) + "\n",
            "utf8",
          );
        });

      try {
        await writing;
      } catch {
        // The in-memory acknowledgement stays for this process; the next read
        // reports the file's truth. A failed write is not a permission change,
        // so the caller is told the notice could not be recorded rather than
        // being shown a false "dismissed".
        known.delete(agentId);
        return "unreadable";
      }

      return "dismissed";
    },
  };
}

/** Map the shared recall phase onto the four phases the panel draws. */
function recallPhaseOf(state: string): RecallBuildPhase {
  switch (state) {
    case "completed":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      // `idle`, `running` and `cancelling` all mean the build has not reached a
      // terminal phase; drawing any of them as a finished build would be a lie.
      return "running";
  }
}

/** Map one shared recall status onto the panel's view. */
function recallStatusOf(status: RecallIndexStatus): RecallStatusView {
  return {
    enabled: status.enabled,
    ready: status.ready,
    backend: status.backend,
    model: status.model,
    egress: status.egress,
    // The reference is kept whole: the panel draws each member's "Not reported"
    // itself, so a member the engine omitted is never turned into a zero here.
    calibration: status.calibration,
    device: status.device,
    space:
      status.space === null
        ? null
        : {
            model: status.space.model,
            dimensions: status.space.dimensions,
            chunks: status.space.chunks,
            conversations: status.space.conversations,
            memoryFiles: status.space.memoryFiles,
            coverage: status.space.coverage,
            builtAt: status.space.builtAt,
          },
    build:
      status.build === null
        ? null
        : {
            phase: recallPhaseOf(status.build.state),
            processedChunks: status.build.processedChunks,
            totalChunks: status.build.totalChunks,
            progress: status.build.progress,
            etaMs: status.build.etaMs,
            failure: status.build.error,
          },
    failure: status.failure,
  };
}

/** Map one hidden row onto the panel's summary. */
function hiddenSummaryOf(row: {
  readonly id: string;
  readonly agentId: string;
  readonly title: string | null;
  readonly updatedAt: string | null;
  readonly contextMessageCount: number | null;
}): HiddenConversationSummary {
  return {
    id: row.id,
    agentId: row.agentId,
    // The wire reports no title for some records. The id is the only truthful
    // fallback this side owns; inventing a sentence would make two records look
    // alike in a list whose purpose is telling them apart.
    title: row.title ?? row.id,
    updatedAt: row.updatedAt,
    // The wire's count is an in-context count, not the record's total. Drawing
    // it as a message total would be wrong for every compacted record, so the
    // panel is told the total was not reported.
    messageCount: null,
  };
}

/**
 * Build the action set over one engine connection.
 *
 * @param deps the command path, the change stream and the host's identity facts
 * @returns the page verbs plus the host-only handoff
 */
export function createSettingsActions(deps: SettingsActionDeps): SettingsActions {
  const notices = createNoticeStore(deps.noticePath);
  const pending =
    deps.pending ??
    createPendingAgents(
      deps.pendingPath ?? path.join(path.dirname(deps.noticePath), "settings-pending-agents.json"),
    );
  /**
   * Agents created through this connection.
   *
   * `initialized` means the first bind was followed by a verified tier read. A
   * created agent that reconnects before that check keeps the flag, so the next
   * bind still states the safe starting tier instead of omitting the field and
   * letting an empty preference become the engine's default.
   */
  const port = {
    send: async (request: CommandRequest): Promise<CommandResult> => {
      try {
        return resultOf(await deps.invoke(callOf(request)));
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
  };

  const providers: ProviderSettingsActions = createProviderSettingsActions(port);
  // The three device-wide reads can meet a command channel that is still
  // dialling; only those reads are wrapped, never a write. See `settings-reads.ts`.
  const reads = createDeviceReads(providers, { generation: deps.generation });
  const session: SessionSettingsActions = createSessionSettings({
    send: port.send,
    changes: deps.changes,
    // The read retry must not re-enter a host the page did not stamp. This
    // accessor is the same one the scoped guards use, so the retry and the guard
    // cannot disagree about which connection is current.
    generation: deps.generation,
  });
  const hidden: HiddenTranscriptActions = createHiddenTranscripts(port);

  /** Whether a pair is still the one this shell is showing. */
  const scopeIsCurrent = (scope: SettingsActionScope, verified?: SettingsActionScope): boolean => {
    const current = verified ?? deps.currentScope();

    return (
      current !== null &&
      current.agentId === scope.agentId &&
      current.conversationId === scope.conversationId
    );
  };

  /** Whether a page's stamp is still the connection this process serves. */
  const generationIsCurrent = (generation: number): boolean => deps.generation() === generation;

  /** Whether an agent is still the one this shell is showing. */
  const agentIsCurrent = (agentId: string, verified?: SettingsActionScope): boolean =>
    (verified ?? deps.currentScope())?.agentId === agentId;

  /** The failure a stale pair gets from a scoped read/write. */
  const staleScope = <T>(phase: "read" | "save"): Settled<T> =>
    failed(phase, "the session changed before this request reached the engine");

  /**
   * The secrets and experiments verbs, over the same command port.
   *
   * The shared action drops the engine's plaintext pairs at its own boundary;
   * the helper adds the before/after fence on the agent and the connection
   * generation. The typed value a reader enters leaves this process once, inside
   * the apply request.
   */
  const advancedVerbs = createAdvancedSettingsActions({
    advanced: createAgentAdvancedSettings(port),
    generation: deps.generation,
    agentId: () => deps.currentScope()?.agentId ?? null,
    staleScope,
  });

  /** Start the recall adapter with the agent the scope checks authorised. */
  const recall = (agentId: string): RecallSettingsActions =>
    createRecallSettingsActions({ agentId, send: port.send });

  /** The passive-recall verbs, over the same port and the same agent. */
  const passiveRecall = (agentId: string): PassiveRecallVerbs =>
    createPassiveRecallVerbs({ agentId, send: port.send });

  /** The vector-index verbs, fenced on the same pair and connection. */
  const embedding = createEmbeddingSettingsVerbs({
    actionsFor: (agentId) => createEmbeddingSettingsActions({ agentId, send: port.send }),
    generation: deps.generation,
    currentScope: deps.currentScope,
  });

  /** Read the provider catalogue and project it for the page. */
  const readProviders = async (): Promise<Settled<readonly ProviderRow[]>> => {
    const result = await reads.listConnected();

    return result.ok
      ? { ok: true, value: providerRowsOf(result.value.providers) }
      : failed("read", result.error.message);
  };

  /** The shared session verbs the tier check needs, fenced to this connection. */
  const bindSession = {
    read: session.readSession,
    writeMode: session.writePermissionMode,
    generation: deps.generation,
  };

  // The first-conversation hand-off is shared with the ordinary entries, so a
  // conversation the rail creates is initialized by exactly the steps the
  // settings page runs. Its marker store is the one the send path reads.
  const first = createFirstConversation({
    bind: providers.bindAgent,
    pending,
    generation: deps.generation,
    bindSession,
    rememberConversation: deps.rememberConversation,
  });

  return {
    changes: deps.changes,

    context() {
      return { scope: deps.currentScope(), generation: deps.generation() };
    },

    readProviders,

    async connectProvider(request) {
      const apiKey = fieldOf(request.fields, "apiKey");
      const baseUrl = fieldOf(request.fields, "baseUrl");

      if (apiKey === null) {
        return failed("save", "an API key is required");
      }

      const others = Object.keys(request.fields).filter(
        (key) => key !== "apiKey" && key !== "baseUrl" && request.fields[key]?.trim() !== "",
      );

      if (others.length > 0) {
        return failed("save", "this provider requires a credential field this page cannot send");
      }

      const result = await providers.connect({
        providerId: request.providerId,
        apiKey,
        ...(baseUrl === null ? {} : { baseUrl }),
      });

      return result.ok
        ? { ok: true, value: providerRowsOf(result.value.providers) }
        : failed("save", result.error.message);
    },

    async disconnectProvider(request) {
      const result = await providers.disconnect({ providerId: request.providerId });

      return result.ok
        ? { ok: true, value: providerRowsOf(result.value.providers) }
        : failed("save", result.error.message);
    },

    readModels() {
      return readModelCatalogue(reads, deps.currentScope());
    },

    async readAgents() {
      const result = await reads.listAgents();

      if (!result.ok) return failed("read", result.error.message);

      const rows: AgentRow[] = result.value.map((agent) => ({
        id: agent.id,
        name: agent.name.trim() === "" ? null : agent.name,
        ...(agent.description === undefined ? {} : { description: agent.description }),
      }));

      return { ok: true, value: rows };
    },

    async createAgent(request: AgentCreateRequest) {
      const modelHandle = request.modelHandle?.trim() ?? "";

      if (modelHandle === "") {
        return failed("save", "a model from the catalogue is required to create an agent");
      }

      const result = await providers.createAgentPreset({
        modelHandle,
        personality: request.personality,
      });

      // The engine's own words when it gave any: `message` prefixes them with
      // "the engine refused request <id>", which buries the actionable reason.
      if (!result.ok) return failed("save", result.error.engineText ?? result.error.message);

      // Record before the id leaves this process: a crash after the reply but
      // before the first bind must still make the next bind initialize the tier.
      if (!(await pending.add(result.value.agentId))) {
        const removed = await discardCreatedAgent(deps.invoke, result.value.agentId);

        if (removed) {
          return failed(
            "save",
            "the new agent's safe tier could not be recorded, so the new agent was removed",
          );
        }

        // The delete failed too. Keep the in-process marker so this run still
        // refuses to bind the agent without stating the safe tier, and retry the
        // durable record once. If that retry also fails, the id was never shown:
        // the only residual path is a later launch listing an agent this run
        // could not initialize, which is reported rather than hidden.
        first.noteCreated(result.value.agentId);
        const recorded = await pending.add(result.value.agentId);

        deps.log?.("settings.pending.unrecorded", { recorded });

        return failed(
          "save",
          recorded
            ? "the new agent's safe tier was recorded on retry; the new agent was not exposed"
            : "the new agent was created but its safe tier could not be recorded; it stays marked for safe initialization in this run",
        );
      }

      first.noteCreated(result.value.agentId);

      return {
        ok: true,
        value: {
          agentId: result.value.agentId,
          name: result.value.name,
        },
      };
    },

    async readAllowAllNotice(agentId, verified) {
      if (!agentIsCurrent(agentId, verified)) {
        return failed("read", "the notice was requested for another agent");
      }

      try {
        return { ok: true, value: await notices.read(agentId) };
      } catch {
        return failed("read", "the notice record could not be read");
      }
    },

    async dismissAllowAllNotice(agentId, verified) {
      if (!agentIsCurrent(agentId, verified)) {
        return failed("save", "the notice was dismissed for another agent");
      }

      try {
        const state = await notices.dismiss(agentId);

        return state === "unreadable"
          ? failed("save", "the notice record could not be written")
          : { ok: true, value: state };
      } catch {
        return failed("save", "the notice record could not be written");
      }
    },

    async readSession(request, verified) {
      if (!scopeIsCurrent(request.scope, verified) || !generationIsCurrent(request.generation)) {
        return staleScope("read");
      }

      const result = await session.readSession(request);

      return result.ok ? { ok: true, value: result.value } : result;
    },

    async writeCwd(request, verified) {
      if (!scopeIsCurrent(request.scope, verified) || !generationIsCurrent(request.generation)) {
        return staleScope("save");
      }

      const result = await session.writeCwd(request);

      return result.ok ? { ok: true, value: result.value } : result;
    },

    async writeToolset(request, verified) {
      if (!scopeIsCurrent(request.scope, verified) || !generationIsCurrent(request.generation)) {
        return {
          ok: false,
          failure: {
            phase: "save",
            code: "invalid-scope",
            detail: "the requested conversation or connection is no longer active",
          },
        };
      }

      return session.writeToolset(request);
    },

    async writePermissionMode(request, verified) {
      if (!scopeIsCurrent(request.scope, verified) || !generationIsCurrent(request.generation)) {
        return staleScope("save");
      }

      // The shared action refuses an unsupported tier before sending. Checking
      // it here as well makes the refusal a page failure rather than a decode
      // the action performs twice; a value outside the four never reaches a
      // command.
      if (asPermissionMode(request.mode) === null) {
        return failed("save", "the requested permission tier is not one the engine accepts");
      }

      const result = await session.writePermissionMode(request);

      return result.ok ? { ok: true, value: result.value } : result;
    },

    async recallRead(scope, generation, verified) {
      if (!scopeIsCurrent(scope, verified) || !generationIsCurrent(generation)) {
        return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } };
      }

      const actions = recall(scope.agentId);

      const result = await actions.readStatus(scope);

      return result.ok
        ? { ok: true, status: recallStatusOf(result.value) }
        : {
            ok: false,
            error: { code: result.error.reason, message: result.error.message },
          };
    },

    async recallSetEnabled(scope, enabled, generation, verified) {
      if (!scopeIsCurrent(scope, verified) || !generationIsCurrent(generation)) {
        return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } };
      }

      const actions = recall(scope.agentId);

      const result = await actions.setEnabled(scope, enabled);

      return result.ok
        ? {
            ok: true,
            ...(result.value.buildStarted === null ? {} : { started: result.value.buildStarted }),
            ...(result.value.reason === null ? {} : { reason: result.value.reason }),
          }
        : { ok: false, error: { code: result.error.reason, message: result.error.message } };
    },

    async recallBuild(scope, full, generation, verified) {
      if (!scopeIsCurrent(scope, verified) || !generationIsCurrent(generation)) {
        return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } };
      }

      const actions = recall(scope.agentId);

      const result = await actions.build(scope, { full });

      return result.ok
        ? {
            ok: true,
            started: result.value.started,
            ...(result.value.reason === null ? {} : { reason: result.value.reason }),
          }
        : { ok: false, error: { code: result.error.reason, message: result.error.message } };
    },

    async recallCancel(scope, generation, verified) {
      if (!scopeIsCurrent(scope, verified) || !generationIsCurrent(generation)) {
        return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } };
      }

      const actions = recall(scope.agentId);

      const result = await actions.cancel(scope);

      // The acknowledgement only says the request was accepted; the next status
      // read is the outcome, and a cancel can be refused while the build keeps
      // running. The panel is therefore given no result it could draw as done.
      return result.ok
        ? { ok: true }
        : { ok: false, error: { code: result.error.reason, message: result.error.message } };
    },

    async hiddenList(agentId, generation, verified) {
      if (!agentIsCurrent(agentId, verified) || !generationIsCurrent(generation)) {
        return { ok: false, error: { code: "invalid-scope", message: "another agent is shown" } };
      }

      const result = await hidden.list({ agentId });

      if (!result.ok) {
        return { ok: false, error: { code: result.failure.code, message: result.failure.message } };
      }

      return { ok: true, conversations: result.conversations.map(hiddenSummaryOf) };
    },

    async hiddenRead(agentId, conversationId, generation, verified) {
      // A hidden record is by definition not the live conversation: checking the
      // requested id against the bound pair would refuse every real transcript.
      // The agent and connection are the boundary; the shared read still proves
      // the record belongs to this agent and is hidden before returning a page.
      if (!agentIsCurrent(agentId, verified) || !generationIsCurrent(generation)) {
        return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } };
      }

      const result = await hidden.read({ agentId, conversationId });

      if (!result.ok) {
        return { ok: false, error: { code: result.failure.code, message: result.failure.message } };
      }

      let blocks: readonly import("@haruyuki/protocol").Block[];

      try {
        blocks = mapMessageListPage(result.page).blocks;
      } catch {
        return {
          ok: false,
          error: { code: "unreadable-page", message: "the record's messages could not be read" },
        };
      }

      const conversation: HiddenConversationRecord = {
        ...hiddenSummaryOf(result.conversation),
        blocks,
      };

      return { ok: true, conversation };
    },

    bindAgent(agentId) {
      return first.bind(agentId);
    },

    // The secrets and experiment groups, built over the same connection. Their
    // before/after agent and generation fence lives in the helper module.
    ...advancedVerbs,

    embedding,

    passiveRecall,
    recallCorpus: (agentId) => createRecallCorpusVerbs({ agentId, send: port.send }),

    initializeConversation(agentId, conversationId, zeroHistory) {
      return first.initialize(agentId, conversationId, zeroHistory);
    },
  };
}

/** The file the notice acknowledgements live in, beside the app's settings. */
export function noticePathFor(userData: string): string {
  return path.join(userData, "settings-notices.json");
}

/** The file the created-but-uninitialized agent ids live in. */
export function pendingAgentsPathFor(userData: string): string {
  return path.join(userData, "settings-pending-agents.json");
}
