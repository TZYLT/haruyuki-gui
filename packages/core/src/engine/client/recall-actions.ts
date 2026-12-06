/**
 * The recall actions: one status read, four typed writes, and the re-read every
 * write ends with.
 *
 * A write answer is a receipt: it says what the request did to the immediate
 * question, never what the index looks like afterwards. Enable and disable
 * therefore re-read the switch the receipt cannot promise, and cancel re-reads
 * because its receipt is explicitly not the terminal state. The settlement
 * types carry the receipt beside the re-read so a caller cannot mistake one for
 * the other; `enable`/`disable` expose `rereadRequired: true` on the receipt
 * itself.
 *
 * A build reply that says `started: false` is a refusal, not a receipt: the
 * engine declined (index off, a build already live, the space locked) and its
 * `reason` sentence is the message. `cancelled: false` is different - it is a
 * legal receipt that no live build matched, and the re-read decides what is
 * true.
 *
 * The state-dependent writes are gated by the caller's last decoded status (see
 * `./recall-state`); a gated refusal sends nothing. Caller values are validated
 * before the send, so an unreadable mode or build id costs no round trip.
 *
 * The injected transport owns the runtime scope, the frame, the request id and
 * the capability-to-wire mapping. This file names capabilities, never wire ids.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import { recallBuildBody } from "./recall-build-options.js";
import {
  RECALL_MAX_BUILD_ID_CHARS,
  asRecord,
  decodeRecallStatus,
  engineFailure,
  failure,
  invalidInputValue,
  isBuildMode,
  isTransportReply,
  readBuildId,
  readOptionalText,
  readText,
  refused,
  transportFailure,
  unreadable,
} from "./recall.js";
import type {
  RecallBuildMode,
  RecallCommand,
  RecallFailure,
  RecallResult,
  RecallStatus,
  RecallTransport,
} from "./recall.js";
import { gateMessage, recallActionAvailability } from "./recall-state.js";

/* Requests and settlements ------------------------------------------------- */

/** One build request, in product terms. */
export interface RecallBuildRequest {
  /** Omitted means `incremental`, and the body states that explicitly. */
  readonly mode?: RecallBuildMode;
  /**
   * Ask the engine to keep the detached build running after this client exits.
   *
   * The wire behind this capability declares the field; the signed capability
   * input does not, so the body carries it explicitly. Absent keeps the
   * engine's own default, and only an explicit `true` is ever written.
   */
  readonly keepAfterExit?: boolean;
}

/** One cancel request, in product terms. */
export interface RecallCancelRequest {
  /**
   * The build to stop, from a build receipt. Omitted - and a blank value, the
   * engine's "no id assigned" sentinel - means whichever build is live.
   */
  readonly buildId?: string;
}

/** The answer to an enable or a disable; a receipt, not the state. */
export interface RecallSwitchReceipt {
  readonly enabled: boolean;
  /** For an enable: whether it also started the first build. `null` for disable. */
  readonly buildStarted: boolean | null;
  /** For an enable: why the first build did not start, when one was tried. */
  readonly reason: string | null;
  /** Constant: the caller must read the status before trusting the switch. */
  readonly rereadRequired: true;
}

/** The answer to an accepted build request. */
export interface RecallBuildReceipt {
  /** Constant `true`: a `started: false` answer is a refusal, not a receipt. */
  readonly started: true;
  /** The launched build's id, when the engine reported one. */
  readonly buildId: string | null;
}

/** The answer to a cancel request; explicitly not the terminal state. */
export interface RecallCancelReceipt {
  readonly cancelled: boolean;
  /** Constant: the receipt is not the terminal state; the re-read is. */
  readonly rereadRequired: true;
}

/** The status read that follows a write. */
export type RecallReread = RecallResult<RecallStatus>;

/** What the re-read says about a cancel. */
export type RecallCancelOutcome =
  /** The engine matched the live build and the re-read shows no live build. */
  | "stopped"
  /** Nothing was live to stop, and the re-read still shows no build. */
  | "not-running"
  /** The re-read still shows a live build; the cancel is not terminal yet. */
  | "still-running"
  /** The re-read failed, so the terminal phase could not be read. */
  | "unknown";

/** The settlement of an enable or a disable: receipt beside the re-read. */
export interface RecallSwitchSettled {
  readonly receipt: RecallSwitchReceipt;
  /** The status read after the write; the only state a caller may draw. */
  readonly reread: RecallReread;
}

/** The settlement of a cancel: receipt, re-read and the outcome it proves. */
export interface RecallCancelSettled {
  readonly receipt: RecallCancelReceipt;
  readonly reread: RecallReread;
  /** Derived from the re-read only; the receipt is never the outcome. */
  readonly outcome: RecallCancelOutcome;
}

/** The one action surface a recall page mounts. */
export interface RecallActions {
  /** Read the authoritative status for the transport's agent. Never rejects. */
  readonly readStatus: () => Promise<RecallResult<RecallStatus>>;
  /** Ask the engine to switch recall on, then re-read the status. */
  readonly enable: () => Promise<RecallResult<RecallSwitchSettled>>;
  /** Ask the engine to switch recall off, then re-read the status. */
  readonly disable: () => Promise<RecallResult<RecallSwitchSettled>>;
  /** Ask for a build, gated by the last status. Never re-reads. */
  readonly build: (
    current: RecallStatus,
    request?: RecallBuildRequest,
  ) => Promise<RecallResult<RecallBuildReceipt>>;
  /** Ask a live build to stop, gated by the last status, then re-read it. */
  readonly cancel: (
    current: RecallStatus,
    request?: RecallCancelRequest,
  ) => Promise<RecallResult<RecallCancelSettled>>;
}

/* Decoding the write answers ----------------------------------------------- */

/**
 * The envelope every write reply shares: a body, and either success or the
 * engine's refusal sentence.
 *
 * The verdict is a parameter for the same reason it is elsewhere in this
 * directory: the reader settles "a reply answered" into its own verdict and
 * forwards a payload without the `success` member, so a decoder that demanded
 * that member again was unreadable through every live write. A caller that
 * supplies no verdict gets the strict reading, so a hand-built record still
 * cannot pass itself off as an answer.
 *
 * What the supplied verdict may not do: a body whose own `success` is false is a
 * refusal whatever the caller knows. The `typeof` check below covers both a
 * non-boolean flag and a caller and body that are both silent, which is the strict
 * arm - the one that would keep a future caller passing no verdict from accepting
 * a body it never read one for.
 *
 * @param reply the transport response body
 * @param answered the verdict the transport settled, when the caller holds one
 * @returns the body, or the refusal
 */
function writeReply(
  reply: unknown,
  answered?: boolean,
):
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | { readonly ok: false; readonly refusal: RecallResult<never> } {
  const body = asRecord(reply);
  if (body === null) return { ok: false, refusal: unreadable() };

  // A declared verdict wins over the caller's answer, and a non-boolean flag is
  // not a verdict: this is the one ordering that cannot turn the engine's `false`
  // into a receipt.
  const success = body["success"] ?? answered;
  if (typeof success !== "boolean") return { ok: false, refusal: unreadable() };

  const errorText = readOptionalText(body["error"]);
  if (!errorText.ok) return { ok: false, refusal: unreadable() };

  return success
    ? { ok: true, body }
    : { ok: false, refusal: refused(errorText.value, "the engine declined the recall request") };
}

/**
 * Decode the answer to an enable or a disable.
 *
 * @param reply the transport response body
 * @param enable whether this was an enable (`build_started` expected) or not
 * @returns the receipt, or the failure
 */
function decodeSwitchReceipt(reply: unknown, enable: boolean): RecallResult<RecallSwitchReceipt> {
  const header = writeReply(reply, true);
  if (!header.ok) return header.refusal;

  const enabled = header.body["enabled"];
  if (typeof enabled !== "boolean") return unreadable();

  if (!enable) {
    return { ok: true, value: { enabled, buildStarted: null, reason: null, rereadRequired: true } };
  }

  const buildStarted = header.body["build_started"];
  const reasonText = readOptionalText(header.body["reason"]);
  if (typeof buildStarted !== "boolean" || !reasonText.ok) return unreadable();

  return {
    ok: true,
    value: { enabled, buildStarted, reason: reasonText.value, rereadRequired: true },
  };
}

/**
 * Decode the answer to a build request.
 *
 * `started: false` is a successful reply that carries a refusal: the launcher
 * declined (the index is off, another build is live, the space is locked). It
 * is decoded as `refused`, never as a receipt, and the engine's `reason` is the
 * message.
 *
 * @param reply the transport response body
 * @returns the receipt, or the failure
 */
function decodeBuildReceipt(reply: unknown): RecallResult<RecallBuildReceipt> {
  const header = writeReply(reply, true);
  if (!header.ok) return header.refusal;

  const started = header.body["started"];
  if (typeof started !== "boolean") return unreadable();

  const reasonText = readOptionalText(header.body["reason"]);
  if (!reasonText.ok) return unreadable();
  if (!started) return refused(reasonText.value, "the engine declined to start the recall build");

  const buildId = readBuildId(header.body["build_id"]);
  if (!buildId.ok) return unreadable();

  return { ok: true, value: { started: true, buildId: buildId.value } };
}

/**
 * Decode the answer to a cancel request.
 *
 * `cancelled: false` is a valid receipt - no live build matched - and is not an
 * error. The reply is explicitly not the terminal state, so the caller re-reads
 * the status afterwards.
 *
 * @param reply the transport response body
 * @returns the receipt, or the failure
 */
function decodeCancelReceipt(reply: unknown): RecallResult<RecallCancelReceipt> {
  const header = writeReply(reply, true);
  if (!header.ok) return header.refusal;

  const cancelled = header.body["cancelled"];
  if (typeof cancelled !== "boolean") return unreadable();

  return { ok: true, value: { cancelled, rereadRequired: true } };
}

/* Sending ------------------------------------------------------------------ */

/** What one send produced: the answer body, or the failure this module reports. */
type SendOutcome =
  | { readonly ok: true; readonly response: unknown }
  | { readonly ok: false; readonly failure: RecallFailure };

/**
 * Send once, turning a throw or an unshaped answer into a classified failure.
 *
 * A failure the host classified (`TIMEOUT`, `NOT_CONNECTED`, ...) is passed
 * through unchanged. A sender that throws, or answers something that is not a
 * reply at all, is this module's own `transport-failed`.
 *
 * @param transport the host's sender
 * @param command the built command
 * @returns the response body, or the failure
 */
async function sendOnce(transport: RecallTransport, command: RecallCommand): Promise<SendOutcome> {
  try {
    const reply: unknown = await transport.send(command);

    if (isTransportReply(reply)) {
      return reply.ok
        ? { ok: true, response: reply.response }
        : { ok: false, failure: engineFailure(reply.error) };
    }
  } catch {
    // A sender that throws is a transport failure like any other; the caller
    // still gets a value, never an exception.
  }

  return { ok: false, failure: transportFailure() };
}

/* Caller values ------------------------------------------------------------ */

/** A resolved build mode, or the refusal. */
type ResolvedMode =
  | { readonly ok: true; readonly value: RecallBuildMode }
  | { readonly ok: false; readonly failure: RecallFailure };

/**
 * Resolve the caller's build mode.
 *
 * An omitted mode is stated explicitly as `incremental` on the wire, so the
 * sent body never depends on an engine default. A value outside the two-name
 * vocabulary is refused before the send.
 *
 * @param request the caller's request
 * @returns the mode to send, or the refusal
 */
function resolveBuildMode(request: unknown): ResolvedMode {
  if (request === undefined || request === null) return { ok: true, value: "incremental" };

  const record = asRecord(request);
  if (record === null) {
    return { ok: false, failure: invalidInputValue("the recall build request must be an object") };
  }

  const mode = record["mode"];
  if (mode === undefined || mode === null) return { ok: true, value: "incremental" };
  if (isBuildMode(mode)) return { ok: true, value: mode };

  return {
    ok: false,
    failure: invalidInputValue('the recall build mode must be "incremental" or "full"'),
  };
}

/** A resolved cancel target, or the refusal. */
type ResolvedBuildId =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly failure: RecallFailure };

/**
 * Resolve the caller's cancel target.
 *
 * `undefined`, `null`, the empty string and a whitespace-only value all mean
 * "whichever build is live", which the wire expresses by omitting `build_id`.
 * A non-string, an over-long value or one with control characters is refused
 * before the send.
 *
 * @param request the caller's request
 * @returns the id to send (or `null` to omit), or the refusal
 */
function resolveCancelBuildId(request: unknown): ResolvedBuildId {
  if (request === undefined || request === null) return { ok: true, value: null };

  const record = asRecord(request);
  if (record === null) {
    return { ok: false, failure: invalidInputValue("the recall cancel request must be an object") };
  }

  const raw = record["buildId"];
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, failure: invalidInputValue("a recall build id must be a string") };
  }

  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.length > RECALL_MAX_BUILD_ID_CHARS) {
    return {
      ok: false,
      failure: invalidInputValue(
        `a recall build id must be at most ${RECALL_MAX_BUILD_ID_CHARS} characters`,
      ),
    };
  }
  if (readText(trimmed) === null) {
    return {
      ok: false,
      failure: invalidInputValue("a recall build id must not contain control characters"),
    };
  }

  return { ok: true, value: trimmed };
}

/** Whether a value carries the booleans the gate reads. */
function isStatusShaped(value: unknown): value is RecallStatus {
  const record = asRecord(value);
  return (
    record !== null &&
    typeof record["enabled"] === "boolean" &&
    typeof record["building"] === "boolean"
  );
}

/**
 * Enforce one action's gate against the caller's last status.
 *
 * @param action the action being attempted
 * @param current the caller's last decoded status, unvalidated
 * @returns nothing, or the zero-send refusal
 */
function requireGate(
  action: "build" | "cancel",
  current: unknown,
): { readonly ok: true } | { readonly ok: false; readonly failure: RecallFailure } {
  if (!isStatusShaped(current)) {
    return {
      ok: false,
      failure: invalidInputValue("the recall action needs the decoded status it is gated by"),
    };
  }

  const gate = recallActionAvailability(current)[action];
  if (!gate.allowed) {
    return { ok: false, failure: failure("state-not-ready", gateMessage(gate.reason), null) };
  }

  return { ok: true };
}

/* Actions ------------------------------------------------------------------ */

/** Read the status once, without any follow-up. */
async function readStatus(transport: RecallTransport): Promise<RecallResult<RecallStatus>> {
  const reply = await sendOnce(transport, { capability: "settings.getRecallStatus", body: {} });
  if (!reply.ok) return { ok: false, failure: reply.failure };
  // The transport already settled the verdict: this arm is only reached for an
  // answer, so the decoder is told so rather than asked to find a member the
  // transport consumed.
  return decodeRecallStatus(reply.response, true);
}

/** Send one switch write, then read the status the receipt cannot promise. */
async function setSwitch(
  transport: RecallTransport,
  enable: boolean,
): Promise<RecallResult<RecallSwitchSettled>> {
  const reply = await sendOnce(
    transport,
    enable
      ? { capability: "settings.enableRecall", body: {} }
      : { capability: "settings.disableRecall", body: {} },
  );
  if (!reply.ok) return { ok: false, failure: reply.failure };

  const receipt = decodeSwitchReceipt(reply.response, enable);
  if (!receipt.ok) return receipt;

  return { ok: true, value: { receipt: receipt.value, reread: await readStatus(transport) } };
}

/** Gate a build request, send it, and decode the answer. */
async function startBuild(
  transport: RecallTransport,
  current: unknown,
  request: RecallBuildRequest | undefined,
): Promise<RecallResult<RecallBuildReceipt>> {
  const mode = resolveBuildMode(request);
  if (!mode.ok) return mode;

  const gate = requireGate("build", current);
  if (!gate.ok) return { ok: false, failure: gate.failure };

  const body = recallBuildBody(mode.value, request);
  if (!body.ok) return { ok: false, failure: invalidInputValue(body.detail) };

  const reply = await sendOnce(transport, { capability: "settings.buildRecall", body: body.value });
  if (!reply.ok) return { ok: false, failure: reply.failure };

  return decodeBuildReceipt(reply.response);
}

/** Derive the cancel outcome from the re-read, never from the receipt. */
function cancelOutcome(cancelled: boolean, reread: RecallReread): RecallCancelOutcome {
  if (!reread.ok) return "unknown";
  if (reread.value.building) return "still-running";
  return cancelled ? "stopped" : "not-running";
}

/** Gate a cancel request, send it, and re-read the state it is not. */
async function stopBuild(
  transport: RecallTransport,
  current: unknown,
  request: RecallCancelRequest | undefined,
): Promise<RecallResult<RecallCancelSettled>> {
  const buildId = resolveCancelBuildId(request);
  if (!buildId.ok) return buildId;

  const gate = requireGate("cancel", current);
  if (!gate.ok) return { ok: false, failure: gate.failure };

  const body: CapabilityInput<"settings.cancelRecall"> =
    buildId.value === null ? {} : { build_id: buildId.value };
  const reply = await sendOnce(transport, { capability: "settings.cancelRecall", body });
  if (!reply.ok) return { ok: false, failure: reply.failure };

  const receipt = decodeCancelReceipt(reply.response);
  if (!receipt.ok) return receipt;

  const reread = await readStatus(transport);

  return {
    ok: true,
    value: {
      receipt: receipt.value,
      reread,
      outcome: cancelOutcome(receipt.value.cancelled, reread),
    },
  };
}

/**
 * Build the recall actions over one agent-bound transport.
 *
 * The returned object keeps no state: the transport is the only thing it
 * captures, so a second write is a second request. Every method resolves.
 *
 * @param transport the host's sender for one agent
 * @returns the five actions covering the five recall capabilities
 */
export function createRecall(transport: RecallTransport): RecallActions {
  return {
    readStatus: () => readStatus(transport),
    enable: () => setSwitch(transport, true),
    disable: () => setSwitch(transport, false),
    build: (current, request) => startBuild(transport, current, request),
    cancel: (current, request) => stopBuild(transport, current, request),
  };
}
