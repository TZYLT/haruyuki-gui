/**
 * The agent verbs a command surface runs: read the directory, rename one agent,
 * change its description, and keep the pinned set the profile family is built
 * on.
 *
 * Why these verbs live in the core
 *   Both shells offer the same four tasks, and each is a fact about the wire, not
 *   about the process asking: which capability takes a rename, which field the
 *   read-back states, what the pinned preference means, and when a target is no
 *   longer the one the page captured. A copy in each shell would be two answers
 *   to "did the rename land", and the two shells would disagree the first time
 *   one of them was edited. The host keeps only its binding: which agent this
 *   pane may act on, its home and connection generation, and where its own
 *   preference file lives.
 *
 * Why every write is followed by a read
 *   A positive reply means the engine answered, not that the record moved. A
 *   rename is done when the agent reads back with the new name under the same id;
 *   a description is done when the read-back states it. The reply is also not the
 *   only thing that can be missing: a capability may be written and never
 *   answered, and a refused request may still find the record already carrying
 *   the value the caller wanted. So the read-back runs in every arm and decides
 *   what this side reports; {@link AgentWriteSuccess.confirmation} says whether
 *   the engine's own answer or only the reading proved it.
 *
 * Why the pinned set holds ids and names are read from the records
 *   A preference file cannot be trusted to carry a display name: it goes stale
 *   the moment an agent is renamed, and it is the file the pin itself writes. The
 *   set therefore records what a pin *is* -- an agent id in this shell's order --
 *   and every name a surface draws, and every name the profile verbs address, is
 *   resolved from the engine's own records for the current home. An id that the
 *   current home does not list is reported as dropped rather than deleted, so a
 *   pin that is merely unreadable this launch is not silently destroyed. A name
 *   that two pinned agents share is refused: the engine does not make names
 *   unique, and picking the first would load or delete an agent nobody chose.
 *
 * Why the home and generation travel with a write
 *   Engine ids are plain strings, so the same id names another record in another
 *   home, and a generation moves when the engine child restarts. Every write
 *   takes the pair the page captured, refuses without sending when it is not the
 *   live one, and checks again after the reply and after the read-back: a late
 *   answer must never be reported as a fact about the target the user is looking
 *   at now.
 *
 * What this module deliberately does not do
 *   The toolset stays with the settings actions, which already own the catalogue
 *   and the scoped write; personality, the system prompt and the subagent listing
 *   are separate surfaces with their own confirmation and read-back rules. The
 *   profile verbs are the two engine facts plus the pinned set: saving renames
 *   and pins, loading locates, deleting forgets the pin. None of them deletes an
 *   agent, and none of them creates a second file.
 *
 * The residual risk of an id-only pinned set
 *   Two engine homes are expected to mint distinct ids, and this module refuses
 *   to write a pin for an id the live home did not just name. A build that finds
 *   the same id in two homes would still resolve the pin in the wrong one; the
 *   fix is a preference key that carries the home (the rail preferences already
 *   key by home and agent for exactly this reason), and it is deliberately not
 *   invented here because it changes the stored shape the two shells share.
 */

import type { CommandCall, CommandReply } from "../command/types.js";
import type { CapabilityName } from "../engine/client/capability-names.js";

/** The capability that patches one agent, and the one that reads it back. */
const AGENT_UPDATE: CapabilityName = "agent.update";
const AGENT_GET: CapabilityName = "agent.get";
const AGENT_LIST: CapabilityName = "agent.list";

/**
 * The preference key the pinned agent ids live under.
 *
 * Exported so both shells store and read the same key instead of each spelling
 * it, and so a test can assert the key rather than a value.
 */
export const AGENT_PIN_KEY = "pin.agents";

/** The connection an agent id was read under: which home, and which generation. */
export interface AgentConnection {
  /** The engine home token the shell was serving. */
  readonly home: string;
  /** The connection generation, which moves when the engine child restarts. */
  readonly generation: number;
}

/** One agent a page may act on, plus the connection the page captured it under. */
export interface AgentCommandTarget {
  /** The engine's agent id. */
  readonly agentId: string;
  /** The home and generation the id was captured from. */
  readonly scope: AgentConnection;
}

/**
 * The three preference operations both shells already have.
 *
 * Memory-first and synchronous by the store's own contract: `set` returns before
 * the file moves, and reading the key straight back is what proves the store
 * took the value. `flush` is the shell's own durability boundary and is not
 * called here, because only the shell knows when its file may be written.
 */
export interface AgentPreferencePort {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
}

/**
 * One command, as a shell's host issues it.
 *
 * The narrow alias rather than the package's own sender type: a host binds its
 * command path and hands in a function of this shape, exactly as the model and
 * context-window modules take theirs.
 */
export type AgentCommandInvoker = (call: CommandCall) => Promise<CommandReply>;

/** Everything a shell injects; the module owns no file, no socket and no timer. */
export interface AgentCommandPort {
  /** The host's command path. */
  readonly invoke: AgentCommandInvoker;
  /** The host's preference store, by key; the module owns the key and the shape. */
  readonly preferences: AgentPreferencePort;
  /** The live connection, read at each fence; a throw is treated as "not current". */
  readonly connection: () => AgentConnection;
}

/** One agent, narrowed to what a directory row, a read-back and a pin draw. */
export interface AgentRecord {
  /** The engine's agent id. */
  readonly id: string;
  /** The name the engine reports, as it reports it; empty when it named none. */
  readonly name: string;
  /** The description the engine reports, or `null` when it stated none. */
  readonly description: string | null;
}

/**
 * Every way these verbs can fail.
 *
 * The code is the branch key a page maps to its own copy; `detail` is the
 * English sentence for a log or a diagnostic and is never translated. They are
 * kept apart rather than collapsed into one "failed" because the recoveries
 * differ: a stale target wants a refreshed listing, a duplicate name wants the
 * reader to choose, and an unreadable reply says nothing about what was written.
 */
export const AGENT_COMMAND_FAILURE_CODES = [
  "INVALID_TARGET",
  "STALE_TARGET",
  "NOT_IN_HOME",
  "EMPTY_NAME",
  "EMPTY_DESCRIPTION",
  "DUPLICATE_NAME",
  "NOT_PINNED",
  "REFUSED",
  "UNREADABLE",
  "UNCONFIRMED",
  "READ_BACK_MISMATCH",
  "PIN_NOT_STORED",
] as const;

/** One failure code from {@link AGENT_COMMAND_FAILURE_CODES}. */
export type AgentCommandFailureCode = (typeof AGENT_COMMAND_FAILURE_CODES)[number];

/** One failed verb. */
export interface AgentCommandFailure {
  readonly ok: false;
  /** Which kind of failure, so a surface can pick its own sentence and recovery. */
  readonly code: AgentCommandFailureCode;
  /** English ASCII detail for a log; the engine's own words when it gave any. */
  readonly detail: string;
  /**
   * Whether a write request was handed to a port before this failure.
   *
   * True does not mean the engine took it: it means a surface must not say
   * "nothing was written" without re-reading, because the request left this
   * process. It is set for a refusal that travelled and for any write whose
   * fate the read-back could not settle.
   */
  readonly sent: boolean;
  /**
   * The name the rename half of a save did land, when the pin half then failed.
   *
   * A profile save is two writes; a surface that reports only "save failed" over
   * a rename that stuck would tell the reader the opposite of what happened.
   */
  readonly renamedTo?: string;
}

/** One verb's answer: a value, or the failure with its code. */
export type AgentCommandResult<T> = { readonly ok: true; readonly value: T } | AgentCommandFailure;

/**
 * What proved a write.
 *
 * `answered` is the engine's correlated reply plus the read-back; `readback` is
 * a reading alone, because the reply was lost, absent or negative while the
 * record already stated what the caller asked for, or because the verb wrote only
 * the local preference and the engine had nothing to confirm.
 */
export type AgentWriteConfirmation = "answered" | "readback";

/** One confirmed field write: the record as it now reads. */
export interface AgentWriteSuccess {
  /** The agent as the read-back stated it. */
  readonly agent: AgentRecord;
  /** What proved the write. */
  readonly confirmation: AgentWriteConfirmation;
}

/** The pinned agents of this home, and the ids its listing did not name. */
export interface PinnedAgentReading {
  /** The pinned agents, in the order the set stores them. */
  readonly agents: readonly AgentRecord[];
  /** The stored ids this home's listing did not return; left in the file. */
  readonly droppedIds: readonly string[];
}

/** One pin, with the set as it reads afterwards. */
export interface AgentPinSuccess extends AgentWriteSuccess {
  /** The pinned ids after this verb, in pin order. */
  readonly pinnedIds: readonly string[];
  /** Whether the save half of a profile save renamed the agent first. */
  readonly renamed: boolean;
  /** Whether the agent was already pinned, so nothing was written. */
  readonly alreadyPinned: boolean;
}

/** One unpin, with the set as it reads afterwards. */
export interface AgentUnpinSuccess {
  readonly pinnedIds: readonly string[];
}

/** One located profile: the pinned agent its name names, plus the set. */
export interface AgentProfileSuccess {
  readonly agent: AgentRecord;
  readonly pinnedIds: readonly string[];
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns it when it is a non-blank string */
function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * One failure value.
 *
 * @param code the branch key
 * @param detail the English sentence for a log
 * @param extra whether a write was sent, and the name a partial save landed
 * @returns the failure
 */
function failure(
  code: AgentCommandFailureCode,
  detail: string,
  extra: { readonly sent?: boolean; readonly renamedTo?: string } = {},
): AgentCommandFailure {
  const base: AgentCommandFailure = { ok: false, code, detail, sent: extra.sent === true };

  return extra.renamedTo === undefined ? base : { ...base, renamedTo: extra.renamedTo };
}

/**
 * One agent record off the wire.
 *
 * The name is kept exactly as the engine reported it, including the empty string:
 * a nameless agent must not be treated as one named after its id, because the
 * profile verbs address agents by name and an id disguised as a name would load
 * or forget an agent the reader never named. A blank description is no
 * description.
 *
 * @param value any row the engine returned
 * @returns the record, or `null` when the row names no agent
 */
function agentRecordOf(value: unknown): AgentRecord | null {
  if (!isRecord(value)) return null;

  const id = nonEmptyText(value["id"]);

  if (id === null) return null;

  const name = value["name"];
  const description = nonEmptyText(value["description"]);

  return {
    id,
    name: typeof name === "string" ? name : "",
    description,
  };
}

/**
 * The whole agent listing off one `agent.list` answer.
 *
 * One unreadable row makes the listing unreadable rather than dropping that row:
 * a directory that silently hid an agent would offer a shorter list than the
 * engine has, and the pinned set could then report a real agent as dropped.
 *
 * @param data the answered payload
 * @returns the records, or `null` when the payload is not a listing
 */
function agentRowsOf(data: unknown): readonly AgentRecord[] | null {
  const payload = isRecord(data) ? data["agents"] : undefined;

  if (!Array.isArray(payload)) return null;

  const records: AgentRecord[] = [];

  for (const row of payload) {
    const record = agentRecordOf(row);

    if (record === null) return null;

    records.push(record);
  }

  return records;
}

/** What one request produced, before the verb decides what it means. */
type SentAnswer =
  | { readonly kind: "answered"; readonly data: unknown }
  | { readonly kind: "not-answered"; readonly reply: CommandReply }
  | { readonly kind: "refused"; readonly detail: string; readonly reply: CommandReply }
  | { readonly kind: "threw"; readonly detail: string };

/**
 * Issue one request and classify only its delivery, not its meaning.
 *
 * The classification stops here because the read-back decides what a verb
 * reports; this side only needs to know whether an answer arrived, whether the
 * engine said no, or whether the request never got an answer at all.
 *
 * @param port the host's port
 * @param call the capability and body
 * @returns the classified answer
 */
async function send(port: AgentCommandPort, call: CommandCall): Promise<SentAnswer> {
  let reply: CommandReply;

  try {
    reply = await port.invoke(call);
  } catch (thrown: unknown) {
    return {
      kind: "threw",
      detail:
        thrown instanceof Error && thrown.message !== ""
          ? thrown.message
          : "the command path failed without a message",
    };
  }

  if (!reply.ok) {
    return {
      kind: "refused",
      detail: reply.engineText ?? reply.detail ?? `the engine refused the request (${reply.code})`,
      reply,
    };
  }

  return reply.completion === "answered"
    ? { kind: "answered", data: reply.data }
    : { kind: "not-answered", reply };
}

/**
 * The failure a read verb reports for a request it could not read.
 *
 * @param answer the classified answer
 * @returns the failure, with `sent` false because a read was never sent
 */
function readFailure(answer: SentAnswer): AgentCommandFailure {
  if (answer.kind === "refused") return failure("REFUSED", answer.detail);
  if (answer.kind === "threw") return failure("UNREADABLE", answer.detail);

  return failure("UNREADABLE", "the engine did not confirm the request.");
}

/** @param target the page's captured agent and connection */
function targetIsReadable(target: AgentCommandTarget): boolean {
  const scope: AgentConnection | undefined = target.scope;

  return (
    typeof target.agentId === "string" &&
    target.agentId !== "" &&
    typeof scope === "object" &&
    scope !== null &&
    typeof scope.home === "string" &&
    scope.home !== "" &&
    Number.isSafeInteger(scope.generation) &&
    scope.generation >= 0
  );
}

/**
 * The live connection, or `null` when it could not be read.
 *
 * A host that throws from its connection getter is treated as having no current
 * binding: nothing may be written under a binding this side cannot name.
 *
 * @param port the host's port
 * @returns the live connection, or `null`
 */
function liveConnection(port: AgentCommandPort): AgentConnection | null {
  try {
    return port.connection();
  } catch {
    return null;
  }
}

/**
 * Whether the captured connection is still the live one.
 *
 * @param port the host's port
 * @param scope the connection the page captured
 * @returns whether a write or a late reading still belongs to that page
 */
function isCurrent(port: AgentCommandPort, scope: AgentConnection): boolean {
  const live = liveConnection(port);

  return live !== null && live.home === scope.home && live.generation === scope.generation;
}

/**
 * Read the agent directory of the live home.
 *
 * @param port the host's port
 * @returns every listed agent, or the sentence saying why not
 */
export async function listAgentRecords(
  port: AgentCommandPort,
): Promise<AgentCommandResult<readonly AgentRecord[]>> {
  const answer = await send(port, { capability: AGENT_LIST, body: {} });

  if (answer.kind !== "answered") return readFailure(answer);

  const records = agentRowsOf(answer.data);

  if (records === null) return failure("UNREADABLE", "the engine returned no agent listing.");

  return { ok: true, value: records };
}

/**
 * Read one agent back, under the connection the page captured.
 *
 * The answer must name the id that was asked for; a record for another agent is
 * reported as not in this home rather than projected onto the target, because
 * an unscoped capability is addressed by id alone and the identity check is the
 * only proof a host gets.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @returns the record, or the failure
 */
export async function readAgentRecord(
  port: AgentCommandPort,
  target: AgentCommandTarget,
): Promise<AgentCommandResult<AgentRecord>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  if (!isCurrent(port, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was read under is no longer current.",
    );
  }

  const answer = await send(port, { capability: AGENT_GET, body: { agent_id: target.agentId } });

  if (answer.kind !== "answered") return readFailure(answer);

  const record = agentRecordOf(isRecord(answer.data) ? answer.data["agent"] : undefined);

  if (record === null || record.id !== target.agentId) {
    return failure("NOT_IN_HOME", "this home returned no agent for that id.");
  }

  if (!isCurrent(port, target.scope)) {
    return failure("STALE_TARGET", "the connection changed while the agent was being read.");
  }

  return { ok: true, value: record };
}

/**
 * The pinned agent ids, as this shell's preference file states them.
 *
 * Deliberately tolerant: the key may be missing, the value may not be an array,
 * entries may not be strings, and the same id may appear twice. A preference
 * file is edited by every build that ever ran, so a reader that refused the whole
 * set over one unusable entry would make one bad write permanent. Order is the
 * file's order, first occurrence wins, and an empty result is a real answer.
 *
 * @param preferences the host's preference store
 * @returns the stored ids, in pin order
 */
export function readPinnedAgentIds(preferences: AgentPreferencePort): readonly string[] {
  const stored = preferences.get(AGENT_PIN_KEY);

  if (!Array.isArray(stored)) return [];

  const ids: string[] = [];
  const seen = new Set<string>();

  for (const entry of stored) {
    if (typeof entry !== "string" || entry === "" || seen.has(entry)) continue;

    seen.add(entry);
    ids.push(entry);
  }

  return ids;
}

/**
 * Resolve the pinned set against the live home's records.
 *
 * Ids the listing does not return are reported as dropped and left in the file:
 * a home that is briefly unreadable, or a pin written by a build that could not
 * finish, must not make the next launch delete the reader's choices.
 *
 * @param port the host's port
 * @returns the pinned records in pin order, and the ids that did not resolve
 */
export async function pinnedAgentRecords(
  port: AgentCommandPort,
): Promise<AgentCommandResult<PinnedAgentReading>> {
  const ids = readPinnedAgentIds(port.preferences);

  // Nothing pinned, so nothing to ask the engine: an empty set is reported
  // without a directory read, and a disconnected shell can still say "none".
  if (ids.length === 0) return { ok: true, value: { agents: [], droppedIds: [] } };

  const listed = await listAgentRecords(port);

  if (!listed.ok) return listed;

  const byId = new Map(listed.value.map((agent) => [agent.id, agent] as const));
  const agents: AgentRecord[] = [];
  const droppedIds: string[] = [];

  for (const id of ids) {
    const agent = byId.get(id);

    if (agent === undefined) droppedIds.push(id);
    else agents.push(agent);
  }

  return { ok: true, value: { agents, droppedIds } };
}

/**
 * Write one field and confirm it from the record.
 *
 * The arms are ordered by what the read-back can prove, not by what the reply
 * claimed: a target that moved makes every later reading somebody else's, a
 * record that already states the wanted value settles the request, and only then
 * does the reply's own classification decide the sentence. The request may have
 * been accepted and never answered, or answered and never applied; both are
 * reported for what the reading shows.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param field the one field this write patches
 * @param value the value to write
 * @returns the record as it reads back, or the failure
 */
async function writeAgentField(
  port: AgentCommandPort,
  target: AgentCommandTarget,
  field: "name" | "description",
  value: string,
): Promise<AgentCommandResult<AgentWriteSuccess>> {
  const answer = await send(port, {
    capability: AGENT_UPDATE,
    body: { agent_id: target.agentId, body: { [field]: value } },
  });

  const reading = await readAgentRecord(port, target);

  // A moved binding, or a home that no longer holds the id, is the reading's
  // answer even when the reply was positive: the change belongs to the page that
  // asked, and this one may not report it as the record the reader sees.
  if (!reading.ok && (reading.code === "STALE_TARGET" || reading.code === "NOT_IN_HOME")) {
    return { ...reading, sent: true };
  }

  const record = reading.ok ? reading.value : null;
  const matched = record !== null && record[field] === value;

  if (matched) {
    return {
      ok: true,
      value: { agent: record, confirmation: answer.kind === "answered" ? "answered" : "readback" },
    };
  }

  if (answer.kind === "refused") return failure("REFUSED", answer.detail, { sent: true });
  if (answer.kind === "threw") return failure("UNREADABLE", answer.detail, { sent: true });

  if (answer.kind === "not-answered") {
    return failure(
      "UNCONFIRMED",
      "the engine did not answer, and the record does not read back the value.",
      { sent: true },
    );
  }

  return failure("READ_BACK_MISMATCH", `the ${field} did not read back as it was written.`, {
    sent: true,
  });
}

/**
 * Rename one agent and read the new name back.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param name the name the reader typed
 * @returns the agent as it reads back, or the failure
 */
export async function renameAgent(
  port: AgentCommandPort,
  target: AgentCommandTarget,
  name: string,
): Promise<AgentCommandResult<AgentWriteSuccess>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  const wanted = name.trim();

  if (wanted === "") return failure("EMPTY_NAME", "an agent name cannot be blank.");

  if (!isCurrent(port, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was read under is no longer current.",
    );
  }

  return writeAgentField(port, target, "name", wanted);
}

/**
 * Replace one agent's description and read it back.
 *
 * The description is set, not merged: the frozen command takes the text the
 * reader typed as the whole description of that agent.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param description the text the reader typed
 * @returns the agent as it reads back, or the failure
 */
export async function describeAgent(
  port: AgentCommandPort,
  target: AgentCommandTarget,
  description: string,
): Promise<AgentCommandResult<AgentWriteSuccess>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  const wanted = description.trim();

  if (wanted === "") return failure("EMPTY_DESCRIPTION", "an agent description cannot be blank.");

  if (!isCurrent(port, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was read under is no longer current.",
    );
  }

  return writeAgentField(port, target, "description", wanted);
}

/** What a pin may do besides pinning: the optional rename the frozen command does. */
export interface AgentPinOptions {
  /** The name to rename the agent to before pinning it; blank or absent skips it. */
  readonly label?: string;
}

/**
 * Pin one agent, optionally renaming it first.
 *
 * The id that reaches the preference is the one the read-back named, never the
 * id the page captured: a rename that answered for another record must not leave
 * a pin pointing at it. A second pin of an already-pinned agent reads the set
 * and reports that, so a doubled trigger converges instead of writing twice.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param options the optional rename
 * @returns the pin, with the set as it reads afterwards
 */
export async function pinAgent(
  port: AgentCommandPort,
  target: AgentCommandTarget,
  options: AgentPinOptions = {},
): Promise<AgentCommandResult<AgentPinSuccess>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  if (!isCurrent(port, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was read under is no longer current.",
    );
  }

  const label = options.label?.trim() ?? "";
  let agent: AgentRecord;
  let confirmation: AgentWriteConfirmation = "readback";
  let renamed = false;

  if (label === "") {
    const reading = await readAgentRecord(port, target);

    if (!reading.ok) return reading;

    agent = reading.value;
  } else {
    const write = await renameAgent(port, target, label);

    if (!write.ok) return write;

    // The same source: the id and the name the pin records are the ones the
    // read-back just stated, so a pin cannot outlive the record it was meant for.
    agent = write.value.agent;
    confirmation = write.value.confirmation;
    renamed = true;
  }

  const pinnedBefore = readPinnedAgentIds(port.preferences);

  if (pinnedBefore.includes(agent.id)) {
    return {
      ok: true,
      value: { agent, confirmation, pinnedIds: pinnedBefore, renamed, alreadyPinned: true },
    };
  }

  if (!isCurrent(port, target.scope)) {
    return failure("STALE_TARGET", "the connection changed before the pin was stored.", {
      sent: true,
      ...(renamed ? { renamedTo: agent.name } : {}),
    });
  }

  const pinnedIds = [...pinnedBefore, agent.id];
  port.preferences.set(AGENT_PIN_KEY, pinnedIds);

  const pinnedAfter = readPinnedAgentIds(port.preferences);

  // Read back from the same source the write went to: a store that refused or
  // dropped the value must not be reported as a stored pin.
  if (!pinnedAfter.includes(agent.id)) {
    return failure("PIN_NOT_STORED", "the pin was written but the same store does not read it.", {
      sent: true,
      ...(renamed ? { renamedTo: agent.name } : {}),
    });
  }

  return {
    ok: true,
    value: { agent, confirmation, pinnedIds: pinnedAfter, renamed, alreadyPinned: false },
  };
}

/**
 * Save the current agent as a profile: rename it to the profile name, then pin it.
 *
 * The page has already shown the confirmation; this is the two writes the frozen
 * command performs, in that order, each one confirmed by a read. A blank name is
 * refused before anything is sent, because renaming an agent to nothing would
 * then have to be undone by a second write.
 *
 * @param port the host's port
 * @param target the agent and the connection it was captured under
 * @param name the profile name the reader confirmed
 * @returns the pin, with the set as it reads afterwards
 */
export async function saveAgentProfile(
  port: AgentCommandPort,
  target: AgentCommandTarget,
  name: string,
): Promise<AgentCommandResult<AgentPinSuccess>> {
  if (name.trim() === "") return failure("EMPTY_NAME", "a profile name cannot be blank.");

  return pinAgent(port, target, { label: name });
}

/**
 * Forget one pinned agent in this shell's preference file.
 *
 * The write is local, so there is no engine call to make: an id whose agent this
 * home cannot list is exactly the entry a reader most needs to remove. What is
 * required is that the id was pinned at all, and that the same store reads it
 * back as gone.
 *
 * @param port the host's port
 * @param target the agent and the connection the page captured it under
 * @returns the set as it reads afterwards, or the failure
 */
export async function unpinAgent(
  port: AgentCommandPort,
  target: AgentCommandTarget,
): Promise<AgentCommandResult<AgentUnpinSuccess>> {
  if (!targetIsReadable(target)) {
    return failure("INVALID_TARGET", "the target names no agent and no connection.");
  }

  if (!isCurrent(port, target.scope)) {
    return failure(
      "STALE_TARGET",
      "the connection this target was read under is no longer current.",
    );
  }

  const pinnedBefore = readPinnedAgentIds(port.preferences);

  if (!pinnedBefore.includes(target.agentId)) {
    return failure("NOT_PINNED", "this agent is not in the pinned set.");
  }

  const pinnedIds = pinnedBefore.filter((id) => id !== target.agentId);

  if (pinnedIds.length === 0) port.preferences.delete(AGENT_PIN_KEY);
  else port.preferences.set(AGENT_PIN_KEY, pinnedIds);

  const pinnedAfter = readPinnedAgentIds(port.preferences);

  if (pinnedAfter.includes(target.agentId)) {
    return failure(
      "PIN_NOT_STORED",
      "the unpin was written but the same store still reads the id.",
      {
        sent: true,
      },
    );
  }

  return { ok: true, value: { pinnedIds: pinnedAfter } };
}

/**
 * The one pinned agent a profile name names.
 *
 * Resolution is by the name the engine states for the pinned records of this
 * home, not by anything the preference file stores. Zero matches is a missing
 * profile; more than one is the ambiguous case the engine allows and this side
 * refuses, because choosing one would load or forget an agent nobody selected.
 *
 * @param port the host's port
 * @param name the profile name the reader typed
 * @returns the located agent and the pinned set, or the failure
 */
async function resolvePinnedName(
  port: AgentCommandPort,
  name: string,
): Promise<AgentCommandResult<AgentProfileSuccess>> {
  const wanted = name.trim();

  if (wanted === "") return failure("EMPTY_NAME", "a profile name cannot be blank.");

  const pinned = await pinnedAgentRecords(port);

  if (!pinned.ok) return pinned;

  const matches = pinned.value.agents.filter((agent) => agent.name.trim() === wanted);

  if (matches.length === 0) {
    return failure("NOT_PINNED", "no pinned agent of this home carries that name.");
  }

  if (matches.length > 1) {
    return failure("DUPLICATE_NAME", "more than one pinned agent carries that name.");
  }

  const agent = matches[0];

  if (agent === undefined)
    return failure("NOT_PINNED", "no pinned agent of this home carries that name.");

  return { ok: true, value: { agent, pinnedIds: readPinnedAgentIds(port.preferences) } };
}

/**
 * Locate the agent a saved profile name refers to.
 *
 * This is a read: nothing is switched here. The caller owns the switch, because
 * only a host knows which session may be rebound and what confirmation a switch
 * needs.
 *
 * @param port the host's port
 * @param name the profile name the reader typed
 * @returns the located agent and the pinned set, or the failure
 */
export async function loadAgentProfile(
  port: AgentCommandPort,
  name: string,
): Promise<AgentCommandResult<AgentProfileSuccess>> {
  return resolvePinnedName(port, name);
}

/**
 * Forget a saved profile: drop its pinned entry, and leave the agent alone.
 *
 * The agent, its conversations and their history are untouched; deleting a
 * profile only stops this shell from offering that agent under that name. The
 * located record is returned so a surface can say which agent the name referred
 * to, which is the one thing a reader cannot derive from the preference file.
 *
 * @param port the host's port
 * @param name the profile name the reader confirmed
 * @returns the located agent and the set as it reads afterwards, or the failure
 */
export async function deleteAgentProfile(
  port: AgentCommandPort,
  name: string,
): Promise<AgentCommandResult<AgentProfileSuccess>> {
  // The page captured no agent scope for a name-addressed verb, so the live
  // connection read here is the only scope the following local write can be
  // fenced with. Without one there is nothing to fence against, and the entry is
  // left alone rather than removed under a home this side cannot name.
  const scope = liveConnection(port);

  if (scope === null) {
    return failure(
      "STALE_TARGET",
      "the connection could not be read, so the entry was left alone.",
    );
  }

  const located = await resolvePinnedName(port, name);

  if (!located.ok) return located;

  const { agent } = located.value;
  const removed = await unpinAgent(port, { agentId: agent.id, scope });

  if (!removed.ok) return removed;

  return { ok: true, value: { agent, pinnedIds: removed.value.pinnedIds } };
}
