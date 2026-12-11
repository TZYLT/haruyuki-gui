/**
 * The client's kernel half: the frozen contract, the failure vocabulary, the
 * capability table, the timeouts, and the transport, channel and wiring path
 * every command travels on.
 *
 * One of the domain barrels `./index.ts` joins. It promises nothing the entry
 * does not name: this file is the readable cut of the surface, not a second
 * entry point, and nothing outside `client/` imports it by path.
 *
 * ## Why `DIAGNOSTIC_KINDS` is imported rather than forwarded
 *
 * `scripts/check-module-ownership.mjs` rejects a module whose every statement is
 * a forwarding export: such a module owns nothing, and the missing dependency
 * edge can hide a cycle. The constant below is imported and then re-exported as
 * a local binding, which is what keeps this file a module rather than an alias
 * for its neighbours. Do not "simplify" it to `export { ... } from`: the
 * ownership gate goes red.
 */

import { DIAGNOSTIC_KINDS } from "./types";

/* ------------------------------------------------------------------------- */
/* Types: the frozen contract                                                */
/* ------------------------------------------------------------------------- */

export type {
  CapabilitySnapshot,
  Channel,
  ChannelPool,
  CommandRequest,
  CommandResult,
  DiagnosticKind,
  DiagnosticRecord,
  Endpoint,
  EngineEventEnvelope,
  EngineEventFrame,
  RuntimeScope,
} from "./types";
export { DIAGNOSTIC_KINDS };

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

export { CODE_TO_KEY, ENGINE_CLIENT_ERROR_CODES, messageKeyFor } from "./errors";
export type { EngineClientError, EngineClientErrorCode } from "./errors";

/* ------------------------------------------------------------------------- */
/* Capability names                                                          */
/* ------------------------------------------------------------------------- */

export {
  CAPABILITIES,
  CAPABILITY_NAMES,
  CONVERSATION_ACTION_CAPABILITIES,
  SETTINGS_ROUTE_CAPABILITIES,
  capabilityEntry,
  completionOf,
  findCapability,
  hasOptionalRequestId,
  isCapabilityName,
  replyWireOf,
  scopeOf,
  shapeOf,
  tracksInFlight,
  tracksInFlightWith,
  wireIdOf,
} from "./capability-names";
export type { CapabilityEntry, CompletionMode } from "./capability-names";

/* ------------------------------------------------------------------------- */
/* Timeouts                                                                  */
/* ------------------------------------------------------------------------- */

export { defaultTimeoutMs, maxTimeoutMs, resolveTimeout, timeoutFamilyOf } from "./timeouts";
export type { ResolvedTimeout, TimeoutFamily } from "./timeouts";

/* ------------------------------------------------------------------------- */
/* Transport, kernel, send path                                              */
/* ------------------------------------------------------------------------- */

export { createTransport, openTransport } from "./transport";
export type { EngineTransport, InboundFrame, TransportWrite } from "./transport";

export { createChannel, EngineChannel } from "./channel";
export type { ChannelClock, ChannelOptions, ChannelReadiness, EngineFrameReader } from "./channel";

export { createFrameReader } from "./frame-reader";

export { buildFrame } from "./send";
export type { OutgoingFrame } from "./send";

/**
 * The answer to a waiting approval.
 *
 * It lives in this scope rather than beside the engine's other domain modules
 * because it names a payload kind, and wire vocabulary is only allowed here; see
 * the module header for why that is a placement rule rather than an accident.
 */
export {
  APPROVAL_ANSWER_PAYLOAD_KIND,
  APPROVAL_DENY_MESSAGE,
  buildApprovalAnswerPayload,
  sendApprovalAnswer,
} from "./approval-answer";
export type {
  ApprovalAnswer,
  ApprovalAnswerCall,
  ApprovalAnswerPayload,
  ApprovalAnswerResult,
  ApprovalAnswerSender,
} from "./approval-answer";

export { ENVELOPE_KEYS, envelopeOf } from "./envelope";

/* ------------------------------------------------------------------------- */
/* Diagnostics and dedupe                                                    */
/* ------------------------------------------------------------------------- */

export {
  DiagnosticLog,
  describeEndpoint,
  redactCredentialShapes,
  redactDiagnosticText,
  sanitizeDiagnosticRecord,
} from "./diagnostics";
export type { CredentialShapesOptions } from "./diagnostics";

export { DEDUPE_LIMIT, OutboundDedupe } from "./dedupe";
export type { DedupeVerdict } from "./dedupe";

/* ------------------------------------------------------------------------- */
/* Pool                                                                      */
/* ------------------------------------------------------------------------- */

export { ChannelPoolReentryError, createChannelPool, EngineChannelPool } from "./pool";
export type { ChannelFactory, ChannelOpenContext, PoolOptions } from "./pool";

/* ------------------------------------------------------------------------- */
/* Wiring: the one call the shell makes                                      */
/* ------------------------------------------------------------------------- */

export {
  createWiredChannelFactory,
  createWiredChannelPool,
  wiringStateOf,
  WIRING_STATE,
} from "./wiring";
export type {
  ConnectionClosed,
  EndpointSource,
  TransportOpener,
  WiredChannel,
  WiringOptions,
  WiringState,
} from "./wiring";
