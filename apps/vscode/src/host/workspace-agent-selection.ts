/**
 * Which agent every workspace surface scopes to, and the generation that names
 * that scope.
 *
 * Why one owner
 *   The sidebar, the conversation page and any navigation built on the runtime
 *   all read the same two facts: which agent is current, and which generation of
 *   that scope is current. A surface that asked the engine for a listing of its
 *   own would answer differently from the others the moment one of them switched,
 *   and the one still showing the old agent would look exactly like a correct
 *   one. This module is the single owner: it asks the engine through the workspace
 *   runtime, holds the choice, stamps every read with a scope generation, and
 *   publishes one snapshot that every reader subscribes to.
 *
 * Why the runtime is injected rather than imported
 *   A scope owner that built a child or a controller of its own would be a
 *   second start path, and the two would disagree about the active home. It
 *   receives the narrow slice it reads -- the connection facts, one `invoke`,
 *   and the connection change signal -- so production passes the controller's
 *   workspace runtime straight in and a test passes a fake. The slice is
 *   structural on purpose: this module never names the controller contract, and
 *   the runtime keeps its own home and generation validation.
 *
 * What the generation means, and when it moves
 *   The generation is the epoch of trust for every read scoped to the chosen
 *   agent: a reader captures it before it asks, and checks it after the answer
 *   lands. It moves in four places, and only those:
 *
 *   - the reader switches agent: the scope moves at the click, before any
 *     read-back, so a listing answer for the previous agent is already late when
 *     it lands;
 *   - a refresh begins: the listing is about to be read again, and the answer may
 *     adopt a different agent or lose the current one, so reads issued before it
 *     are not evidence about the scope it is about to publish;
 *   - the connection drops: the pipe that would answer those reads is gone and
 *     the agent is kept but can no longer be confirmed;
 *   - the connection moves to another home: ids name agents of one engine, so
 *     the choice is forgotten and the new home's listing supplies the target;
 *   - the owner is disposed.
 *
 *   A plain re-read of the same agent is one of those refreshes, so a surface
 *   that keeps a page of history open only re-reads when it sees a new epoch. An
 *   answer whose epoch is no longer current is dropped and logged, never applied
 *   to the newer scope -- and the same guard is what a reader uses for its own
 *   answers through {@link WorkspaceAgentSelection.isCurrent}.
 *
 * Why the choice is written before it is confirmed
 *   A reader who picked a row has already switched, so `choose` publishes the new
 *   agent and its generation immediately, then asks the engine whether that agent
 *   is still listed. The read-back is the authority: a row the newest listing does
 *   not carry settles as a lost target with a `reselect` recovery, and the
 *   previous agent is never restored behind the reader's back.
 *
 * What this module does not read
 *   Which conversations an agent has, how they page and what their failures mean
 *   belong to the module that owns the conversation listing. This owner asks one
 *   question -- which agents exist -- and holds one answer. Asking a second
 *   question here as a precondition of the first would let one selection produce
 *   two failure states: a conversation listing that failed would leave the
 *   sidebar saying the agent is unusable while the conversation surface was still
 *   drawing that same agent's rows. The two reads would also double the traffic
 *   for every switch. A chosen agent is therefore a target as soon as the engine
 *   lists it, and an open panel keeps the target it was opened with.
 *
 * Why losing a target is distinct from an empty engine
 *   "This engine has no agents yet" is a first-run state with a recovery of its
 *   own (create one). "The agent you chose is no longer listed" is a loss with a
 *   different recovery (choose another), and an agent that silently fell back to
 *   the first listed row would hide the loss. Each state carries its own `detail`
 *   and its own `recovery`, and the two are never collapsed.
 *
 * Why no visible sentence is a catalogue key here
 *   This module composes English `detail` strings for a diagnostic tree row and
 *   for the host's own log, the same convention as the workspace-directory
 *   resolution. A surface that shows a translated sentence receives the
 *   `recovery` action code and picks its own wording.
 */

import { firstListedAgent, type CommandCall, type CommandReply } from "@haruyuki/core";

import { AGENT_LIST } from "./conversation-commands.js";

/** One agent, as the listing reported it. */
export interface ListedAgentRow {
  /** The engine's agent id. */
  readonly id: string;
  /** The name the engine reported, or `null` when it reported none. */
  readonly name: string | null;
  /** The engine's description, when it sent one. */
  readonly description?: string;
}

/**
 * What the surfaces draw.
 *
 * One value per fact, so a render cannot mix the listing of one read with the
 * choice of another. `empty` and `lost` are deliberately separate arms: their
 * recoveries differ, and a surface that treated the loss as an empty engine
 * would offer a new-agent flow to a reader whose agent was merely deleted.
 */
export type AgentScopeState =
  /** Nobody has asked the engine yet. */
  | { readonly status: "idle" }
  /** A listing is on its way. */
  | { readonly status: "resolving" }
  /** The listing answered and the chosen agent is still a target. */
  | { readonly status: "ready"; readonly agents: readonly ListedAgentRow[] }
  /** The engine listed no agent at all: a first-run home. */
  | { readonly status: "empty"; readonly detail: string; readonly recovery: "create-agent" }
  /** The chosen agent is not in the newest listing: state the loss, never fall back. */
  | {
      readonly status: "lost";
      readonly agents: readonly ListedAgentRow[];
      readonly detail: string;
      readonly recovery: "reselect";
    }
  /** The listing could not be read; asking again can answer. */
  | { readonly status: "failed"; readonly detail: string; readonly recovery: "retry" }
  /** The connection dropped; the choice is kept but cannot be confirmed. */
  | { readonly status: "unknown"; readonly detail: string; readonly recovery: "reconnect" };

/**
 * What a surface can do about a state that is not ready.
 *
 * Derived from the arms above rather than declared beside them, so the set a
 * surface switches on cannot drift from the recoveries the states actually
 * carry.
 */
export type AgentScopeRecovery = Extract<
  AgentScopeState,
  { readonly recovery: string }
>["recovery"];

/** The scope fact: the agent, and the generation that names it. */
export interface AgentScope {
  readonly agentId: string | null;
  readonly generation: number;
}

/** Everything a subscriber receives: the scope and what to draw, in one value. */
export interface AgentScopeSnapshot {
  readonly scope: AgentScope;
  readonly state: AgentScopeState;
}

/** A scope fact captured before a read, to be checked after it lands. */
export interface AgentScopeStamp {
  readonly agentId: string;
  readonly generation: number;
}

/**
 * The connection facts a scope reads.
 *
 * Structurally the runtime's own publication: the home the child serves, the
 * generation that names this child and home pair, the phase the status bar
 * shows, and the failure sentence when there is one.
 */
export interface WorkspaceConnectionLike {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
  readonly detail?: string;
}

/**
 * The narrow slice of the workspace runtime this module reads.
 *
 * `invoke` is the runtime's own validated call: it refuses a call for a home or
 * a generation that is no longer current, and it drops the reply of one that
 * ended during the hop. This module checks the same facts again, because a fake
 * runtime in a test does not have to, and because the scope's own generation is
 * a second reason an answer can be late.
 */
export interface WorkspaceAgentSource {
  /** The current connection, read again after every hop. */
  connection(): WorkspaceConnectionLike;
  /** One command, answered by the current child. */
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
  /** Observe phase, home and generation changes. */
  onConnectionChanged(listener: () => void): () => void;
}

/**
 * One row the editor's QuickPick draws.
 *
 * The fields are the ones the host's other QuickPick projection builds -- a
 * label, an optional description and the editor's own `picked` mark -- plus the
 * agent id the row stands for. The id travels beside the label because a label
 * is not an identity: two agents can share a name, and the answer must name the
 * agent the reader chose.
 */
export interface AgentPickItem {
  /** The engine's agent id; the picker hands this back untouched. */
  readonly agentId: string;
  /** The name, or the id when the engine reported no name. */
  readonly label: string;
  /** The second line: the id when the label is a name, else the engine's description. */
  readonly description?: string;
  /** Whether this row is the current choice. */
  readonly picked?: boolean;
}

/**
 * Open the native picker and answer the chosen row.
 *
 * Injected so this module never imports the editor API: production passes
 * `vscode.window.showQuickPick` bound to the projected items, and a test passes
 * a function that answers a literal row or `undefined` for a cancel.
 */
export type AgentPicker = (items: readonly AgentPickItem[]) => Promise<AgentPickItem | undefined>;

/** Diagnostic sink: codes and ids, never message content. */
export type AgentScopeLog = (code: string, detail?: Record<string, unknown>) => void;

/** Everything {@link createWorkspaceAgentSelection} needs. */
export interface AgentScopeOptions {
  /** The runtime slice the engine is asked through. */
  readonly source: WorkspaceAgentSource;
  /** The diagnostic sink; a code and ids only. */
  readonly log?: AgentScopeLog;
  /** A choice already made elsewhere, before the first read. */
  readonly initialAgentId?: string | null;
}

/**
 * The scope owner's handle.
 *
 * Held by the extension, not by a view: a listing answer that arrives while no
 * sidebar is drawn still has somewhere to land, and a second surface subscribes
 * to the value already settled instead of asking the engine again.
 */
export interface WorkspaceAgentSelection {
  /** The current value; the same object until something is published. */
  snapshot(): AgentScopeSnapshot;

  /**
   * Observe publications.
   *
   * The listener receives the snapshot directly, so every subscriber renders
   * the same value and cannot read a scope from one publication and a state
   * from another.
   *
   * @param listener called synchronously with each new snapshot
   * @returns a function that removes this listener; calling it twice is safe
   */
  subscribe(listener: (snapshot: AgentScopeSnapshot) => void): () => void;

  /**
   * Ask the engine which agents exist and confirm the current choice.
   *
   * One attempt per call, and failure is a value: a thrown call and a refused
   * reply both settle in the `failed` state rather than rejecting. Calling this
   * twice supersedes the first read instead of racing it, and every call starts
   * a new scope generation, so a surface holding the previous stamp drops the
   * answer it was waiting for.
   */
  refresh(): Promise<void>;

  /**
   * Switch to one agent, then confirm it with the engine.
   *
   * The write is immediate -- the scope and its generation change before the
   * first byte of the read-back -- so no answer for the previous agent can land
   * on the new scope. The read-back is the engine's answer: a row the newest
   * listing no longer carries settles as a lost target with a `reselect`
   * recovery rather than reverting the choice.
   *
   * @param agentId the engine's id for the row the reader picked
   */
  choose(agentId: string): Promise<void>;

  /**
   * Offer the listed agents in the editor's picker and switch to the answer.
   *
   * A cancel leaves the scope untouched and publishes nothing. With no listing
   * to offer (an empty engine, a disconnected runtime) the picker is not opened
   * at all: the state's `recovery` says what to do instead.
   *
   * @param picker the host's QuickPick call
   */
  pick(picker: AgentPicker): Promise<void>;

  /**
   * Capture the scope fact to stamp a read with.
   *
   * A reader captures this when its state is `ready`, before it asks the engine
   * for whatever that state needs, and checks it before drawing the answer.
   *
   * @returns the stamp, or `null` when no agent is chosen
   */
  stamp(): AgentScopeStamp | null;

  /**
   * Whether a stamp still describes the current scope.
   *
   * A reader that awaited its own answer checks this before applying it: an
   * answer, or a frame, stamped for a scope that has since moved describes
   * another agent and must not be drawn as this one's.
   *
   * @param stamp the value {@link stamp} returned before the read
   * @returns whether the answer belongs to the current scope
   */
  isCurrent(stamp: AgentScopeStamp): boolean;

  /** Invalidate anything travelling and forget every subscriber. */
  dispose(): void;
}

/** The fallback sentence for a connection that is not `connected`. */
function connectionDetail(connection: WorkspaceConnectionLike): string {
  if (connection.detail !== undefined && connection.detail.trim() !== "") return connection.detail;

  return `the engine connection is ${connection.phase}; the chosen agent is kept but no read can be confirmed`;
}

/**
 * Normalise one id.
 *
 * A blank id names no row and no agent, so it is not a choice: normalising here
 * keeps every caller from having to remember to trim.
 *
 * @param value the candidate id
 * @returns the trimmed id, or `null` when there is none
 */
function normalizeId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" ? null : trimmed;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One listing read, or the sentence explaining why it could not be read. */
type ListingRead =
  | {
      readonly ok: true;
      readonly rows: readonly ListedAgentRow[];
      readonly first: string | null;
    }
  | { readonly ok: false; readonly detail: string };

/**
 * Read the agents a listing reply carries.
 *
 * The rows are the picker's projection; the choice itself stays the shared
 * `firstListedAgent` rule, so the two shells cannot pick a different row from
 * the same answer. A row whose id is missing makes the whole listing unread --
 * skipping it and using the next row would be a second selection rule.
 *
 * @param reply the command's answer, untrusted
 * @returns the rows and the shared first-row choice, or why it is unreadable
 */
function readListing(reply: CommandReply | null): ListingRead {
  if (reply === null) return { ok: false, detail: "the agent listing request failed" };

  if (!reply.ok) {
    return { ok: false, detail: reply.engineText ?? reply.detail ?? reply.code };
  }

  if (reply.completion !== "answered") {
    return { ok: false, detail: "the engine accepted the agent listing but sent no answer" };
  }

  const data = reply.data;

  if (!isRecord(data) || !Array.isArray(data["agents"])) {
    return { ok: false, detail: "the engine sent no agent listing" };
  }

  const rows: ListedAgentRow[] = [];

  for (const value of data["agents"]) {
    if (!isRecord(value) || typeof value["id"] !== "string" || value["id"] === "") {
      return { ok: false, detail: "the engine listed an agent without an id" };
    }

    const name = value["name"];
    const description = value["description"];

    rows.push({
      id: value["id"],
      name: typeof name === "string" && name.trim() !== "" ? name : null,
      ...(typeof description === "string" && description.trim() !== "" ? { description } : {}),
    });
  }

  return { ok: true, rows, first: firstListedAgent(reply) };
}

/** One command, with a thrown call counted as an unanswered one. */
async function ask(
  source: WorkspaceAgentSource,
  home: string,
  capability: string,
  body: Record<string, unknown>,
): Promise<CommandReply | null> {
  try {
    return await source.invoke(home, { capability, body });
  } catch {
    // The runtime promises a failure arm rather than a rejection; a throw means a
    // wiring bug. It is still one more way the question went unanswered, and a
    // scope is not the place to raise it: `null` records "no answer".
    return null;
  }
}

/** One read in flight: what it asked, and the scope it must still match. */
interface ReadTicket {
  /** Supersedes an older read of the same kind. */
  readonly serial: number;
  /** The scope generation current when this read began. */
  readonly generation: number;
  /** The scope fact to check, or `null` when no agent was chosen yet. */
  readonly stamp: AgentScopeStamp | null;
  /** The connection the call was issued on. */
  readonly connection: WorkspaceConnectionLike;
}

/**
 * Build the one scope owner over one runtime slice.
 *
 * Nothing is read here: the caller decides when the first read happens, which
 * keeps this a fact owner rather than an owner of start-up. The connection is
 * observed from the moment the owner exists, so a drop is recorded even while no
 * surface is drawing.
 *
 * @param options the runtime slice, the log sink and an already-made choice
 * @returns the handle the extension shares with every surface
 */
export function createWorkspaceAgentSelection(options: AgentScopeOptions): WorkspaceAgentSelection {
  const log = options.log ?? ((): void => undefined);

  /** The newest scope generation; a read is applied only when it still matches. */
  let scopeGeneration = 0;
  /** The newest read serial; a second read supersedes the first. */
  let readSerial = 0;
  let agentId = normalizeId(options.initialAgentId);
  let disposed = false;
  let lastPhase = options.source.connection().phase;
  /** The home the held choice belongs to; a different home drops that choice. */
  let lastHome = options.source.connection().home;
  let snapshot: AgentScopeSnapshot = {
    scope: { agentId, generation: scopeGeneration },
    state: { status: "idle" },
  };

  const listeners = new Set<(snapshot: AgentScopeSnapshot) => void>();

  /**
   * Publish one value and tell the subscribers.
   *
   * The set is copied before it is walked: a listener that unsubscribes while
   * being called must not change the loop it is inside, and one listener's throw
   * must not skip the others.
   *
   * @param next the state the surfaces draw from now on
   */
  function publish(next: AgentScopeState): void {
    snapshot = { scope: { agentId, generation: scopeGeneration }, state: next };

    for (const listener of [...listeners]) {
      try {
        listener(snapshot);
      } catch {
        // A reader's bug is not this owner's answer; the log carries ids, not a
        // stack, so there is nothing useful to add here.
      }
    }
  }

  /** Take the scope fact to stamp a read with. */
  function currentStamp(): AgentScopeStamp | null {
    return agentId === null ? null : { agentId, generation: scopeGeneration };
  }

  /**
   * Whether a stamp still describes the scope this owner would publish now.
   *
   * @param stamp the fact captured before a read
   * @returns whether an answer carrying it belongs to the current scope
   */
  function isCurrent(stamp: AgentScopeStamp): boolean {
    return !disposed && stamp.agentId === agentId && stamp.generation === scopeGeneration;
  }

  /**
   * Start one read, or report that it cannot be asked.
   *
   * @param newEpoch whether this read begins a new epoch of trust. A refresh
   *   does: the fact it is about to publish may name another agent, so answers
   *   for the one before it are no longer evidence. A switch does not: the click
   *   already moved the epoch, and bumping again would invalidate the stamp a
   *   reader captured for the agent it just chose.
   * @returns the ticket to check the answer against, or `null` when the
   *   connection is not connected (nothing will answer)
   */
  function startRead(newEpoch: boolean): ReadTicket | null {
    if (disposed) return null;

    const connection = options.source.connection();

    if (connection.phase !== "connected") {
      markUnknown(connection);

      return null;
    }

    if (newEpoch) scopeGeneration += 1;

    readSerial += 1;

    return {
      serial: readSerial,
      generation: scopeGeneration,
      stamp: currentStamp(),
      connection,
    };
  }

  /**
   * Whether an answer still belongs to the read and the scope that asked.
   *
   * The stamp check is {@link WorkspaceAgentSelection.isCurrent}: a read begun
   * for one scope is dropped when the scope has moved, which is the same rule a
   * reader applies to its own answers.
   *
   * @param read the ticket the read was issued with
   * @returns whether the answer is late and must be dropped
   */
  function isStale(read: ReadTicket): boolean {
    if (disposed || read.serial !== readSerial || read.generation !== scopeGeneration) {
      return true;
    }

    if (read.stamp !== null && !isCurrent(read.stamp)) return true;

    const now = options.source.connection();

    // A connection that moved during the hop describes another child, another
    // home or a closed pipe: the rows are about agents this scope no longer
    // names. The runtime already drops such a reply; checking again here keeps
    // the owner correct over a runtime slice that does not promise it.
    return (
      now.phase !== "connected" ||
      now.home !== read.connection.home ||
      now.generation !== read.connection.generation
    );
  }

  /**
   * Drop one late answer, and say so with ids rather than a claim about text.
   *
   * @param read the ticket the answer no longer matches
   */
  function dropLate(read: ReadTicket): void {
    log("AGENT_SCOPE_ANSWER_DROPPED", {
      serial: read.serial,
      generation: read.generation,
      agentId: read.stamp?.agentId ?? null,
    });
  }

  /**
   * Report that the connection can no longer answer reads scoped to this agent.
   *
   * The choice is kept: it is still what the reader asked for, and forgetting it
   * would make a reconnect look like a fresh start. The generation moves because
   * the fact "this agent, confirmed by this pipe" is not true any more.
   *
   * @param connection the connection as it is now
   */
  function markUnknown(connection: WorkspaceConnectionLike): void {
    const detail = connectionDetail(connection);
    const current = snapshot.state;

    if (
      current.status === "unknown" &&
      current.detail === detail &&
      snapshot.scope.agentId === agentId
    )
      return;

    scopeGeneration += 1;
    readSerial += 1;

    log("AGENT_SCOPE_UNKNOWN", { phase: connection.phase, agentId });

    publish({ status: "unknown", detail, recovery: "reconnect" });
  }

  async function refresh(): Promise<void> {
    if (disposed) return;

    const read = startRead(true);

    if (read === null) return;

    publish({ status: "resolving" });

    const reply = await ask(options.source, read.connection.home, AGENT_LIST, {});

    if (isStale(read)) {
      dropLate(read);

      return;
    }

    const listing = readListing(reply);

    if (!listing.ok) {
      log("AGENT_SCOPE_FAILED", { reason: "listing" });

      publish({ status: "failed", detail: listing.detail, recovery: "retry" });

      return;
    }

    if (listing.rows.length === 0) {
      // A choice that names no row cannot be drawn or handed on, and keeping it
      // would show "nothing selected" while a stale id still scoped reads.
      agentId = null;

      log("AGENT_SCOPE_EMPTY", { agents: 0 });

      publish({
        status: "empty",
        detail: "the engine lists no agent yet; creating or starting the first chat creates one",
        recovery: "create-agent",
      });

      return;
    }

    if (listing.first === null) {
      // The picker can read a row the shared choice rule refuses. That is a
      // disagreement between two readings of one answer, and it is reported
      // rather than resolved by picking from this side's rows.
      log("AGENT_SCOPE_FAILED", { reason: "first-row" });

      publish({
        status: "failed",
        detail: "the engine listed agents this shell could not choose from",
        recovery: "retry",
      });

      return;
    }

    if (agentId !== null && !listing.rows.some((row) => row.id === agentId)) {
      const lost = agentId;

      log("AGENT_SCOPE_LOST", { agentId: lost });

      publish({
        status: "lost",
        agents: listing.rows,
        detail: `agent ${lost} is no longer listed; choose another`,
        recovery: "reselect",
      });

      return;
    }

    const target = agentId ?? listing.first;

    agentId = target;

    log("AGENT_SCOPE_READY", { agentId: target });

    publish({ status: "ready", agents: listing.rows });
  }

  async function choose(nextId: string): Promise<void> {
    if (disposed) return;

    const next = normalizeId(nextId);

    if (next === null) return;

    if (next !== agentId) {
      // The write: the scope and its generation move now, before the read-back,
      // so a read that is still travelling for the previous agent is already
      // late when it lands.
      agentId = next;
      scopeGeneration += 1;
    }

    const read = startRead(false);

    if (read === null) return;

    publish({ status: "resolving" });

    log("AGENT_SCOPE_SWITCH", { agentId: next });

    const reply = await ask(options.source, read.connection.home, AGENT_LIST, {});

    if (isStale(read)) {
      dropLate(read);

      return;
    }

    const listing = readListing(reply);

    if (!listing.ok) {
      // The choice is kept: the reader picked it, and a failed read is not
      // evidence that the agent is gone.
      log("AGENT_SCOPE_FAILED", { reason: "read-back" });

      publish({ status: "failed", detail: listing.detail, recovery: "retry" });

      return;
    }

    if (!listing.rows.some((row) => row.id === next)) {
      // The read-back is the engine's answer that the picked row is gone: it was
      // deleted, or it is hidden from this listing. The choice is kept so the
      // reader can see which target was lost.
      log("AGENT_SCOPE_LOST", { agentId: next });

      publish({
        status: "lost",
        agents: listing.rows,
        detail: `agent ${next} is no longer listed; choose another`,
        recovery: "reselect",
      });

      return;
    }

    log("AGENT_SCOPE_READY", { agentId: next });

    publish({ status: "ready", agents: listing.rows });
  }

  /** The rows an existing listing offered, when the state carries one. */
  function listedRows(state: AgentScopeState): readonly ListedAgentRow[] | null {
    return state.status === "ready" || state.status === "lost" ? state.agents : null;
  }

  async function pick(picker: AgentPicker): Promise<void> {
    if (disposed) return;

    let rows = listedRows(snapshot.state);

    if (rows === null && snapshot.state.status !== "empty") {
      // No listing to offer yet -- a first pick, or a failed read a reader is
      // asking again by choosing. One attempt here, never a retry loop.
      await refresh();

      if (disposed) return;

      rows = listedRows(snapshot.state);
    }

    if (rows === null || rows.length === 0) return;

    const picked = await picker(agentPickItems(rows, agentId));

    if (disposed || picked === undefined) return;

    await choose(picked.agentId);
  }

  // A drop is recorded even while no surface is drawing, and a reconnect asks
  // again: both are facts this owner must hold for its subscribers, not work
  // each view repeats. The refresh a reconnect starts is a new generation, so a
  // request issued before the drop can never be revived by the answer it gets.
  const stopWatching = options.source.onConnectionChanged(() => {
    if (disposed) return;

    const connection = options.source.connection();
    const was = lastPhase;

    lastPhase = connection.phase;

    // A different home is a different engine, not a reconnect. The ids the
    // previous home listed name agents of that engine, and the new one may reuse
    // an id for another agent. The choice is forgotten here, before any read can
    // answer for it; the refresh or the unknown publication that follows moves
    // the generation, so a read issued against the previous home is late by the
    // time it lands. A same-home reconnect keeps the reader's choice.
    const movedHome = connection.home !== lastHome;

    if (movedHome) {
      lastHome = connection.home;
      agentId = null;

      log("AGENT_SCOPE_HOME_CHANGED", { home: connection.home });
    }

    if (connection.phase === "connected") {
      if (movedHome || was !== "connected") void refresh();

      return;
    }

    if (was === "connected" || movedHome) markUnknown(connection);
  });

  return {
    snapshot: () => snapshot,

    subscribe(listener: (snapshot: AgentScopeSnapshot) => void): () => void {
      if (disposed) return (): void => undefined;

      listeners.add(listener);

      let subscribed = true;

      return (): void => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    refresh,

    choose,

    pick,

    stamp: currentStamp,

    isCurrent,

    dispose(): void {
      if (disposed) return;

      disposed = true;
      // Anything travelling is dropped when it lands: the serial no longer
      // matches, and `isCurrent` is false for every stamp once disposed. The
      // generation is left where it was, so a reader that captured a stamp just
      // before the teardown still reads the same scope fact `snapshot()` holds.
      readSerial += 1;
      stopWatching();
      listeners.clear();
    },
  };
}

/**
 * Project the listed agents as the editor's QuickPick rows.
 *
 * The row shape is the one the host already builds for its column picker: a
 * label, an optional description and the editor's `picked` mark for the current
 * row. The id travels beside them so the answer names an agent rather than a
 * label, which is the only thing two rows with the same name cannot tell apart.
 *
 * @param agents the newest listing
 * @param currentAgentId the choice the picker should mark, or `null`
 * @returns one row per agent, in the engine's order
 */
export function agentPickItems(
  agents: readonly ListedAgentRow[],
  currentAgentId: string | null,
): AgentPickItem[] {
  return agents.map((agent) => {
    const description = agent.name === null ? agent.description : agent.id;

    return {
      agentId: agent.id,
      label: agent.name ?? agent.id,
      ...(description === undefined ? {} : { description }),
      ...(agent.id === currentAgentId ? { picked: true } : {}),
    };
  });
}
