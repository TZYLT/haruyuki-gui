/**
 * The pane-bound reload: claiming a conversation, and running the command on it.
 *
 * Why this module exists
 *   Two things have to be true for a reload to act on what a pane shows. The pane
 *   has to be able to *say* which conversation that is, because every pane of a
 *   window arrives over the same sender; and the request has to carry that saying
 *   in a form the main process can attribute. Both halves live here so the
 *   vocabulary -- a claim, a token, one command id -- is written once.
 *
 * Why the capability name is here and nowhere else
 *   A capability name is a wire fact, and the shell keeps one place per wire fact
 *   so a rename cannot leave two answers behind. The command call is built in this
 *   module and travels inside the desktop-private envelope; nothing above the
 *   bridge sees either.
 *
 * Why the token is not the pair
 *   A pair in a request is an assertion this process cannot attribute to a pane. A
 *   token names one claim the main process wrote and verified, so presenting it is
 *   a different act from stating a pair, and the main process can tell a stale
 *   claim from a forged one.
 */

import { BRIDGE_CHANNEL_NAMES, RELOAD_ENVELOPE_FIELD } from "../shared/bridge.js";

/** The bridge surface these three calls need. */
export interface ReloadBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * What a claim attempt answered.
 *
 * `not-ready` is its own arm because a pane that mounts before the engine has
 * answered is an ordinary moment rather than a fault: the caller keeps its draft
 * and shows that the command is not available yet, instead of falling back to the
 * window's conversation.
 */
export type PaneClaimOutcome =
  | { readonly kind: "claimed"; readonly token: string }
  | { readonly kind: "not-ready" }
  | { readonly kind: "refused"; readonly reason: string | null };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Claim one pane's conversation.
 *
 * The pair travels *to* the main process, which verifies it against what the
 * engine reports before recording anything. Nothing here decides whether the pair
 * is real: that is the point of the channel.
 *
 * @param bridge the preload bridge
 * @param target the tab, and the pair it says it shows
 * @returns the token to present later, or why there is none
 */
export async function claimPane(
  bridge: ReloadBridgeSurface,
  target: {
    readonly tabId: string;
    readonly agentId: string;
    readonly conversationId: string;
  },
): Promise<PaneClaimOutcome> {
  try {
    const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationBind, {
      kind: "claim",
      tabId: target.tabId,
      agentId: target.agentId,
      conversationId: target.conversationId,
    });

    if (!isRecord(reply)) return { kind: "refused", reason: null };

    if (reply["ok"] === true) {
      const token = reply["token"];

      return typeof token === "string" && token !== ""
        ? { kind: "claimed", token }
        : { kind: "refused", reason: null };
    }

    const reason = reply["reason"];

    // "The engine has not answered yet" is a state the reader can wait out; the
    // other refusals are verdicts about the pair itself.
    if (reason === "not-ready") return { kind: "not-ready" };

    return { kind: "refused", reason: typeof reason === "string" ? reason : null };
  } catch {
    // A bridge that could not be reached leaves the pane unclaimed, which is the
    // same state as not having asked yet.
    return { kind: "refused", reason: null };
  }
}

/**
 * Release one claim.
 *
 * Fire and forget: a pane that is unmounting has nothing left to do with the
 * answer, and a release that fails only costs a record the next claim replaces.
 *
 * @param bridge the preload bridge
 * @param token the claim to drop
 */
export function releasePane(bridge: ReloadBridgeSurface, token: string): void {
  void bridge
    .invoke(BRIDGE_CHANNEL_NAMES.conversationBind, { kind: "release", token })
    .catch(() => undefined);
}

/** What one reload attempt produced, in the shape the composer already reads. */
export type ReloadRunResult =
  | { readonly kind: "completed"; readonly output: string | null }
  | { readonly kind: "refused"; readonly reason: string | null }
  | { readonly kind: "unknown" };

/** @param value an untrusted reply body @returns the output it carries, if any */
function outputOf(value: unknown): string | null {
  if (!isRecord(value)) return null;

  const output = value["output"];

  return typeof output === "string" ? output : null;
}

/**
 * Run the reload command on the conversation one claim names.
 *
 * The call is posted inside the desktop-private envelope and the dispatcher
 * receives only `call`: the binding is this desktop's fact, and the command layer
 * has no vocabulary for a pane. An ordinary caller that posts a bare call keeps
 * exactly the path it always had -- the envelope is opt-in, and its absence is
 * what a plain call looks like.
 *
 * The scope in the call is captured here, when the action is made. It is the pair
 * the claim verified, so a focus change after the press cannot retarget the
 * command: the request carries the binding it was made under.
 *
 * @param bridge the preload bridge
 * @param target the claimed pair and its token
 * @returns the outcome, in the three arms the composer branches on
 */
export async function runReload(
  bridge: ReloadBridgeSurface,
  target: {
    readonly token: string;
    readonly agentId: string;
    readonly conversationId: string;
  },
): Promise<ReloadRunResult> {
  try {
    const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.commandInvoke, {
      // The intent, not the call. The command call is built by the command layer's
      // own factory in the main process, because the renderer may value-import
      // nothing from that package: the call's wire name and command id are written
      // once, where they can be written, and this side states only which claim the
      // command is for.
      [RELOAD_ENVELOPE_FIELD]: {
        token: target.token,
        agentId: target.agentId,
        conversationId: target.conversationId,
      },
    });

    if (!isRecord(reply)) return { kind: "unknown" };

    if (reply["ok"] === true) {
      // `accepted` says only that the command was written to the channel. The
      // reload's own output is the only proof it ran, so a missing one is reported
      // as such rather than as a finished command.
      if (reply["completion"] === "answered") {
        return { kind: "completed", output: outputOf(reply["data"]) };
      }

      return { kind: "unknown" };
    }

    const detail = reply["detail"];
    const engineText = reply["engineText"];

    // The engine's own words first: they are written for the reader. The detail
    // is this side's diagnostic sentence and is only a fallback.
    if (typeof engineText === "string" && engineText !== "") {
      return { kind: "refused", reason: engineText };
    }

    return { kind: "refused", reason: typeof detail === "string" ? detail : null };
  } catch (thrown: unknown) {
    // A command that could not be posted is not a refusal by the shell: nothing
    // decided anything, so it is reported as unknown rather than as a verdict.
    void thrown;

    return { kind: "unknown" };
  }
}
