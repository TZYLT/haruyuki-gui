/**
 * What the explicit bind establishes about a session before the hand-off.
 *
 * ## The one mutation, retried only when it provably sent nothing
 *
 * The switch that binds an agent is the request that opens the agent's channel on
 * a fresh profile: the channel is published before its socket finishes dialling,
 * so the first frame of the hand-off can overtake the dial and be refused before
 * anything is written. That refusal is the bare pre-send detail (a channel that
 * never became ready), and it is the only `NOT_CONNECTED` that proves the engine
 * never saw the request.
 *
 * Every other `NOT_CONNECTED` is returned on the first answer without a retry.
 * The channel appends a clause for a channel that was ready and dropped and for
 * one that closed while the request was in flight, and that second case may
 * already have been applied: replaying it would duplicate a bind, not repeat a
 * question. So the retry is keyed on the exact sentence, never on the code.
 *
 * The wait is short on purpose. This path runs after the settings surface has
 * rendered, so the only thing it waits for is a socket dial - not the engine
 * spawn the composer's first send covers with its longer budget. A channel that
 * is not up inside this window is reported as unreachable, and because nothing
 * was sent the reader can ask again without a duplicate.
 *
 * The settings surface's first device-wide reads reuse this loop unchanged
 * (`settings-reads.ts`): they are refused by the same publication-before-dial
 * ordering, and a read carries no effect to duplicate. Only reads are wrapped;
 * a write keeps the bind's rule.
 *
 * Every attempt is fenced to the generation captured when the bind began: a
 * rebind during the pause means the pair now belongs to another connection, and
 * the refusal is returned rather than retried against the new one.
 *
 * ## The tier is concrete, once the session is bound
 *
 * A bind that omits `mode` preserves whatever the engine stored. For an agent
 * this shell just created, an omitted field is not "keep the choice": it can
 * leave an empty preference that the engine reads as its own default. So the
 * tier is read back, and an empty or unrecognised one is written to `standard`
 * and confirmed. No success is reported until a reading names a tier.
 */

import type { SessionSettingsActions } from "@haruyuki/core";

/**
 * The exact detail the channel writes when the request was refused before a frame
 * was written.
 *
 * Mirrored from the shared client, which owns the wording and uses it to decide
 * its own read retry; the sentence is the only carrier that separates a pre-send
 * refusal from an in-flight close, whose code is the same. Exposing it from the
 * client package would let this mirror go away.
 */
const PRE_READY_DETAIL = "engine has not become ready";

/** The failure code the channel answers with when nothing was written. */
const NOT_CONNECTED = "NOT_CONNECTED";

/** How many times the switch may be sent. The first attempt is included. */
export const UNSENT_BIND_ATTEMPTS = 6;

/** Pause between two attempts, in milliseconds. The total wait is 1.25 s. */
export const UNSENT_BIND_INTERVAL_MS = 250;

/** One refusal, as far as the retry needs to see it. */
export interface BindRefusal {
  /** The engine client's own code, when the attempt met the connection. */
  readonly clientCode: string | null;
  /** The sentence the attempt was refused with. */
  readonly message: string;
}

/** One attempt's answer, with its own failure type kept intact. */
export type BindAttempt<T, E extends BindRefusal = BindRefusal> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/** What the retry needs from the process that owns the connection. */
export interface UnsentRetryDeps {
  /** The generation captured when the hand-off began; every attempt belongs to it. */
  readonly generation: number;
  /** The generation this process is serving now, asked before each retry. */
  readonly current: () => number;
  /** Pause between attempts; the process timers apply when omitted. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Whether a refusal proves the engine never saw the request. */
function nothingWasSent(refusal: BindRefusal): boolean {
  return refusal.clientCode === NOT_CONNECTED && refusal.message === PRE_READY_DETAIL;
}

/**
 * Send one request, retrying only a refusal that proves nothing was sent.
 *
 * The bind's switch is the caller this rule was written for. Any reader whose
 * request cannot duplicate an effect may use it too, and the settings surface's
 * first device-wide reads do (`settings-reads.ts`); the failure type is kept
 * generic so a caller that carries more than the two fields this rule reads gets
 * its own answer back unchanged.
 *
 * The same request is sent again, not a new one: an attempt made after a pre-send
 * refusal cannot duplicate an effect, because the first never reached the engine.
 *
 * @param attempt one attempt at the request
 * @param deps the generation fence and an optional pause
 * @returns the last answer, which is the one the caller reports
 */
export async function retryUnsentBind<T, E extends BindRefusal = BindRefusal>(
  attempt: () => Promise<BindAttempt<T, E>>,
  deps: UnsentRetryDeps,
): Promise<BindAttempt<T, E>> {
  const { generation } = deps;
  const sleep =
    deps.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        globalThis.setTimeout(resolve, ms);
      }));

  let result = await attempt();
  let sent = 1;

  while (!result.ok && nothingWasSent(result.error) && sent < UNSENT_BIND_ATTEMPTS) {
    // After the pause, because the connection is what may have moved while this
    // bind waited; a moved one is reported, not retried.
    await sleep(UNSENT_BIND_INTERVAL_MS);

    if (deps.current() !== generation) break;

    sent += 1;
    result = await attempt();
  }

  return result;
}

/**
 * The refusal a hand-off gets when the connection it began on was replaced.
 *
 * The hand-off awaits between its steps - the marker read, the switch, the tier
 * check, the marker clear - so the generation is asked again at each boundary
 * rather than trusted from the start. A pair verified against a replaced
 * connection belongs to a host the caller never asked about.
 *
 * @param generation the generation captured when the hand-off began
 * @param current the generation this process is serving now
 * @returns the refusal, or `null` while the hand-off is still current
 */
export function handOffIfMoved(
  generation: number,
  current: () => number,
): { readonly ok: false; readonly detail: string } | null {
  return current() === generation
    ? null
    : { ok: false, detail: "the connection changed before the session could be bound" };
}

/** One scoped pair, as the hand-off names it. */
export interface BindScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The shared session verbs the tier check needs, and the generation it is fenced to. */
export interface BindSessionDeps {
  /** The shared scoped read: bounded, generation-fenced and free of side effects. */
  readonly read: SessionSettingsActions["readSession"];
  /** The shared tier write, used only to repair an absent or unrecognised tier. */
  readonly writeMode: SessionSettingsActions["writePermissionMode"];
  /** The connection generation this process is serving right now. */
  readonly generation: () => number;
}

/**
 * Make a freshly created agent's tier concrete before the Composer opens.
 *
 * @param pair the runtime the bind produced
 * @param strict whether a missing reading is itself a failure
 * @param requireStandard whether the reading must name `standard`, not just any tier
 * @param deps the shared read and tier write
 * @returns whether a concrete tier is now observable
 */
export async function ensureTier(
  pair: BindScope,
  strict: boolean,
  requireStandard: boolean,
  deps: BindSessionDeps,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly detail: string }> {
  const generation = deps.generation();
  const scope = { agentId: pair.agentId, conversationId: pair.conversationId };
  const read = await deps.read({ scope, generation });

  if (!read.ok) {
    return strict
      ? { ok: false, detail: "the new agent's permission tier could not be verified" }
      : { ok: true };
  }

  const mode = read.value.permissionMode;
  const acceptable = mode !== null && mode !== "" && (requireStandard ? mode === "standard" : true);

  if (acceptable) return { ok: true };

  const write = await deps.writeMode({ scope, generation, mode: "standard" });

  return write.ok && write.value.permissionMode === "standard"
    ? { ok: true }
    : { ok: false, detail: "the new agent could not be started at the standard tier" };
}
