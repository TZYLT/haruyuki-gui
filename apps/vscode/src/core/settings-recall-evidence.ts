/**
 * The recall page's view projection for this shell.
 *
 * The shared recall action already decoded the engine's status; this module
 * only renames its fields into the shapes the page draws. It lives apart from
 * the action host because the host was at the source-file size limit and this
 * projection is one concern: a status, its failure sentence, and a command
 * acknowledgement that is deliberately not an outcome.
 *
 * The evidence blocks (`calibration`, `device`) are passed through by
 * reference. The page owns the "not reported" wording for each member, and
 * rebuilding the objects here would invite a fabricated default.
 */

import type { RecallIndexStatus } from "@haruyuki/core";
import type {
  RecallAck,
  RecallBuildView,
  RecallFailure,
  RecallReadResult,
  RecallSpaceView,
  RecallStatusView,
} from "@haruyuki/ui";

/** Map a recall status into the page's view. */
export function recallStatus(status: RecallIndexStatus): RecallStatusView {
  const space: RecallSpaceView | null =
    status.space === null
      ? null
      : {
          model: status.space.model,
          dimensions: status.space.dimensions,
          chunks: status.space.chunks,
          conversations: status.space.conversations,
          memoryFiles: status.space.memoryFiles,
          coverage: status.space.coverage,
          builtAt: status.space.builtAt,
        };

  const build: RecallBuildView | null =
    status.build === null
      ? null
      : {
          phase:
            status.build.state === "running" || status.build.state === "cancelling"
              ? "running"
              : status.build.state === "cancelled"
                ? "cancelled"
                : status.build.state === "failed"
                  ? "failed"
                  : "completed",
          processedChunks: status.build.processedChunks,
          totalChunks: status.build.totalChunks,
          progress: status.build.progress,
          etaMs: status.build.etaMs,
          failure: status.build.error,
        };

  return {
    enabled: status.enabled,
    ready: status.ready,
    backend: status.backend,
    model: status.model,
    egress: status.egress,
    calibration: status.calibration,
    device: status.device,
    space,
    build,
    failure: status.failure,
  };
}

/** One recall failure in the page's shape. */
export function recallFailure(code: string, message: string): RecallFailure {
  return { code, message };
}

/** Map a recall read. */
export function recallRead(
  result:
    | { readonly ok: true; readonly value: RecallIndexStatus }
    | { readonly ok: false; readonly error: { readonly message: string; readonly reason: string } },
): RecallReadResult {
  return result.ok
    ? { ok: true, status: recallStatus(result.value) }
    : { ok: false, error: recallFailure(result.error.reason, result.error.message) };
}

/** Map a recall acknowledgement. */
export function recallAck(
  result:
    | {
        readonly ok: true;
        readonly value: {
          readonly buildStarted?: boolean | null;
          readonly started?: boolean;
          readonly cancelled?: boolean;
          readonly reason?: string | null;
        };
      }
    | { readonly ok: false; readonly error: { readonly message: string; readonly reason: string } },
  kind: "enable" | "build" | "cancel",
): RecallAck {
  if (!result.ok) {
    return { ok: false, error: recallFailure(result.error.reason, result.error.message) };
  }

  const value = result.value;

  if (kind === "enable") {
    return {
      ok: true,
      ...(value.buildStarted === null || value.buildStarted === undefined
        ? {}
        : { started: value.buildStarted }),
      ...(value.reason === null || value.reason === undefined ? {} : { reason: value.reason }),
    };
  }

  if (kind === "build") {
    return {
      ok: true,
      ...(value.started === undefined ? {} : { started: value.started }),
      ...(value.reason === null || value.reason === undefined ? {} : { reason: value.reason }),
    };
  }

  return { ok: true };
}
