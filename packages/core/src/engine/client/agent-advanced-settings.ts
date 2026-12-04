/**
 * The agent-advanced settings verbs both shells share: secret key names and the
 * device-wide experiment switchboard.
 *
 * ## What this module may answer
 *
 * The engine's `agent.secretList` reply carries the stored secrets as plaintext
 * `{ key, value }` pairs -- the capability's own contract says so. This module
 * is the boundary where the value stops: it reads the key of each entry, never
 * binds the value to a local, and every answer it returns contains key names
 * only. There is no field on {@link AgentSecretKey} that could carry a value,
 * so the promise is structural rather than a redaction step a later change has
 * to remember. The single value a reader types travels the other way, inside
 * {@link AgentSecretBatch}, and leaves this module exactly once -- in the
 * request body.
 *
 * ## Why the write is checked against its own reply
 *
 * `agent.secretApply` answers the sorted key names the engine now stores. That
 * is still the engine's account of the request it just accepted, not proof of
 * what it stored, so the panel demands a fresh list read afterwards (the state
 * machine in `page/settings/secret-settings-state` owns that protocol). This
 * module adds the cheap local check: a reply that omits a key the request asked
 * to store is a disagreement, and it is reported as one rather than passed on
 * as an accepted write.
 *
 * The experiment switch is device-wide by contract (`scope: none`), and its
 * write answer is the whole switchboard rather than the one row it changed.
 * That makes the same check possible and stronger: the returned snapshot is
 * compared with the requested state for the requested id, and a snapshot that
 * disagrees -- or omits the id -- is reported as a mismatch. The panel then
 * still reads again, because a reply is not an observation.
 *
 * ## Fixed sentences, never the engine's text
 *
 * Every failure carries a sentence this module wrote. The engine's `detail` and
 * `engineText` are untrusted and may embed a submitted value or a wire payload,
 * so none of them is copied into a result. Callers branch on `code` and display
 * `detail` verbatim.
 *
 * ## Stateless by construction
 *
 * Nothing here caches, orders, compares generations or reads a clock. The agent
 * id is the request (the capabilities carry no runtime scope), the batch is the
 * only value carrier, and two calls are two questions. The host that owns the
 * connection decides whether a generation is still current; that check needs a
 * before-and-after comparison this module cannot make on its own.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientError, EngineClientErrorCode } from "./errors";
import type { CommandRequest, CommandResult } from "./types";

/* ------------------------------------------------------------------------- */
/* Small decoders                                                            */
/* ------------------------------------------------------------------------- */

/**
 * A plain object, or `null`.
 *
 * Local rather than imported from the merge layer: this module is published
 * from the client barrel, and the merge envelope imports that barrel for its
 * frame type. Taking the helper from there would close the loop
 * `client/index -> this module -> merge/envelope -> client/index`, which the
 * repository's cycle gate refuses. Arrays are excluded here -- a record answer
 * is never a list, and a list answer is read by its own field.
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
function readString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/* ------------------------------------------------------------------------- */
/* Capabilities                                                              */
/* ------------------------------------------------------------------------- */

/** The list read: plaintext pairs in, key names out. */
const SECRET_LIST = "agent.secretList" satisfies CapabilityName;

/** The atomic batch write; the reply names the keys it now stores. */
const SECRET_APPLY = "agent.secretApply" satisfies CapabilityName;

/** The device-wide switchboard read. */
const EXPERIMENT_READ = "settings.getExperiments" satisfies CapabilityName;

/** The one-switch write, answered with the whole refreshed switchboard. */
const EXPERIMENT_WRITE = "settings.setExperiment" satisfies CapabilityName;

/* ------------------------------------------------------------------------- */
/* Bounds                                                                    */
/* ------------------------------------------------------------------------- */

/** Longest agent id this module forwards; ids are opaque and only bounded. */
export const ADVANCED_MAX_ID_CHARS = 256;

/** Longest secret name this module accepts or repeats. */
export const ADVANCED_MAX_SECRET_NAME_CHARS = 256;

/** Longest secret value this module will carry to the engine. */
export const ADVANCED_MAX_SECRET_VALUE_CHARS = 16_384;

/** Most keys one batch may touch, set and unset together. */
export const ADVANCED_MAX_BATCH_KEYS = 64;

/* ------------------------------------------------------------------------- */
/* Fixed sentences                                                           */
/* ------------------------------------------------------------------------- */

/** Shown when the key-name list could not be read. */
export const SECRET_READ_FAILED_SENTENCE = "The agent's secret key names could not be read.";

/** Shown when a batch could not be saved. */
export const SECRET_SAVE_FAILED_SENTENCE = "The secrets could not be saved.";

/** Shown when a save's own reply disagrees with the request. */
export const SECRET_MISMATCH_SENTENCE =
  "The engine reported different secret key names than the change requested.";

/** Shown when the switchboard could not be read. */
export const EXPERIMENT_READ_FAILED_SENTENCE = "The experiments could not be read.";

/** Shown when a switch could not be changed. */
export const EXPERIMENT_SAVE_FAILED_SENTENCE = "The experiment could not be changed.";

/** Shown when a switch's reply disagrees with the requested state. */
export const EXPERIMENT_MISMATCH_SENTENCE =
  "The engine reported a different experiment state than the change requested.";

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/** Why one advanced-settings request produced nothing. */
export type AgentAdvancedFailureCode =
  "read-failed" | "save-failed" | "mismatch" | EngineClientErrorCode;

/** One failure with a sentence this module owns. */
export interface AgentAdvancedFailure {
  readonly code: AgentAdvancedFailureCode;
  /** A fixed sentence; never the engine's own text. */
  readonly detail: string;
}

/** The outcome of one verb: a value, or a fixed failure. */
export type AgentAdvancedResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: AgentAdvancedFailure };

/** One stored key, as this module is willing to know it. */
export interface AgentSecretKey {
  /** The key name. Values do not exist on this shape. */
  readonly key: string;
}

/** One apply request: the only carrier of a typed value. */
export interface AgentSecretBatch {
  /** The agent whose secrets are patched. */
  readonly agentId: string;
  /** Keys to store, with the value the reader typed. */
  readonly set: Readonly<Record<string, string>>;
  /** Keys to remove. */
  readonly unset: readonly string[];
}

/** One experiment switch, as a settings surface draws it. */
export interface ExperimentRow {
  /** The engine's stable id, echoed by the set verb. */
  readonly id: string;
  /** The engine's own name for the switch. */
  readonly label: string;
  /** The engine's own sentence about what the switch does. */
  readonly description: string;
  /** The environment variable that pins the value, when the engine names one. */
  readonly envVar: string | null;
  /** The value in force at the moment of the read. */
  readonly enabled: boolean;
  /** Where that value came from. */
  readonly source: "override" | "env" | "default";
}

/** Whether a value is one of the three sources the engine reports. */
function isSource(value: unknown): value is ExperimentRow["source"] {
  return value === "override" || value === "env" || value === "default";
}

/* ------------------------------------------------------------------------- */
/* The port                                                                  */
/* ------------------------------------------------------------------------- */

/** What the verbs need from the channel. */
export interface AgentAdvancedSettingsPorts {
  /** Send one command and answer with its classified result. */
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/** The four verbs, in the order a surface calls them. */
export interface AgentAdvancedSettingsActions {
  /** Read one agent's stored key names; values are dropped at decode. */
  readonly readSecretNames: (
    agentId: string,
  ) => Promise<AgentAdvancedResult<readonly AgentSecretKey[]>>;
  /** Apply one batch; the answer is the key names the engine reports afterwards. */
  readonly applySecrets: (
    batch: AgentSecretBatch,
  ) => Promise<AgentAdvancedResult<readonly string[]>>;
  /** Read the device-wide switchboard. */
  readonly readExperiments: () => Promise<AgentAdvancedResult<readonly ExperimentRow[]>>;
  /** Flip one switch; the answer is the whole refreshed switchboard. */
  readonly setExperiment: (request: {
    readonly id: string;
    readonly enabled: boolean;
  }) => Promise<AgentAdvancedResult<readonly ExperimentRow[]>>;
}

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

/** A successful result. */
function ok<T>(value: T): AgentAdvancedResult<T> {
  return { ok: true, value };
}

/** A failure with a sentence this module owns. */
function failed<T>(code: AgentAdvancedFailure["code"], detail: string): AgentAdvancedResult<T> {
  return { ok: false, failure: { code, detail } };
}

/**
 * Fold one command failure into a fixed sentence.
 *
 * The client's own `detail` and the engine's `engineText` are deliberately not
 * read: either can embed the request body, and the request body can be a secret
 * value or a payload this surface never promised to show.
 */
function transportFailure<T>(error: EngineClientError, sentence: string): AgentAdvancedResult<T> {
  // The code is classified vocabulary, not engine text; a surface that wants to
  // distinguish "not connected" from "refused" may, and the sentence stays fixed.
  return failed(error.code, sentence);
}

/** A bounded non-empty name or id, or `null`. */
function idOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

/**
 * A bounded agent id, or `null`.
 *
 * The id is forwarded exactly as given, but an id that is only whitespace is
 * refused: it would reach the engine as a valid-looking string that names no
 * agent, and every capability here treats the id as the whole scope.
 */
function agentIdOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= ADVANCED_MAX_ID_CHARS
    ? value
    : null;
}

/** Whether a key is safe to record as a data entry rather than a prototype hook. */
function isPlainKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

/**
 * Read one list answer into key names.
 *
 * The engine sends plaintext pairs. The value field is not read: the entry's
 * `key` is taken, and the record is then dropped. A malformed entry refuses the
 * whole answer rather than trimming it -- a shortened key list would read as
 * "these are all the keys", which is a claim this module cannot make.
 */
function decodeSecretNames(data: unknown): AgentAdvancedResult<readonly AgentSecretKey[]> {
  const body = asRecord(data);

  // A failed operation answers with an empty entry list, so the flag has to be
  // read before the list: "the engine refused" is not "this agent has none".
  if (body === null || body["success"] === false) {
    return failed("read-failed", SECRET_READ_FAILED_SENTENCE);
  }

  const entries = body["secrets"];

  if (!Array.isArray(entries)) {
    return failed("read-failed", SECRET_READ_FAILED_SENTENCE);
  }

  const names = new Set<string>();

  for (const entry of entries) {
    const record = asRecord(entry);
    const key = record === null ? null : idOf(record["key"], ADVANCED_MAX_SECRET_NAME_CHARS);

    if (key === null || !isPlainKey(key)) {
      return failed("read-failed", SECRET_READ_FAILED_SENTENCE);
    }

    names.add(key);
  }

  return ok([...names].sort().map((key) => ({ key }) satisfies AgentSecretKey));
}

/**
 * Read one apply answer into key names.
 *
 * The reply is already names only; the decode still validates it, because a
 * malformed answer is not an empty one.
 */
function decodeAppliedNames(data: unknown): AgentAdvancedResult<readonly string[]> {
  const body = asRecord(data);

  if (body === null || body["success"] === false) {
    return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
  }

  const entries = body["names"];

  if (!Array.isArray(entries)) {
    return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
  }

  const names = new Set<string>();

  for (const entry of entries) {
    const name = idOf(entry, ADVANCED_MAX_SECRET_NAME_CHARS);

    if (name === null) {
      return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
    }

    names.add(name);
  }

  return ok([...names].sort());
}

/** Read one switchboard answer into rows, refusing a partial one. */
function decodeExperiments(
  data: unknown,
  code: "read-failed" | "save-failed",
  failedSentence: string,
): AgentAdvancedResult<readonly ExperimentRow[]> {
  const body = asRecord(data);

  if (body === null || body["success"] === false) {
    return failed(code, failedSentence);
  }

  const entries = body["experiments"];

  if (!Array.isArray(entries)) {
    return failed(code, failedSentence);
  }

  const rows: ExperimentRow[] = [];

  for (const entry of entries) {
    const record = asRecord(entry);
    const id = record === null ? null : idOf(record["id"], ADVANCED_MAX_ID_CHARS);
    const label = record === null ? null : readString(record["label"]);
    const description = record === null ? null : readString(record["description"]);
    const enabled = record?.["enabled"];
    const source = record?.["source"];
    const envVar = record === null ? null : record["envVar"];

    if (
      id === null ||
      label === null ||
      description === null ||
      typeof enabled !== "boolean" ||
      !isSource(source) ||
      (envVar !== undefined && typeof envVar !== "string")
    ) {
      return failed(code, failedSentence);
    }

    rows.push({
      id,
      label,
      description,
      envVar: typeof envVar === "string" ? envVar : null,
      enabled,
      source,
    });
  }

  return ok(rows);
}

/* ------------------------------------------------------------------------- */
/* Request construction                                                      */
/* ------------------------------------------------------------------------- */

/** The list request; the agent id is the whole scope of this capability. */
function listRequest(agentId: string): CommandRequest {
  return { capability: SECRET_LIST, body: { agent_id: agentId } };
}

/** The apply request, the only place a typed value leaves this module. */
function applyRequest(batch: AgentSecretBatch): CommandRequest {
  return {
    capability: SECRET_APPLY,
    body: {
      agent_id: batch.agentId,
      set: { ...batch.set },
      unset: [...batch.unset],
    },
  };
}

/** The device-wide read: no body and no runtime scope. */
function experimentsRequest(): CommandRequest {
  return { capability: EXPERIMENT_READ, body: {} };
}

/** The one-switch write, also device-wide. */
function experimentWriteRequest(request: {
  readonly id: string;
  readonly enabled: boolean;
}): CommandRequest {
  return {
    capability: EXPERIMENT_WRITE,
    body: { experiment_id: request.id, enabled: request.enabled },
  };
}

/**
 * Validate the typed batch before anything is sent.
 *
 * A malformed batch is refused with the save sentence rather than a decode of
 * its own: the reader is told the save did not happen, which is the only fact
 * the surface can state.
 */
function checkBatch(batch: AgentSecretBatch): AgentAdvancedResult<AgentSecretBatch> {
  if (agentIdOf(batch.agentId) === null) {
    return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
  }

  const setEntries = Object.entries(batch.set);

  if (setEntries.length + batch.unset.length > ADVANCED_MAX_BATCH_KEYS) {
    return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
  }

  for (const [key, value] of setEntries) {
    if (
      idOf(key, ADVANCED_MAX_SECRET_NAME_CHARS) === null ||
      !isPlainKey(key) ||
      typeof value !== "string" ||
      value.length > ADVANCED_MAX_SECRET_VALUE_CHARS
    ) {
      return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
    }
  }

  for (const key of batch.unset) {
    if (idOf(key, ADVANCED_MAX_SECRET_NAME_CHARS) === null || !isPlainKey(key)) {
      return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
    }
  }

  if (setEntries.length === 0 && batch.unset.length === 0) {
    return failed("save-failed", SECRET_SAVE_FAILED_SENTENCE);
  }

  return ok(batch);
}

/* ------------------------------------------------------------------------- */
/* The verbs                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Build the four verbs over one channel.
 *
 * @param ports the send path
 * @returns the actions, bound to that channel
 */
export function createAgentAdvancedSettings(
  ports: AgentAdvancedSettingsPorts,
): AgentAdvancedSettingsActions {
  return {
    async readSecretNames(agentId) {
      if (agentIdOf(agentId) === null) {
        return failed("read-failed", SECRET_READ_FAILED_SENTENCE);
      }

      const answer = await ports.send(listRequest(agentId));

      return answer.ok
        ? decodeSecretNames(answer.data)
        : transportFailure(answer.error, SECRET_READ_FAILED_SENTENCE);
    },

    async applySecrets(batch) {
      const checked = checkBatch(batch);

      if (!checked.ok) return checked;

      const answer = await ports.send(applyRequest(checked.value));

      if (!answer.ok) {
        return transportFailure(answer.error, SECRET_SAVE_FAILED_SENTENCE);
      }

      const applied = decodeAppliedNames(answer.data);

      if (!applied.ok) return applied;

      // The reply is the engine's account of the request; a key the request
      // asked to store and the reply does not name is a disagreement. A key the
      // request asked to remove and the reply still names is one too.
      const present = new Set(applied.value);

      for (const key of Object.keys(checked.value.set)) {
        if (!present.has(key)) return failed("mismatch", SECRET_MISMATCH_SENTENCE);
      }

      for (const key of checked.value.unset) {
        if (present.has(key)) return failed("mismatch", SECRET_MISMATCH_SENTENCE);
      }

      return applied;
    },

    async readExperiments() {
      const answer = await ports.send(experimentsRequest());

      return answer.ok
        ? decodeExperiments(answer.data, "read-failed", EXPERIMENT_READ_FAILED_SENTENCE)
        : transportFailure(answer.error, EXPERIMENT_READ_FAILED_SENTENCE);
    },

    async setExperiment(request) {
      if (idOf(request.id, ADVANCED_MAX_ID_CHARS) === null) {
        return failed("save-failed", EXPERIMENT_SAVE_FAILED_SENTENCE);
      }

      const answer = await ports.send(experimentWriteRequest(request));

      if (!answer.ok) {
        return transportFailure(answer.error, EXPERIMENT_SAVE_FAILED_SENTENCE);
      }

      const decoded = decodeExperiments(
        answer.data,
        "save-failed",
        EXPERIMENT_SAVE_FAILED_SENTENCE,
      );

      if (!decoded.ok) return decoded;

      const changed = decoded.value.find((row) => row.id === request.id);

      if (changed === undefined || changed.enabled !== request.enabled) {
        return failed("mismatch", EXPERIMENT_MISMATCH_SENTENCE);
      }

      return decoded;
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The capability ids, for tests and diagnostics                             */
/* ------------------------------------------------------------------------- */

/**
 * The capability names this module sends.
 *
 * Exported so a test can prove the module speaks capability names and no wire
 * id, and so a route table that must register these capabilities can compare
 * against one list instead of four literals.
 */
export const AGENT_ADVANCED_CAPABILITIES = [
  SECRET_LIST,
  SECRET_APPLY,
  EXPERIMENT_READ,
  EXPERIMENT_WRITE,
] as const satisfies readonly CapabilityName[];

/** The request bodies one call may carry, as the contract declares them. */
export type AgentSecretApplyBody = CapabilityInput<"agent.secretApply">;
