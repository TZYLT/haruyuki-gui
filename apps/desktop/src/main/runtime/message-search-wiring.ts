/**
 * The desktop's composition of the shared message search.
 *
 * Why this module exists
 *   `registerMessageSearchIpc` owns attribution: it re-resolves the pane claim,
 *   builds the runtime scope from it, and classifies the answer. What it
 *   deliberately does not own is the command client, and a capability literal
 *   written in a shell file is the wiring smell the capability gate refuses. This
 *   module is the seam between the two: it composes the shared search action over
 *   the lifecycle's command invoker and registers the route, so
 *   `main/services.ts` names one function and stays inside its size budget.
 *
 * Why the capability name comes from core
 *   `MESSAGE_SEARCH_CAPABILITY` is exported by the engine client's barrel, the
 *   one table that may spell a capability. No capability name or wire id appears
 *   below: the sender only turns the action's transport request into the command
 *   envelope and folds the reply back into the port's shape. The body keeps the
 *   command's documented body spelling because the command layer forwards it
 *   verbatim.
 *
 * What the sender refuses to invent
 *   The action hands over a request whose runtime was already the verified
 *   claim's. A widened search has no agent, and the command layer picks its
 *   scoped connection by agent, so there is no connection to send it on: the
 *   sender answers `REJECTED` instead of choosing a channel the caller did not
 *   name. The widening is also gated twice, by the route before the action runs
 *   and by the action's own port; both read the same host policy function, so a
 *   surface cannot widen through one door and not the other.
 *
 * What a failure keeps
 *   The command layer can fail with its own codes and the engine client can fail
 *   with its seven. The action's port only accepts the latter, so the five
 *   command-layer codes are classified here: a missing channel is
 *   `NOT_CONNECTED`, an unknown capability is `UNKNOWN_COMMAND`, and a call the
 *   layer refused before sending is `REJECTED`. The engine's own sentence
 *   (`engineText`) travels beside the code untouched and is never parsed.
 *
 * How the widening is authorized
 *   The composition may hand over the host's permission port for the current
 *   home instead of a ready-made predicate. The standard rule turns it into the
 *   one function both gates read -- the route before the action runs and the
 *   action's own port -- so a surface cannot widen through one door and be
 *   refused by the other for a different reason. The rule is composed once per
 *   registration and reads the home on each call, so a home switch is
 *   re-evaluated rather than inheriting the previous home's grant.
 *
 * Why returned hits are re-checked
 *   The route forwards a settled reading without rebuilding its hits, and a
 *   surface navigates by the triple a hit names. The reading handed to the route
 *   is therefore filtered once through the same rule the other shell uses: a hit
 *   that cannot prove agent, conversation and message is dropped and counted,
 *   not shown under a guessed owner.
 */

import {
  createMessageSearch,
  MESSAGE_SEARCH_CAPABILITY,
  type EngineClientError,
  type MessageSearchPorts,
  type MessageSearchRequest,
  type MessageSearchTransportReply,
  type MessageSearchWireRequest,
} from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";
import { dialog } from "electron";

import type {
  MessageSearchAppliedScope,
  MessageSearchBinding,
  MessageSearchClaimRegistry,
  MessageSearchIpcMain,
  MessageSearchScopeFrameKind,
  MessageSearchScopePort,
  MessageSearchScopeQuery,
  MessageSearchSenderLedger,
} from "./message-search-ipc.js";
import { registerMessageSearchIpc } from "./message-search-ipc.js";
import { publishedDraftHome } from "./draft-home-runtime.js";
import { currentSettingsGeneration } from "./settings-actions-ipc.js";
import {
  createSearchAllAgentsPolicy,
  searchReadingWithAttributableHits,
  type SearchAllAgentsPolicyPorts,
} from "./search-all-agents-policy.js";
import {
  checkSearchHitOpening,
  createHostAgentLister,
  createSearchScopeControl,
  readSearchHitTarget,
  sameSearchScope,
  type EngineFacts,
  type HostAgentListing,
  type SearchPair,
  type SearchScope,
  type SettledSearchFacts,
} from "./search-scope.js";
import { runRestrictedSearch } from "./search-scope-run.js";

/** The optional policy and diagnostic sink; absent means not granted and silent. */
export interface MessageSearchWiringOptions {
  /**
   * Whether the host authorizes searching every agent.
   *
   * Absent means not granted. The same function is handed to the route and to the
   * action, so the two checks cannot disagree.
   */
  readonly allAgentsAllowed?: () => boolean;
  /**
   * The host's own grant rule, as the permission port for the current home.
   *
   * Used only when `allAgentsAllowed` is absent, so a composition that already
   * composed the rule keeps precedence. The factory reads the home on every
   * search and answers `false` when the home is unknown, the port is absent or
   * the port throws, so an unanswerable host never widens.
   */
  readonly allAgentsPolicy?: SearchAllAgentsPolicyPorts;
  /**
   * The restricted-set composition, when a surface is asked for one.
   *
   * Every member is a host fact this module already reads in production; a test
   * passes its own instead of standing up an engine, a dialog and a home. Absent
   * members fall back to the module's own sources, so the composition root names
   * this wiring once and passes nothing.
   */
  readonly scope?: MessageSearchScopeWiringOptions;
  /** Diagnostic sink; codes only, never a query. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** Where the restricted-set composition reads the four host facts it needs. */
export interface MessageSearchScopeWiringOptions {
  /** The engine home and generation in force, or `null` when not known. */
  readonly facts?: () => EngineFacts | null;
  /** Reads the agents the home in force lists; overridden by a test. */
  readonly listAgents?: () => Promise<HostAgentListing>;
  /** Shows a confirmation sentence; a `false` answer changes nothing. */
  readonly confirm?: (text: string) => Promise<boolean>;
}

/** The refusal for a widened search, which has no agent connection to use. */
const NO_AGENT_CONNECTION: EngineClientError = {
  code: "REJECTED",
  detail: "a search that names no agent has no pane connection to run on",
};

/** The refusal for an accepted receipt where a correlated answer was owed. */
const NO_ANSWER: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the search command reported acceptance where an answer was owed",
};

/**
 * Read one action request as the command envelope's body.
 *
 * The runtime stays out of the body: it is the envelope's sibling, and the
 * command layer writes it there. Field names keep the wire's spelling because
 * the body is forwarded verbatim.
 *
 * @param request the action's transport request
 * @returns the body the command layer forwards
 */
function bodyOf(request: MessageSearchWireRequest): Record<string, unknown> {
  return {
    query: request.query,
    search_mode: request.search_mode,
    limit: request.limit,
    ...(request.start_date === undefined ? {} : { start_date: request.start_date }),
    ...(request.end_date === undefined ? {} : { end_date: request.end_date }),
    ...(request.conversation_id === undefined ? {} : { conversation_id: request.conversation_id }),
    ...(request.all_agents === undefined ? {} : { all_agents: request.all_agents }),
  };
}

/**
 * Classify one command failure for the search action's port.
 *
 * The engine client's codes pass through unchanged. The five command-layer codes
 * have no meaning on the search port, so each is mapped to the client code that
 * names the same fact; the command layer's own sentence is kept as `detail`.
 *
 * @param reply the failed command reply
 * @returns the classified failure the port reports
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the search",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the search request");
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the action's classification sees the real one.
      return withText(reply.code, reply.detail ?? "the command layer refused the search request");
  }
}

/**
 * Build the action's sender over the lifecycle's command invoker.
 *
 * @param command the command invoker
 * @returns the port the shared action sends through
 */
function senderOf(command: {
  invoke(call: unknown): Promise<CommandReply>;
}): MessageSearchPorts["send"] {
  return async (request): Promise<MessageSearchTransportReply> => {
    const agentId = request.runtime.agent_id;

    // A widened search has no agent. The command layer addresses its connection
    // by agent, so sending anyway would pick a channel nobody named.
    if (agentId === undefined) return { ok: false, error: NO_AGENT_CONNECTION };

    const reply = await command.invoke({
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: bodyOf(request),
      runtime: { agent_id: agentId, conversation_id: request.runtime.conversation_id ?? "" },
    });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    // The search is a request/response capability, so `accepted` is a contract
    // violation, not a result: nothing arrived that the decoder could read.
    return reply.completion === "answered"
      ? { ok: true, response: reply.data }
      : { ok: false, error: NO_ANSWER };
  };
}

/* ------------------------------------------------------------------------- */
/* The restricted-set composition                                            */
/* ------------------------------------------------------------------------- */

/** The app-modal confirmation's title. */
const SCOPE_DIALOG_TITLE = "Search scope";

/** The confirmation's apply button; a dismissal is the cancel button. */
const SCOPE_APPLY_LABEL = "Search these agents";

/** The confirmation's cancel label, first in the dialog's button array. */
const SCOPE_CANCEL_LABEL = "Cancel";

/** The longest agent id one scope frame may name. */
const MAX_SCOPE_AGENT_ID_CHARS = 512;

/** A scope frame whose selection this build cannot read. */
const SCOPE_UNREADABLE_TEXT = "The scope request could not be read.";

/** @param pair a verified pane pair @returns the key its settled answer is stored under */
function pairKeyOf(pair: MessageSearchBinding): string {
  return JSON.stringify([pair.agentId, pair.conversationId]);
}

/**
 * Read the home and connection generation this process is serving.
 *
 * The two facts are the ones every other host feature fences with: the runtime's
 * active draft home and the connection generation the settings routes read. Read
 * together here so a scope confirmed under one engine cannot be applied to the
 * next one.
 *
 * @returns the facts, or `null` before a home is active
 */
function hostFactsOfModules(): EngineFacts | null {
  const scope = publishedDraftHome();

  if (scope === null || scope.home.trim() === "") return null;

  return { home: scope.home, generation: currentSettingsGeneration() };
}

/**
 * Ask the reader to confirm one scope sentence in a native dialog.
 *
 * A dialog that throws, or a dismissal, answers `false`: only the apply button
 * widens anything, and an unanswerable host must never read as consent.
 *
 * @param text the sentence naming every agent the scope would cover
 * @returns whether the reader pressed apply
 */
async function confirmWithNativeDialog(text: string): Promise<boolean> {
  try {
    const { response } = await dialog.showMessageBox({
      type: "question",
      title: SCOPE_DIALOG_TITLE,
      message: text,
      buttons: [SCOPE_CANCEL_LABEL, SCOPE_APPLY_LABEL],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });

    return response === 1;
  } catch {
    return false;
  }
}

/** What one restricted-set composition is built from. */
interface SearchScopeComposition {
  /** The shell's command path. */
  readonly command: { invoke(call: unknown): Promise<CommandReply> };
  /** The shared search action the single-agent path already uses. */
  readonly action: ReturnType<typeof createMessageSearch>;
  /** The home and generation in force. */
  readonly facts: () => EngineFacts | null;
  /** Reads the agents the home in force lists. */
  readonly listAgents: () => Promise<HostAgentListing>;
  /** Shows the confirmation sentence. */
  readonly confirm: (text: string) => Promise<boolean>;
  /** Diagnostic sink. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** @param scope one applied scope @returns its covered agent ids */
function idsOf(scope: SearchScope): readonly string[] {
  return scope.kind === "single" ? [scope.agentId] : scope.agentIds;
}

/** @param failure a listing failure @returns the host's sentence naming it */
function listingFailureText(failure: { readonly reason: string; readonly detail: string }): string {
  return `The agents this window may search could not be read (${failure.reason}: ${failure.detail}).`;
}

/**
 * Compose the restricted-set port the search route answers through.
 *
 * The policy, the listing read and the fan-out are separate modules; this
 * function is where the window's four facts are handed to them. It owns only
 * what neither module can: the map of settled answers an open is re-checked
 * against, and the reading of the scope frames' payloads.
 *
 * @param inputs the command path, the action and the host facts
 * @returns the port the route holds
 */
function composeSearchScope(inputs: SearchScopeComposition): MessageSearchScopePort {
  const control = createSearchScopeControl({
    facts: inputs.facts,
    listAgents: inputs.listAgents,
    confirm: inputs.confirm,
    log: inputs.log,
  });

  /**
   * The facts each pane's last settled answer belongs to.
   *
   * Keyed by the verified pair because an open names a row the page is drawing,
   * and the only search that row can belong to is the last one that settled for
   * that pane. A newer answer replaces it; a pane that never searched is absent.
   */
  const settled = new Map<string, SettledSearchFacts>();

  /** @param pair the verified pair @returns the current scope, or `null` */
  function currentScopeOf(pair: SearchPair): SearchScope | null {
    const snapshot = control.snapshot(pair);

    switch (snapshot.kind) {
      case "single":
        return { kind: "single", agentId: snapshot.agentId };
      case "restricted":
        return { kind: "restricted", agentIds: snapshot.agentIds };
      default:
        return null;
    }
  }

  /** @returns the host facts, or `null` when the getter failed */
  function safeFacts(): EngineFacts | null {
    try {
      return inputs.facts();
    } catch {
      return null;
    }
  }

  /**
   * Record one settled answer's facts, so a later open is re-checked against it.
   *
   * @param binding the verified pair @param scope the scope it was sent under
   * @param facts the connection it was sent under
   */
  function remember(binding: MessageSearchBinding, scope: SearchScope, facts: EngineFacts): void {
    settled.set(pairKeyOf(binding), {
      scope,
      home: facts.home,
      generation: facts.generation,
    });
  }

  /** @param query the reader's search fields @param agentId one agent @returns the request */
  function requestFor(
    query: MessageSearchScopeQuery,
    agentId: string,
    conversationId: string,
  ): MessageSearchRequest {
    return {
      query: query.query,
      ...(query.searchMode === undefined ? {} : { searchMode: query.searchMode }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.startDate === undefined ? {} : { startDate: query.startDate }),
      ...(query.endDate === undefined ? {} : { endDate: query.endDate }),
      runtime: { agentId, conversationId },
    };
  }

  /**
   * Answer one scope frame.
   *
   * @param kind the frame's family @param raw the frame @param binding the pair
   * @returns the host's answer
   */
  async function handle(
    kind: MessageSearchScopeFrameKind,
    raw: unknown,
    binding: MessageSearchBinding,
  ): Promise<unknown> {
    if (kind === "scope.list") {
      const listing = await inputs.listAgents();

      if (!listing.ok) {
        inputs.log("SEARCH_SCOPE_LISTING_FAILED", { reason: listing.reason });

        return { ok: false, code: "refused", message: listingFailureText(listing) };
      }

      const snapshot = control.snapshot(binding);

      return {
        ok: true,
        agents: listing.agents,
        selected: snapshot.kind === "restricted" ? snapshot.agentIds : [],
      };
    }

    if (kind === "scope.choose") {
      const record =
        typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
      const rawIds = record["agentIds"];

      // No count ceiling here, on purpose. The page can now submit the whole
      // listing in one request, and how long that list is belongs to the home,
      // not to this build. The width is also not a cost: the policy intersects
      // the ids with the home's own listing before anything is searched, so a
      // long request cannot fan out past the agents the host may read. A frame
      // that is not a list of ids is still unreadable and says exactly that.
      if (!Array.isArray(rawIds)) {
        return { ok: false, code: "invalid-request", message: SCOPE_UNREADABLE_TEXT };
      }

      const agentIds: string[] = [];

      for (const value of rawIds) {
        if (
          typeof value !== "string" ||
          value.trim() === "" ||
          value.length > MAX_SCOPE_AGENT_ID_CHARS
        ) {
          return { ok: false, code: "invalid-request", message: SCOPE_UNREADABLE_TEXT };
        }

        agentIds.push(value);
      }

      const outcome = await control.widen(binding, agentIds);

      if (outcome.status === "widened") {
        return { ok: true, changed: true, selected: outcome.selected, message: null };
      }

      if (outcome.status === "unchanged") {
        return { ok: true, changed: false, selected: outcome.selected, message: null };
      }

      inputs.log("SEARCH_SCOPE_CHOOSE_REFUSED", { reason: outcome.reason });

      return {
        ok: false,
        code:
          outcome.reason === "stale"
            ? "stale"
            : outcome.reason === "empty-selection"
              ? "invalid-request"
              : "refused",
        message: outcome.message,
      };
    }

    const verdict = checkSearchHitOpening(
      raw,
      settled.get(pairKeyOf(binding)) ?? null,
      safeFacts(),
      currentScopeOf(binding),
    );

    if (verdict.ok) return { ok: true };

    inputs.log("SEARCH_SCOPE_OPEN_REFUSED", { reason: verdict.reason });

    return {
      ok: false,
      code:
        verdict.reason === "unreadable"
          ? "invalid-request"
          : verdict.reason === "out-of-scope"
            ? "refused"
            : "stale",
      message: verdict.message,
    };
  }

  return {
    applied(binding: MessageSearchBinding): MessageSearchAppliedScope {
      const snapshot = control.snapshot(binding);

      if (snapshot.kind === "single") return { kind: "single", agentId: snapshot.agentId };
      if (snapshot.kind === "unstable") return { kind: "unstable" };

      const facts = safeFacts();

      // A chosen set is only runnable under a connection the host can name:
      // without one the answer is `unstable`, never a silent single-agent search.
      if (facts === null) return { kind: "unstable" };

      return {
        kind: "restricted",
        agentIds: snapshot.agentIds,
        home: facts.home,
        generation: facts.generation,
      };
    },

    async runRestricted(
      binding: MessageSearchBinding,
      scope: {
        readonly agentIds: readonly string[];
        readonly home: string;
        readonly generation: number;
      },
      query: MessageSearchScopeQuery,
    ) {
      const outcome = await runRestrictedSearch({
        search: (request) => inputs.action.search(request),
        requestOf: (agentId, conversationId) => requestFor(query, agentId, conversationId),
        conversationId: binding.conversationId,
        scope: { kind: "restricted", agentIds: scope.agentIds },
        home: scope.home,
        generation: scope.generation,
        facts: safeFacts,
        current: () => currentScopeOf(binding),
      });

      if (outcome.ok) {
        remember(
          binding,
          { kind: "restricted", agentIds: scope.agentIds },
          {
            home: scope.home,
            generation: scope.generation,
          },
        );

        return { ok: true, reading: outcome.reading };
      }

      return { ok: false, failure: outcome.failure };
    },

    noteSettled(binding: MessageSearchBinding): void {
      const facts = safeFacts();
      const scope = currentScopeOf(binding);

      if (facts === null || scope === null) return;

      remember(binding, scope, facts);
    },

    handle,
  };
}

/**
 * Compose the shared action and register the renderer route.
 *
 * The four required facts are positional rather than one object so the
 * composition root can name them in one line beside its other registrars; the
 * size gate on that file leaves no room for a wrapped literal. The optional
 * policy and sink stay in an object because absent is the normal case.
 *
 * @param ipc the process's `ipcMain`
 * @param command the command invoker the lifecycle hosts
 * @param bindings the pane claims this process has verified
 * @param ledger the sender identity and document generation a claim is re-read through
 * @param options the widening policy, the restricted-set composition and the sink
 * @returns the channel's disposer; a second call removes nothing
 */
export function registerMessageSearchWiring(
  ipc: MessageSearchIpcMain,
  command: { invoke(call: unknown): Promise<CommandReply> },
  bindings: MessageSearchClaimRegistry,
  ledger: MessageSearchSenderLedger,
  options: MessageSearchWiringOptions = {},
): () => void {
  const policy =
    options.allAgentsAllowed ??
    (options.allAgentsPolicy === undefined
      ? undefined
      : createSearchAllAgentsPolicy(options.allAgentsPolicy));

  const action = createMessageSearch({
    send: senderOf(command),
    ...(policy === undefined ? {} : { allAgentsAllowed: policy }),
  });

  const log = options.log ?? ((): void => undefined);
  const facts = options.scope?.facts ?? hostFactsOfModules;
  const scope = composeSearchScope({
    command,
    action,
    facts,
    listAgents:
      options.scope?.listAgents ??
      createHostAgentLister({ invoke: (call) => command.invoke(call), facts, log }),
    confirm: options.scope?.confirm ?? confirmWithNativeDialog,
    log,
  });

  return registerMessageSearchIpc({
    ipc,
    bindings,
    ledger,
    search: async (request) => {
      const outcome = await action.search(request);

      // The route does not rebuild the hits it forwards, and a surface opens one
      // by its triple: filter the reading at the last place that can see both
      // the action's answer and the route's contract.
      return outcome.ok
        ? { ok: true, reading: searchReadingWithAttributableHits(outcome.reading) }
        : outcome;
    },
    scope,
    ...(policy === undefined ? {} : { allAgentsAllowed: policy }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });
}
