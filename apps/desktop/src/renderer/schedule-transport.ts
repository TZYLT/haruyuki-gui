/**
 * The renderer's calls into the scheduled-task route: one channel, an operation
 * discriminator, and the pane claim that decides whose tasks they touch.
 *
 * Why this is a module rather than a call site
 *   The page draws a list, a read, a run history, a create line, four writes and
 *   a run trigger; the main process owns attribution. What sits between them is
 *   one bridge call whose channel name, payload spelling and reply classification
 *   must not be re-derived per page: a second `invoke` with a slightly different
 *   payload is the silent route failure the channel allowlist exists to prevent.
 *   This module is that one call, and it is the only place in the renderer that
 *   names the channel.
 *
 * Why the claim is read through the host's thunk
 *   A claim is issued by one pane's bind and means nothing for another pane.
 *   The host that owns the pane hands over a thunk that answers the claim the
 *   pane currently holds, so an operation sent after a re-bind travels under the
 *   new claim and an operation sent while the pane is unbound is refused here
 *   instead of being attributed to whatever the pane resolves to at that moment.
 *   The transport never builds a claim of its own and never re-reads one behind
 *   the host's back.
 *
 * Why the payload is spelled exactly as the route decodes it
 *   `operation`, `taskId`, `conversationId`, `body` and `claim` are the members
 *   the main-process route reads. Restating them in another spelling here would
 *   be a second contract; this module sends the payload the decoder accepts, so
 *   a drift is a compile error at the call site instead of a refused request
 *   from the page. The read scope is not re-stated: the claim carries it, and a
 *   `conversationId` filter is forwarded only when the caller asked for one.
 *
 * Why every failure is a value
 *   A rejected bridge promise is a wiring fault (the channel is not allowed, or
 *   the preload did not load), and an unreadable answer is a contract violation.
 *   Neither is something a page can act on as an exception, so both are turned
 *   into the route's own classified failures. A failure the route classified is
 *   returned untouched, including the engine's own sentence.
 */

import {
  SCHEDULE_RUN_CHANNEL,
  SCHEDULE_RUN_FAILURE_CODES,
  type ScheduleRunFailureCode,
} from "../shared/channels/schedule.js";
import type { SchedulePageReadInput, SchedulePageRunQuery } from "@haruyuki/ui";

import {
  SCHEDULE_CLAIM_UNAVAILABLE,
  type SchedulePageTransport,
  type ScheduleTransportBody,
  type ScheduleTransportFailure,
  type ScheduleTransportOperation,
  type ScheduleTransportReply,
} from "./schedule-page-state.js";

/** The one member of the preload surface this module uses. */
export interface ScheduleBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The claim one pane's bind issued: the token and the pair it was issued for. */
export interface SchedulePaneClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  /** The agent whose tasks the operation may touch. */
  readonly agentId: string;
  /** The conversation the pane was bound to; the route re-checks it. */
  readonly conversationId: string;
}

/** What the transport needs; the bridge is `null` when the preload did not load. */
export interface ScheduleTransportOptions {
  readonly bridge: ScheduleBridgeSurface | null;
  /** The claim the pane holds now, or `null` when it holds none. */
  readonly claimOf: () => SchedulePaneClaim | null;
  /** Diagnostic sink; codes only, never a task id, a body or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a failure code the route answers */
function isFailureCode(value: unknown): value is ScheduleRunFailureCode {
  return (
    typeof value === "string" && (SCHEDULE_RUN_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** @param code a failure code @param detail its English sentence @returns the reply */
function failure(code: ScheduleRunFailureCode, detail: string): ScheduleTransportFailure {
  return { ok: false, code, detail, engineText: null };
}

/**
 * Read one classified refusal out of an answer.
 *
 * The members are read strictly: a code this route does not answer, a non-string
 * detail or an `engineText` that is neither text nor `null` is not a refusal
 * this surface can show, so the caller turns it into `unreadable-answer`
 * instead.
 *
 * @param value the answer's record
 * @returns the failure, or `null` when the shape is not one
 */
function readFailure(value: Record<string, unknown>): ScheduleTransportFailure | null {
  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (!isFailureCode(code) || typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { ok: false, code, detail, engineText: engineText === null ? null : engineText };
}

/**
 * Read one answer and prove it belongs to the operation that was asked.
 *
 * The reading is forwarded untouched: its shape belongs to the route and the
 * data plane, both of which the renderer only type-imports. The one fact checked
 * here is the discriminator, because a page that asked for a listing must not be
 * handed a receipt.
 *
 * @param value what `invoke` returned
 * @param operation the operation the caller asked for
 * @returns the reply, or `null` when unreadable
 */
function readReply<Operation extends ScheduleTransportOperation>(
  value: unknown,
  operation: Operation,
): ScheduleTransportReply<Operation> | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const reading = value["reading"];

    if (value["operation"] !== operation || !isRecord(reading)) return null;

    return { ok: true, operation, reading };
  }

  return readFailure(value);
}

/** The sentence for a bridge that could not carry the call at all. */
const UNREACHABLE_TEXT = "the schedule channel is not reachable from this window";

/** The sentence for an answer this surface could not read. */
const UNREADABLE_TEXT = "the schedule answer could not be read";

/** What the bridge carried: the raw answer, or the failure that stopped it. */
type Carried =
  | { readonly kind: "raw"; readonly value: unknown }
  | { readonly kind: "failed"; readonly reply: ScheduleTransportFailure };

/**
 * Build the renderer transport over the preload bridge.
 *
 * @param options the bridge, the claim thunk and an optional diagnostic sink
 * @returns the handle a host calls for one pane
 */
export function createScheduleTransport(options: ScheduleTransportOptions): SchedulePageTransport {
  const log = options.log ?? ((): void => undefined);

  /**
   * Carry one payload over the bridge, or say why it could not be carried.
   *
   * The claim is read at the moment of the send, never kept: a pane that
   * re-bound since the transport was built must not act under the old pair, and
   * that is exactly what reading the thunk here prevents.
   *
   * @param operation the operation the payload asks for
   * @param payload the request without its claim
   * @returns the raw answer, or the classified failure
   */
  async function carry(
    operation: ScheduleTransportOperation,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Carried> {
    const claim = options.claimOf();

    if (claim === null) {
      log("schedule.claim-missing");

      return { kind: "failed", reply: failure("not-claimed", SCHEDULE_CLAIM_UNAVAILABLE) };
    }

    const bridge = options.bridge;

    if (bridge === null) {
      log("schedule.bridge-missing");

      return { kind: "failed", reply: failure("transport-failed", UNREACHABLE_TEXT) };
    }

    try {
      return {
        kind: "raw",
        value: await bridge.invoke(SCHEDULE_RUN_CHANNEL, { operation, ...payload, claim }),
      };
    } catch {
      // The bridge guard rejects a channel it does not allow, and a rejected
      // invoke is the only way that refusal reaches the page. It is a wiring
      // fact, not an engine answer.
      log("schedule.invoke-rejected");

      return { kind: "failed", reply: failure("transport-failed", UNREACHABLE_TEXT) };
    }
  }

  /**
   * Send one operation and classify what came back.
   *
   * @param operation the operation the caller asked for
   * @param payload the request without its claim
   * @param logCode the code to log when the answer is unreadable
   * @returns the reply, never a rejection
   */
  async function send<Operation extends ScheduleTransportOperation>(
    operation: Operation,
    payload: Readonly<Record<string, unknown>>,
    logCode: string,
  ): Promise<ScheduleTransportReply<Operation>> {
    const carried = await carry(operation, payload);

    if (carried.kind === "failed") return carried.reply;

    const reply = readReply(carried.value, operation);

    if (reply === null) {
      log(logCode);

      return failure("unreadable-answer", UNREADABLE_TEXT);
    }

    return reply;
  }

  return {
    async list(input?: SchedulePageReadInput): Promise<ScheduleTransportReply<"list">> {
      const conversationId = input?.conversationId;

      return send(
        "list",
        conversationId === undefined ? {} : { conversationId },
        "schedule.list.unreadable-answer",
      );
    },

    async get(taskId: string): Promise<ScheduleTransportReply<"get">> {
      return send("get", { taskId }, "schedule.get.unreadable-answer");
    },

    async runs(
      taskId: string,
      query?: SchedulePageRunQuery,
    ): Promise<ScheduleTransportReply<"runs">> {
      return send(
        "runs",
        {
          taskId,
          ...(query?.limit === undefined ? {} : { limit: query.limit }),
          ...(query?.offset === undefined ? {} : { offset: query.offset }),
        },
        "schedule.runs.unreadable-answer",
      );
    },

    async create(line: string): Promise<ScheduleTransportReply<"create">> {
      return send("create", { line }, "schedule.create.unreadable-answer");
    },

    async add(input: ScheduleTransportBody): Promise<ScheduleTransportReply<"add">> {
      return send("add", { body: input }, "schedule.add.unreadable-answer");
    },

    async update(input: ScheduleTransportBody): Promise<ScheduleTransportReply<"update">> {
      return send("update", { body: input }, "schedule.update.unreadable-answer");
    },

    async trigger(taskId: string): Promise<ScheduleTransportReply<"trigger">> {
      return send("trigger", { taskId }, "schedule.trigger.unreadable-answer");
    },

    async pause(taskId: string): Promise<ScheduleTransportReply<"pause">> {
      return send("pause", { taskId }, "schedule.pause.unreadable-answer");
    },

    async resume(taskId: string): Promise<ScheduleTransportReply<"resume">> {
      return send("resume", { taskId }, "schedule.resume.unreadable-answer");
    },

    async delete(taskId: string): Promise<ScheduleTransportReply<"delete">> {
      return send("delete", { taskId }, "schedule.delete.unreadable-answer");
    },
  };
}
