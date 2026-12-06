/**
 * The autostart route: one channel, one operation discriminator, and one home's
 * login-item reading.
 *
 * ## Why one channel rather than one per verb
 *
 * The two operations are the same question from two directions: `read` reports
 * what Task Scheduler holds for the home the shell is hosting, and `set` asks
 * for a state and answers with what the machine holds afterwards. They share the
 * reply shape and the failure vocabulary, and a second channel name would let a
 * page ask on one name and be answered on another. The allowlist can only guard
 * a name the page cannot reach, so the decision stays in one name with a closed
 * operation list.
 *
 * ## Why the reading keeps the host's two absences
 *
 * `supported` and `home` are part of the reading rather than an error: "this
 * platform has no login item" and "no engine home is open" are answers the
 * settings page draws differently from a failed read (no switch for the first,
 * an explanation for the second). The words in `reason` are the host's own and
 * are quoted, never rewritten, because "off" and "we could not tell" are
 * different answers.
 *
 * ## Why the two absences also have failure codes
 *
 * The route classifies the two readings that mean "there is nothing to operate
 * on" as refusals (`unsupported`, `no-home`) so the wire's failure vocabulary
 * names them. The renderer transport turns those two codes back into exactly the
 * reading the host produced, which is why the page still draws the host's own
 * sentence and still withholds the switch on an unsupported platform. The
 * remaining codes are transport facts: the host broke its port contract
 * (`refused`), the request outlived its budget (`timeout`), the bridge could not
 * be reached (`disconnected`), the page moved while the request was out
 * (`stale`, owned by the page's scope guard), or the payload was not a request
 * this route reads (`invalid-request`).
 */

/** The one channel this route answers on. */
export const AUTOSTART_RUN_CHANNEL = "bridge:control.autostart.run" as const;

/**
 * The operations the route answers, in the route's own spelling.
 *
 * Closed here so a page that sent an unknown spelling is refused instead of
 * falling through to whichever branch happened to be last.
 */
export const AUTOSTART_RUN_OPERATIONS = ["read", "set"] as const;

/** One operation from {@link AUTOSTART_RUN_OPERATIONS}. */
export type AutostartRunOperation = (typeof AUTOSTART_RUN_OPERATIONS)[number];

/**
 * The machine's own verdict about one home's scheduled task.
 *
 * The words are the core plan's own. `enabled` folds `absent`, `stale` and
 * `unknown` into `false`; a command receipt that has to say which one it is reads
 * this instead. Optional on the reading, because a host that cannot state one is
 * not reporting `absent` for it.
 */
export type AutostartMachineState = "registered" | "absent" | "stale" | "unknown";

/**
 * One home's login-item facts, as the main process read them.
 *
 * The shape mirrors the host's answer field for field. It is restated here
 * rather than imported from the main process because the renderer may not
 * value-import a host module; the host compiles against this interface
 * structurally.
 */
export interface AutostartReading {
  /** True only when the machine was read back as this home's own registration. */
  readonly enabled: boolean;
  /** Real path of the home this answer is about; empty when there is none. */
  readonly home: string;
  /** False only on a platform the host does not implement. */
  readonly supported: boolean;
  /** The machine's own verdict, when the host can state one. */
  readonly state?: AutostartMachineState;
  /** The host's own explanation, when the state needs one. Quoted, never edited. */
  readonly reason?: string;
}

/** One read request. */
export interface AutostartReadRunRequest {
  readonly operation: "read";
}

/** One write request: the state the reader asked for. */
export interface AutostartSetRunRequest {
  readonly operation: "set";
  /** The state to ask the machine for; the answer is what it holds afterwards. */
  readonly enabled: boolean;
}

/** One request the route accepts. */
export type AutostartRunRequest = AutostartReadRunRequest | AutostartSetRunRequest;

/**
 * The failure codes this route answers with.
 *
 * Restated by the renderer transport and the route, compared in both tests, so a
 * code added on one side only cannot be silently unclassified on the other.
 */
export const AUTOSTART_RUN_FAILURE_CODES = [
  /** The host has no implementation on this platform; its sentence is in `detail`. */
  "unsupported",
  /** No engine home is open, so there is nothing to read or change. */
  "no-home",
  /** The host broke its port contract (it threw); its message is in `detail`. */
  "refused",
  /** The host did not answer inside the request's budget; the state is unknown. */
  "timeout",
  /** There was no live bridge to ask the main process on. */
  "disconnected",
  /** The pane's home moved while the request was out; the answer is not delivered. */
  "stale",
  /** The payload is not an autostart operation this route reads. */
  "invalid-request",
] as const;

/** One code from {@link AUTOSTART_RUN_FAILURE_CODES}. */
export type AutostartRunFailureCode = (typeof AUTOSTART_RUN_FAILURE_CODES)[number];

/**
 * One refusal, with the host's own sentence when it wrote one.
 *
 * `detail` is English text and is never translated; the page quotes it. A
 * refusal is a value, not a rejected promise, because a machine state is an
 * answer the settings section has to be able to draw.
 */
export interface AutostartRunFailureReply {
  readonly ok: false;
  readonly code: AutostartRunFailureCode;
  /** The host's sentence, or the route's own statement about the request. */
  readonly detail: string;
}

/**
 * One answer.
 *
 * `operation` echoes the request's discriminator so a page can prove the reading
 * belongs to the operation it asked for: a write's read-back can never be drawn
 * as the answer to a read.
 */
export type AutostartRunReply =
  | {
      readonly ok: true;
      readonly operation: AutostartRunOperation;
      readonly reading: AutostartReading;
    }
  | AutostartRunFailureReply;

/** One request the route could not read. */
export interface AutostartRunRequestRefusal {
  readonly ok: false;
  /** English sentence naming what the payload was missing. */
  readonly detail: string;
}

/** A request the route read, or its refusal. */
export type AutostartRunRequestDecoded =
  { readonly ok: true; readonly request: AutostartRunRequest } | AutostartRunRequestRefusal;

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is one of the operations above */
function isOperation(value: unknown): value is AutostartRunOperation {
  return (
    typeof value === "string" && (AUTOSTART_RUN_OPERATIONS as readonly string[]).includes(value)
  );
}

/**
 * Read a request off the wire.
 *
 * Only the declared members are read: an extra field is ignored rather than
 * refused, because a page that sends a future member is still asking a question
 * this build answers.
 *
 * @param value the untrusted payload
 * @returns the request, or the sentence naming what was wrong
 */
export function decodeAutostartRunRequest(value: unknown): AutostartRunRequestDecoded {
  if (!isRecord(value)) {
    return { ok: false, detail: "The autostart request is not an object." };
  }

  const operation = value["operation"];

  if (!isOperation(operation)) {
    return {
      ok: false,
      detail: `The autostart request names no operation this route answers; expected one of ${AUTOSTART_RUN_OPERATIONS.join(", ")}.`,
    };
  }

  if (operation === "read") return { ok: true, request: { operation } };

  const enabled = value["enabled"];

  if (typeof enabled !== "boolean") {
    return { ok: false, detail: "The autostart set request has no boolean `enabled`." };
  }

  return { ok: true, request: { operation, enabled } };
}

/**
 * Read a reading off the wire.
 *
 * @param value the untrusted value
 * @returns the reading, or `null` when a required member is missing or mis-typed
 */
export function decodeAutostartReading(value: unknown): AutostartReading | null {
  if (!isRecord(value)) return null;

  const { enabled, home, supported, reason, state } = value;

  if (typeof enabled !== "boolean" || typeof home !== "string" || typeof supported !== "boolean") {
    return null;
  }

  if (reason !== undefined && typeof reason !== "string") return null;
  if (state !== undefined && !isMachineState(state)) return null;

  return {
    enabled,
    home,
    supported,
    ...(state === undefined ? {} : { state }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/** @param value any value @returns whether it is one of the machine's words */
function isMachineState(value: unknown): value is AutostartMachineState {
  return (
    typeof value === "string" &&
    (["registered", "absent", "stale", "unknown"] as readonly string[]).includes(value)
  );
}

/** @param value any value @returns whether it is one of the failure codes above */
function isFailureCode(value: unknown): value is AutostartRunFailureCode {
  return (
    typeof value === "string" && (AUTOSTART_RUN_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/**
 * Read a reply off the wire.
 *
 * @param value the untrusted value
 * @returns the reply, or `null` when it is neither arm this route can produce
 */
export function decodeAutostartRunReply(value: unknown): AutostartRunReply | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === false) {
    const { code, detail } = value;

    return typeof detail === "string" && isFailureCode(code) ? { ok: false, code, detail } : null;
  }

  if (value["ok"] !== true) return null;

  const operation = value["operation"];
  const reading = decodeAutostartReading(value["reading"]);

  return isOperation(operation) && reading !== null ? { ok: true, operation, reading } : null;
}
