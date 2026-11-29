/**
 * A scoped readback for a just-bound created agent.
 *
 * Why this exists
 *   A `runtime_start` answer can be a positive envelope while its permission
 *   write did not land (a scheduled lock). The engine's explicit
 *   `mode_applied:false` is a refusal we can act on; an answer that omits the
 *   flag is not proof either. Before the host removes a first-tier marker it
 *   asks the same settings reader the settings page uses, for this exact agent
 *   and conversation, what tier the engine now holds.
 *
 * Why it is host-side and not a new wire capability
 *   The core already exposes `readSession` over the settings action family and
 *   already confirms the same scope. This is a second caller of that reader,
 *   not a second definition of "what tier is stored".
 */

import type { PermissionMode } from "@haruyuki/core";

/** The pair shape this verifier reads; structural, like the sender's. */
interface Pair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The narrow child surface a readback needs. */
export interface TierVerifyCore {
  readonly sessionRequest: (payload: string) => boolean;
  readonly onFrame: (listener: (frame: { readonly payload: string }) => void) => () => void;
  bindScope?(agentId: string | null, conversationId: string | null): boolean;
}

/** One readback answer: a positive standard, another tier, or no proof. */
export type VerifiedMode = "standard" | "not-standard" | "unknown";

/** How long one readback may wait for its settings answer. */
const VERIFY_TIMEOUT_MS = 5_000;

/** Request ids are host-unique; a page action must not match one by accident. */
let sequence = 0;

/** @param value any value @returns whether it is a plain object */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Build the readback for one child.
 *
 * @param core the child pipe and the scope confirmation it already owns
 * @param generation the host's current settings generation
 * @returns a function that reads one pair's stored tier
 */
export function createTierVerifier(
  core: TierVerifyCore,
  generation: () => number,
): (pair: Pair) => Promise<VerifiedMode> {
  return (pair) =>
    new Promise<VerifiedMode>((resolve) => {
      const requestId = `tier-verify-${++sequence}`;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let stop: () => void = () => undefined;

      const finish = (result: VerifiedMode): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        stop();
        resolve(result);
      };

      stop = core.onFrame((frame) => {
        let parsed: unknown;

        try {
          parsed = JSON.parse(frame.payload);
        } catch {
          return;
        }

        const message = recordOf(parsed);
        const body = recordOf(message?.["body"]);

        if (body?.["requestId"] !== requestId) return;

        if (body?.["kind"] === "settings.action.failed") {
          finish("unknown");
          return;
        }

        if (body?.["kind"] !== "settings.action.result") return;

        const value = recordOf(body["value"]);
        const reading = value?.["ok"] === true ? recordOf(value["value"]) : null;
        const mode = reading?.["permissionMode"] as PermissionMode | null | undefined;

        finish(
          mode === "standard"
            ? "standard"
            : mode === null || mode === undefined
              ? "unknown"
              : "not-standard",
        );
      });

      timer = setTimeout(() => finish("unknown"), VERIFY_TIMEOUT_MS);

      // The core's settings reader checks this exact pair. Confirming it here is
      // what makes the answer scoped rather than "some runtime's tier".
      core.bindScope?.(pair.agentId, pair.conversationId);

      const sent = core.sessionRequest(
        JSON.stringify({
          kind: "settings.action",
          requestId,
          action: "readSession",
          params: { scope: pair, generation: generation() },
        }),
      );

      if (!sent) finish("unknown");
    });
}
