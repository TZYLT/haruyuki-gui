/**
 * Which agent and conversation the shell shows, and where that answer is kept.
 *
 * The conversation page can read history only if it names a pair the engine knows, and
 * nothing on the boot path may invent one: an agent id belongs to the engine, and a
 * conversation the engine does not have answers with an error rather than an empty page.
 * `agent.list` and `conversation.list` are the engine's own answers to the question, so
 * this module is the one place that asks them and the one place that reads the replies.
 *
 * Which conversation
 *   The engine's agent-direct conversation is named `default`: a history read scopes it
 *   with the agent's id (`conversation_id: "default"` plus `query.agent_id`), and the
 *   generated fixture home stores its transcript under exactly that id. That id is a
 *   convention of the engine, not a row: the conversation listing returns an agent's
 *   *named* conversations and leaves the default one out, so a pair chosen from the
 *   list's rows could only ever be some conversation other than the default. The list is
 *   still asked -- an agent whose conversations cannot be listed is not one the shell can
 *   read history for -- but the answer is the id above, and a failed list is recorded as
 *   "no conversation".
 *
 * Why the first agent, and not a remembered one
 *   The runtime state remembers the app version, an external engine and an engine home;
 *   it remembers no agent. The first agent the engine lists is the only honest choice
 *   left -- adding a remembered agent, or a "preferred" one, would be a preference the
 *   user never stated and a second place that decides what the shell shows. When a user
 *   action does choose an agent, that choice is a different feature and a different
 *   store; it must not appear here as a fallback.
 *
 * Why a failure is recorded, not retried
 *   There is one attempt per ready engine. A retry loop would turn a broken engine into
 *   a busy status channel, and a retry after the engine answered "no agents" would be
 *   asking a question whose answer is already final. So "no pair" is a value: the status
 *   says so, the page says history is unavailable, and a new attempt happens only when a
 *   new engine becomes ready.
 *
 * Why the pair is remembered here as well as published
 *   A window created later has to paint the pair on its first frame, before it can ask
 *   the status channel, and the boot URL is built by a caller that knows nothing about
 *   the engine. This module's memory is that one value; the status channel and the boot
 *   URL read the same cell instead of resolving the engine twice.
 */

import {
  firstListedAgent,
  isReloadCommand,
  listedConversations,
  soleLegacyDefaultDraftAgent,
  type CommandCall,
  type CommandReply,
  type RuntimeScope,
} from "@haruyuki/core";

import type { RuntimeConversation } from "../../shared/runtime.js";

/** The engine's id for an agent's primary conversation (agent-direct mode). */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * One command, as the runtime issues it.
 *
 * Structural rather than the command service's own type: the runtime needs one call
 * shape, and the composition root is the only place that knows which client answers it.
 */
export type ConversationCommandInvoker = (call: CommandCall) => Promise<CommandReply>;

/**
 * Which agent and conversation a listing answer names.
 *
 * Both pickers are the shared ones: the selection rule is a fact about the
 * engine's listings rather than of this process, so it lives in
 * `@haruyuki/core` and this module keeps only the calls. `firstListedAgent` is
 * re-exported under the name this module's callers already import.
 */
export { firstListedAgent };

/**
 * The agent the engine lists, when it lists exactly one.
 *
 * The draft read path may attribute an unowned `default` draft only when the
 * host knows a single real agent, so this is the fact provider for that
 * judgement rather than a second copy of it: whether one agent is enough is
 * decided by {@link soleLegacyDefaultDraftAgent}, which the verdict reads too.
 *
 * @param invoke the one command client the shell has
 * @returns the sole agent's id, or `null` when the listing names none or several
 */
export async function readOnlyAgentId(invoke: ConversationCommandInvoker): Promise<string | null> {
  const reply = await ask(invoke, "agent.list", {});
  if (reply === null || !reply.ok || reply.completion !== "answered") return null;
  const data = reply.data;
  const agents = typeof data === "object" && data !== null && "agents" in data ? data.agents : null;
  if (!Array.isArray(agents)) return null;
  return soleLegacyDefaultDraftAgent(agents.length, firstListedAgent(reply));
}

/**
 * Map the two replies to the pair the shell shows.
 *
 * @param agentsReply the `agent.list` answer
 * @param conversationsReply the `conversation.list` answer for that agent
 * @returns the pair, or `null` when either answer rules one out
 */
export function mapConversationIdentity(
  agentsReply: CommandReply,
  conversationsReply: CommandReply,
): RuntimeConversation | null {
  const agentId = firstListedAgent(agentsReply);

  if (agentId === null) return null;

  // The reply's rows are not the pair (see the module note), so the second answer is read
  // for whether it answered at all: an engine that cannot list this agent's conversations
  // is not one whose history the page should be told to read.
  if (listedConversations(conversationsReply) === null) return null;

  return { agentId, conversationId: DEFAULT_CONVERSATION_ID };
}

/**
 * Ask the engine which agent and conversation to show.
 *
 * @param invoke the one command client the shell has
 * @returns the pair, or `null` when the engine names no agent or the question failed
 */
export async function resolveShellConversation(
  invoke: ConversationCommandInvoker,
): Promise<RuntimeConversation | null> {
  const agentsReply = await ask(invoke, "agent.list", {});

  if (agentsReply === null) return null;

  const agentId = firstListedAgent(agentsReply);

  if (agentId === null) return null;

  const conversationsReply = await ask(invoke, "conversation.list", {
    query: { agent_id: agentId },
  });

  if (conversationsReply === null) return null;

  return mapConversationIdentity(agentsReply, conversationsReply);
}

/** The pair a later window can hand its renderer, before it can ask anything. */
let remembered: RuntimeConversation | null = null;

/**
 * Remember the pair the runtime settled on.
 *
 * `null` is a real answer ("the engine named none") and replaces an earlier pair: the
 * next window must not paint a conversation the current engine does not have.
 *
 * @param pair the settled pair, or `null` when there is none
 */
export function rememberShellConversation(pair: RuntimeConversation | null): void {
  remembered = pair;
}

/** @returns the pair the runtime last settled on, or `null` when it settled on none */
export function currentShellConversation(): RuntimeConversation | null {
  return remembered;
}

/**
 * One pane's claimed binding: which conversation a tab says it is showing.
 *
 * Why a claim exists at all
 *   `event.sender` names a window. Two split panes in one window arrive over the
 *   same `WebContents`, so a request that has to act on "the conversation this
 *   pane shows" has nothing to name it by. A claim is that name: a pane states
 *   its pair, the main process verifies the pair against what the engine reports
 *   and records it under the window's generation, and later requests present the
 *   token instead of the pair.
 *
 * Why the token and not the pair
 *   A pair in a request body is an assertion the main process cannot attribute.
 *   A token names one record written at one moment of one window's life, so a
 *   stale claim, a claim from a replaced renderer, and a claim for another pane
 *   are three distinguishable refusals instead of one unverifiable claim.
 */
export interface PaneBinding {
  /** The opaque value the renderer presents; meaningless outside this process. */
  readonly token: string;
  /** The verified owner. */
  readonly agentId: string;
  /** The verified conversation. */
  readonly conversationId: string;
  /** The renderer generation the claim was made in. */
  readonly generation: number;
  /** The tab that claimed it, for revocation and diagnostics only. */
  readonly tabId: string;
}

/** What a claim request says. Every field is read from an untrusted payload. */
export interface PaneClaimRequest {
  /** The window the request arrived from, named by the caller's own identity. */
  readonly senderKey: string;
  /** The renderer generation current when the request arrived. */
  readonly generation: number;
  /** The pane's own tab id. */
  readonly tabId: string;
  /** The agent the pane says owns its conversation. */
  readonly agentId: string;
  /** The conversation the pane says it shows. */
  readonly conversationId: string;
}

/** The outcome of one claim: a token, or the reason none was issued. */
export type PaneClaimResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: "unverified-target" | "not-ready" };

/**
 * The registry of claims for one process lifetime.
 *
 * Held by the main process and never mirrored into the renderer: the renderer
 * learns only the token, and the token alone resolves nothing without the window
 * it was issued to.
 */
export interface PaneBindingRegistry {
  /** Verify one stated pair and record it; replaces the tab's previous claim. */
  claim(request: PaneClaimRequest): Promise<PaneClaimResult>;
  /** Resolve a token presented by one window in one generation. */
  resolve(senderKey: string, generation: number, token: string): PaneBinding | null;
  /** Drop one token, whatever tab holds it. */
  release(token: string): void;
  /** Drop every claim one window made, in one generation or all of them. */
  releaseSender(senderKey: string, generation?: number): void;
  /**
   * Drop every claim.
   *
   * Called when the engine is replaced: a verified pair was verified against an
   * engine that no longer exists, and the next engine's first device frame may
   * describe a different set of conversations entirely.
   */
  revokeAll(reason: string): void;
  /**
   * Every distinct pair a live claim names.
   *
   * The reload advertisement has to be re-requested after an engine handover, and
   * "which panes are still open" is the registry's fact rather than the caller's.
   * One entry per pair: two panes on one conversation are one request, because the
   * engine's answer is per agent and per conversation, not per pane.
   */
  pairs(): readonly { readonly agentId: string; readonly conversationId: string }[];
}

/**
 * One inbound sender, as much of it as this module needs.
 *
 * Structural rather than Electron's `WebContents`: the ledger below is pure
 * bookkeeping and a test drives it with three methods, so importing the Electron
 * type here would buy nothing and cost every test an Electron-shaped double.
 */
export interface PaneSender {
  /** Stable for the renderer process's lifetime, and across a document reload. */
  readonly id: number;
  /** Subscribe to one lifecycle event; Electron's own emitter shape. */
  on(event: "did-start-navigation" | "destroyed", listener: () => void): unknown;
}

/** The identity one request is attributed to, and the document generation it is in. */
export interface SenderLedger {
  /**
   * The key one sender's claims are filed under, or `null` for an unusable sender.
   *
   * Read from the object rather than supplied by the caller: a renderer that could
   * name its own sender key could present another window's claims.
   */
  keyOf(sender: unknown): string | null;
  /**
   * The generation this sender currently is.
   *
   * Advanced by the main process when the document changes -- a reload, a
   * navigation away and back -- never by anything the renderer says. A claim made
   * in generation N therefore cannot be spent in generation N+1, which is what
   * makes "the page was reloaded, so its old claims are gone" true without asking
   * the page.
   */
  generationOf(sender: unknown): number;
  /** Stop watching every sender; called when the shell is torn down. */
  dispose(): void;
}

/**
 * Build the sender ledger.
 *
 * Why the generation lives here
 *   The renderer generation a claim belongs to has to be a fact the main process
 *   owns. The renderer cannot be asked: the whole point of revoking on reload is
 *   that the document that made the claim is gone and cannot be trusted to say
 *   so. `did-start-navigation` on the sender is that fact, and it arrives whether
 *   or not the page cooperates.
 *
 * @param options told when one sender's document changed, so its claims can go
 * @returns the ledger the bind channel and the reload check share
 */
export function createSenderLedger(options: {
  readonly onLost: (senderKey: string) => void;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}): SenderLedger {
  const log = options.log ?? ((): void => undefined);

  /** Generation per sender id, and whether this module is already watching it. */
  const generations = new Map<number, number>();
  const watched = new Set<number>();
  /** Sender ids already reported as gone, so a later event adds nothing. */
  const gone = new Set<number>();

  /** @param sender a request's sender @returns its id, when it has one */
  function idOf(sender: unknown): number | null {
    if (typeof sender !== "object" || sender === null) return null;

    const id = (sender as { readonly id?: unknown }).id;

    return typeof id === "number" && Number.isInteger(id) && id >= 0 ? id : null;
  }

  /** Start watching one sender: a document change or a destroy ends its claims. */
  function watch(sender: unknown, id: number): void {
    if (watched.has(id) || gone.has(id)) return;

    const target = sender as PaneSender;

    if (typeof target.on !== "function") return;

    watched.add(id);

    const lost = (reason: string): void => {
      // A sender that reloads keeps its id and gets the next generation; one that
      // is destroyed never comes back, so the id is not reused for a different
      // window's claims.
      generations.set(id, (generations.get(id) ?? 0) + 1);

      if (reason === "destroyed") {
        gone.add(id);
        watched.delete(id);
      }

      log("PANE_SENDER_LOST", { reason, generation: generations.get(id) });
      options.onLost(String(id));
    };

    target.on("did-start-navigation", () => {
      lost("navigation");
    });
    target.on("destroyed", () => {
      lost("destroyed");
    });
  }

  return {
    keyOf(sender) {
      const id = idOf(sender);

      return id === null ? null : String(id);
    },

    generationOf(sender) {
      const id = idOf(sender);

      if (id === null) return 0;

      watch(sender, id);

      return generations.get(id) ?? 0;
    },

    dispose() {
      watched.clear();
      gone.clear();
      generations.clear();
    },
  };
}

/**
 * One reload question, as the command channel asks it.
 *
 * Structurally the same three fields the command layer's hook receives, restated
 * here so this module keeps the vocabulary it already has and the command layer
 * does not have to know what a pane is.
 */
export interface PaneReloadQuestion {
  /** The request's sender, exactly as the IPC layer reported it. */
  readonly sender: unknown;
  /** The call, with the desktop envelope already removed. */
  readonly call: unknown;
  /** The pane-binding token the caller presented, if it presented one. */
  readonly binding: unknown;
}

/**
 * Why a reload may not run, in the command layer's own reply shape.
 *
 * A refusal is an ordinary reply, never a throw: the caller must learn the verdict
 * from the same three arms as any other command, and it must not be able to tell
 * this refusal from a capability one by the shape it arrives in.
 */
export interface PaneReloadRefusal {
  readonly ok: false;
  readonly code: "REJECTED" | "COMMAND_CAPABILITY_UNAVAILABLE";
  readonly detail: string;
}

/**
 * Build the reload check.
 *
 * The rule, in one sentence: the target is the pair a pane *claimed and this
 * process verified*, never a pair the request states. Everything below follows
 * from that.
 *
 * Why a claimed binding and not the window's pair
 *   The window's pair is "whatever the window follows". A pane opened on a
 *   specific conversation shows a different one, and its reload must act on what
 *   it shows. The claim is the only signal that distinguishes two panes of one
 *   window, because `event.sender` names the window and not the pane.
 *
 * Why the advertisement is re-read here
 *   The renderer's reading decided whether to offer the command, and that decision
 *   is the renderer's. This process reads the same core advertisement again so a
 *   page that offers a command against a withdrawn or unsupported one gets a
 *   refusal instead of an engine call.
 *
 * This is a staging rule and not the finished product behaviour where it refuses:
 * a pane that has not finished claiming is refused rather than served the
 * window's conversation, because serving it would be a reload of a conversation
 * the reader is not looking at. A pane whose claim is current is served normally.
 *
 * @param options the claims, the senders they were issued to, and the two readers
 * @returns the check, to be injected as the command channel's authorisation hook
 */
export function createPaneReloadPolicy(options: {
  readonly bindings: PaneBindingRegistry;
  readonly ledger: {
    keyOf(sender: unknown): string | null;
    generationOf(sender: unknown): number;
  };
  readonly availabilityOf: (agentId: string) => "unknown" | "supported" | "unsupported";
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}): (question: PaneReloadQuestion) => PaneReloadRefusal | null {
  const log = options.log ?? ((): void => undefined);

  return (question) => {
    // Every other capability keeps the path it always had. The identification is
    // the command layer's own predicate over a narrowed call, so a rename of the
    // wire name or the command id reaches this check as well instead of leaving a
    // second spelling behind.
    const call = asCommandCall(question.call);

    if (call === null || !isReloadCommand(call)) return null;

    const senderKey = options.ledger.keyOf(question.sender);

    if (senderKey === null) {
      return refuse("the request did not come from a window this process tracks");
    }

    const token =
      typeof question.binding === "string" && question.binding !== "" ? question.binding : null;

    if (token === null) {
      return refuse("this pane has not claimed a conversation, so there is no target to reload");
    }

    const binding = options.bindings.resolve(
      senderKey,
      options.ledger.generationOf(question.sender),
      token,
    );

    if (binding === null) {
      return refuse("the claimed binding is no longer current for this pane");
    }

    // The target is the claim's, and the request's own scope has to agree with it.
    // A caller that presents one pane's token with another conversation's scope is
    // refused rather than silently retargeted: retargeting would make the two
    // sources disagree without either of them being wrong.
    const scope = runtimeScopeOf(question.call);

    if (scope !== null) {
      if (scope.agent_id !== binding.agentId || scope.conversation_id !== binding.conversationId) {
        return refuse("the call's scope is not the conversation this pane claimed");
      }
    }

    const availability = options.availabilityOf(binding.agentId);

    if (availability !== "supported") {
      return {
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
        detail:
          availability === "unsupported"
            ? "the runtime in this conversation does not offer reload"
            : "this runtime has not reported whether reload is available yet",
      };
    }

    // The pair is logged because it is what the engine call will act on, and a
    // report that cannot say which conversation a reload touched cannot explain a
    // surprise. The token is not logged: it is a capability, not a fact.
    log("PANE_RELOAD_AUTHORIZED", {
      agentId: binding.agentId,
      conversationId: binding.conversationId,
    });

    return null;
  };

  /** @param detail the reason shown to the caller @returns the refusal reply */
  function refuse(detail: string): PaneReloadRefusal {
    return { ok: false, code: "REJECTED", detail };
  }
}

/**
 * Read an untrusted call as the command layer's envelope.
 *
 * A guard rather than a cast: the value arrives from another process, and the
 * predicate that decides what a reload is takes a real `CommandCall`. Narrowing
 * here means a malformed payload answers "not a call" instead of being asserted
 * into a shape it does not have.
 *
 * @param value the untrusted payload
 * @returns the call, when the two fields every call has are the right kinds
 */
function asCommandCall(value: unknown): CommandCall | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const capability = record["capability"];
  const body = record["body"];

  if (typeof capability !== "string" || capability === "") return null;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;

  const runtime = record["runtime"];

  // `runtime` is optional in the envelope, but a present one that is not an object
  // would make the other callers read fields off a value that cannot have them.
  if (runtime !== undefined && (typeof runtime !== "object" || runtime === null)) return null;

  return value as CommandCall;
}

/**
 * The runtime scope a call carries.
 *
 * @param call the untrusted call
 * @returns the scope, when both ids are usable
 */
function runtimeScopeOf(call: unknown): RuntimeScope | null {
  if (typeof call !== "object" || call === null) return null;

  const scope = (call as Record<string, unknown>)["runtime"];

  if (typeof scope !== "object" || scope === null) return null;

  const agentId = (scope as Record<string, unknown>)["agent_id"];
  const conversationId = (scope as Record<string, unknown>)["conversation_id"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agent_id: agentId, conversation_id: conversationId };
}

/**
 * A fresh opaque token.
 *
 * Randomness rather than a counter: a token that could be guessed from its
 * predecessor would let one pane present another's binding, which is the one
 * thing the token exists to prevent. `crypto.randomUUID` is available in both
 * Electron processes this runs in.
 *
 * @returns a token no other claim in this process will share
 */
function mintToken(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Build the claim registry.
 *
 * @param options the command client used to verify a pair, and the diagnostic sink
 * @returns the registry the IPC handler and the command check share
 */
export function createPaneBindingRegistry(options: {
  readonly invoke: ConversationCommandInvoker | undefined;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}): PaneBindingRegistry {
  const log = options.log ?? ((): void => undefined);

  /** Every live claim, by token. */
  const byToken = new Map<string, PaneBinding & { readonly senderKey: string }>();
  /** Which token one tab currently holds, so a re-claim replaces rather than adds. */
  const byTab = new Map<string, string>();
  /**
   * Pairs this engine has already confirmed, by agent.
   *
   * Cached because the verification is a listing: a claim happens when a tab
   * mounts, which a reader can do repeatedly, and asking the engine for the whole
   * conversation list each time would turn opening a pane into a page read.
   */
  const confirmed = new Map<string, Set<string>>();

  /** The tab key: one window's one tab. */
  function tabKey(senderKey: string, tabId: string): string {
    return `${senderKey}\u0000${tabId}`;
  }

  /**
   * Whether one pair is one this engine has been seen to hold.
   *
   * Three answers, not two: "the engine was not reachable" is not "the engine
   * does not hold it". The first is a moment a page waits out and keeps its draft
   * for; the second is a verdict about the pair, and reporting it as "not ready"
   * would send the page back to wait for something that will never come.
   */
  async function verify(
    agentId: string,
    conversationId: string,
  ): Promise<"verified" | "unverified" | "not-ready"> {
    const held = confirmed.get(agentId);

    if (held?.has(conversationId) === true) return "verified";

    const invoke = options.invoke;

    if (invoke === undefined) return "not-ready";

    const reply = await ask(invoke, "conversation.list", { query: { agent_id: agentId } });

    if (reply === null) return "not-ready";

    // The two codes that mean "there was no live channel to ask on". Every other
    // refusal is the engine answering, and an answer about a pair is a verdict.
    if (
      reply.ok === false &&
      (reply.code === "COMMAND_CHANNEL_UNAVAILABLE" || reply.code === "NOT_CONNECTED")
    ) {
      return "not-ready";
    }

    const rows = reply.ok ? listedConversations(reply) : null;

    if (rows === null) return "unverified";

    const known = new Set<string>();

    for (const row of rows) {
      if (typeof row !== "object" || row === null) continue;

      const record = row as Record<string, unknown>;
      const id = record["conversation_id"] ?? record["id"];

      if (typeof id === "string" && id !== "") known.add(id);
    }

    // The agent-direct conversation is usually not a listing row, so it needs a
    // second source the engine can stand behind. Exactly two are acceptable, and
    // both are engine state rather than the page's word:
    //
    //   1. the listing actually named it, in which case it is already in `known`;
    //   2. the shell's own pair resolution settled on this agent with this
    //      conversation, which is read out of `agent.list` + `conversation.list`
    //      by `mapConversationIdentity` above.
    //
    // Adding it unconditionally would make "default" a name every agent is assumed
    // to hold: a claim for any other agent's default would then be verified on
    // convention alone, and the shell would bind a pane to a conversation the
    // engine never reported. An agent-direct pair with neither source stays out of
    // the set, which answers the claim `unverified` -- the verdict about the pair,
    // not a moment to wait out.
    const shell = currentShellConversation();

    if (
      shell !== null &&
      shell.agentId === agentId &&
      shell.conversationId === DEFAULT_CONVERSATION_ID
    ) {
      known.add(DEFAULT_CONVERSATION_ID);
    }

    if (conversationId === DEFAULT_CONVERSATION_ID && !known.has(conversationId)) {
      const history = await ask(invoke, "message.list", {
        conversation_id: conversationId,
        query: { agent_id: agentId, limit: 1 },
      });
      if (history?.ok && history.completion === "answered") {
        const data = history.data;
        const messages =
          typeof data === "object" && data !== null && "messages" in data ? data.messages : null;
        if (Array.isArray(messages) && messages.length > 0) known.add(conversationId);
      }
    }

    confirmed.set(agentId, known);

    return known.has(conversationId) ? "verified" : "unverified";
  }

  return {
    async claim(request) {
      const verified = await verify(request.agentId, request.conversationId);

      if (verified !== "verified") {
        if (verified === "unverified") {
          log("PANE_BINDING_UNVERIFIED", {
            agentId: request.agentId,
            conversationId: request.conversationId,
          });
        }

        return { ok: false, reason: verified === "unverified" ? "unverified-target" : "not-ready" };
      }

      const key = tabKey(request.senderKey, request.tabId);
      const previous = byTab.get(key);

      if (previous !== undefined) byToken.delete(previous);

      const binding: PaneBinding & { readonly senderKey: string } = {
        token: mintToken(),
        agentId: request.agentId,
        conversationId: request.conversationId,
        generation: request.generation,
        tabId: request.tabId,
        senderKey: request.senderKey,
      };

      byToken.set(binding.token, binding);
      byTab.set(key, binding.token);

      log("PANE_BINDING_CLAIMED", {
        agentId: binding.agentId,
        conversationId: binding.conversationId,
        generation: binding.generation,
      });

      return { ok: true, token: binding.token };
    },

    resolve(senderKey, generation, token) {
      const binding = byToken.get(token);

      // All three have to match. A token from another window names that window's
      // binding; a token from an older generation was issued to a document that
      // no longer exists, and a reload replaced every fact it was based on.
      if (binding === undefined) return null;
      if (binding.senderKey !== senderKey) return null;
      if (binding.generation !== generation) return null;

      return binding;
    },

    release(token) {
      const binding = byToken.get(token);

      if (binding === undefined) return;

      byToken.delete(token);

      const key = tabKey(binding.senderKey, binding.tabId);

      if (byTab.get(key) === token) byTab.delete(key);
    },

    releaseSender(senderKey, generation) {
      for (const [token, binding] of [...byToken]) {
        if (binding.senderKey !== senderKey) continue;
        if (generation !== undefined && binding.generation !== generation) continue;

        byToken.delete(token);

        const key = tabKey(binding.senderKey, binding.tabId);

        if (byTab.get(key) === token) byTab.delete(key);
      }
    },

    revokeAll(reason) {
      // The confirmations belong to the engine that answered, so they go with the
      // claims: keeping them would let the next engine's first claim skip the
      // verification it needs. Cleared before the early return, because a window
      // with no live claim can still hold a cached verdict -- and that verdict
      // would otherwise outlive the engine that produced it.
      confirmed.clear();

      if (byToken.size === 0) return;

      byToken.clear();
      byTab.clear();

      log("PANE_BINDINGS_REVOKED", { reason });
    },
    pairs() {
      // Deduplicated by pair rather than by token: two panes on one conversation
      // are one request, and the token is per claim.
      const seen = new Map<string, { readonly agentId: string; readonly conversationId: string }>();

      for (const binding of byToken.values()) {
        seen.set(`${binding.agentId}\u0000${binding.conversationId}`, {
          agentId: binding.agentId,
          conversationId: binding.conversationId,
        });
      }

      return [...seen.values()];
    },
  };
}

/** One command, with a thrown call counted as an unanswered one. */
async function ask(
  invoke: ConversationCommandInvoker,
  capability: string,
  body: Record<string, unknown>,
): Promise<CommandReply | null> {
  try {
    return await invoke({ capability, body });
  } catch {
    // The dispatcher reports failures as values, so a throw here means a caller or a
    // wiring bug. It is still one more way the question went unanswered, and a status
    // channel is not the place to raise it: `null` records "no conversation".
    return null;
  }
}
