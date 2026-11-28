/**
 * The one-shot session read: ask a selector once, and take only the answer to
 * the question you asked.
 *
 * Why this exists as its own module
 *   The session wiring answers `session.select` with exactly one `session.result`
 *   frame, carrying the correlation id it was asked with and no instance id. That
 *   makes it the one request in this shell whose answer has to be matched rather
 *   than received: a pushed `session.view` is scoped by the selector and the
 *   store keeps applying whichever arrives last, while a select answer belongs to
 *   one question and is worthless, or worse, once the reader has moved on.
 *
 *   Two readings in this shell need that discipline, so it is written once here
 *   instead of twice beside them.
 *
 * Why correlation is on `reqId` and not on a revision
 *   A revision says "this subscription's value moved forwards", which is a
 *   question a push answers. A select answer carries no watcher and no instance,
 *   so nothing will ever correct it: applying an answer to an older question
 *   would put one conversation's reading on another's page and leave it there.
 *   The id is minted here, so an answer whose id this reader did not mint is an
 *   answer to somebody else's question -- including a reply that arrives after a
 *   conversation switch -- and it is dropped.
 *
 * Why refusals are values
 *   The wiring never throws across the channel: an unknown selector, bad params
 *   or an unavailable store all come back as `{ ok: false, code }`. A caller that
 *   had to catch would be treating an ordinary answer as a failure, and "the
 *   selector was refused" and "the selector answered nothing" would then look the
 *   same -- which is exactly the distinction the page's absent-key rule rests on.
 */

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The frame type one select answer travels on. */
const RESULT_TYPE = "session.result";

/** One member of the preload surface; structural so a test can pass a fake. */
export interface SelectBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** A selector's answer, with the refusal arm kept as a value. */
export type SelectAnswer =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: string | null };

/** What a caller does with the answer to its own question. */
export type SelectHandler = (answer: SelectAnswer) => void;

/** Build one reader over a bridge. */
export interface SelectReaderOptions {
  readonly bridge: SelectBridgeSurface | null;
  /**
   * The window's instance name.
   *
   * A select states no instance the wiring uses, but the frame vocabulary this
   * shell sends keeps one so every request it posts reads alike.
   */
  readonly instanceId: string;
  /** Prefix for the correlation ids, so a support log names the caller. */
  readonly tag: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The reader one store holds for its lifetime. */
export interface SelectReader {
  /** Ask once; the handler runs for the answer to this question and no other. */
  ask(selector: string, params: Readonly<Record<string, unknown>>, handler: SelectHandler): void;
  /** Apply one control-channel payload; anything that is not an answer is ignored. */
  receive(payload: string): void;
  /** Forget every outstanding question: their answers will be dropped. */
  cancel(): void;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A correlation id; the wiring echoes it and nothing else matches on it. */
let nextRequest = 0;

/**
 * Build the frame text for one `session.select`.
 *
 * `seq` is zero, as it is for every renderer-originated control frame: numbering
 * what a renderer sends would collide with the numbers the core issues on the
 * same channel.
 *
 * @param instanceId the window's instance name
 * @param selector the selector to run
 * @param params its params
 * @param reqId the correlation id the answer must carry
 * @returns the JSON text the main process hands to the wiring
 */
export function selectFrame(
  instanceId: string,
  selector: string,
  params: Readonly<Record<string, unknown>>,
  reqId: string,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.select",
    body: { instanceId, selector, params },
    reqId,
  });
}

/**
 * Read one answer off a payload, or `null` when the payload is not one.
 *
 * Narrowed here rather than trusted because the value crossed a process boundary
 * as JSON, and a reply whose body is not a record is a version skew worth
 * reporting as "no answer" instead of as an empty reading.
 *
 * @param parsed the already-parsed frame
 * @returns the answer, or `null` when the body cannot be read
 */
function answerOf(parsed: Readonly<Record<string, unknown>>): SelectAnswer | null {
  const body = parsed["body"];

  if (!isRecord(body)) return null;

  if (body["ok"] === true) return { ok: true, value: body["value"] };

  const code = body["code"];

  return { ok: false, code: typeof code === "string" ? code : null };
}

/**
 * Build a select reader.
 *
 * @param options the bridge, the instance name, the tag and the log sink
 * @returns the reader, ready for one store to hold
 */
export function createSelectReader(options: SelectReaderOptions): SelectReader {
  const log = options.log ?? ((): void => undefined);
  const pending = new Map<string, SelectHandler>();

  return {
    ask(selector, params, handler): void {
      nextRequest += 1;

      const reqId = `${options.tag}-${String(nextRequest)}`;

      pending.set(reqId, handler);
      log("SESSION_SELECT_REQUEST", { reqId, selector });

      if (options.bridge === null) {
        pending.delete(reqId);
        log("SELECT_NO_BRIDGE", { selector });

        return;
      }

      void options.bridge
        .invoke(
          BRIDGE_CHANNEL_NAMES.frameSubmit,
          selectFrame(options.instanceId, selector, params, reqId),
        )
        .catch(() => {
          // A question that could not be submitted has no answer coming, so it is
          // dropped rather than left pending; the next read asks again.
          pending.delete(reqId);
          log("SELECT_SUBMIT_FAILED", { selector });
        });
    },

    receive(payload): void {
      if (pending.size === 0) return;

      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      if (!isRecord(parsed)) return;
      if (parsed["t"] !== RESULT_TYPE) return;

      const reqId = parsed["reqId"];

      if (typeof reqId !== "string") return;

      const handler = pending.get(reqId);

      // Not a question this reader asked: a `session.view` is a different type and
      // was already skipped above, so this is either another reader's answer or a
      // reply to a question this one cancelled.
      if (handler === undefined) return;

      const answer = answerOf(parsed);

      if (answer === null) {
        log("SELECT_BAD_ANSWER", { reqId });
        return;
      }

      pending.delete(reqId);
      log("SESSION_SELECT_RESULT", { reqId, ok: answer.ok });
      handler(answer);
    },

    cancel(): void {
      pending.clear();
    },
  };
}
