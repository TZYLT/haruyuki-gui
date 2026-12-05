/**
 * The scalar readers and the evidence blocks of one recall status read.
 *
 * The status reply carries measurements beside its control facts: the build's
 * own progress and ETA, the calibration pass, and the resolved device settings.
 * These stay in their own module because they are all the same kind of thing --
 * an evidence value that is `null` when the engine did not report it -- and
 * because the decoder in `recall-settings.ts` was already at the file-size
 * limit. Nothing here sends a command or names a wire id.
 *
 * Three decoding rules, all deliberate:
 *
 * - **A missing member is `null`, never `0`/`false`.** The page draws its own
 *   "not reported" sentence, so a zero would be a measurement the engine never
 *   made.
 * - **A value outside the contract is dropped to `null`.** A quantization of
 *   `float16` and a thread count of `-1` are not evidence; refusing to draw
 *   them is the only honest answer that does not lose the rest of the read.
 * - **A non-object where an object belongs is a malformed reply.** Absence is
 *   representable; the wrong type is a protocol violation the caller should
 *   see classified, not silently converted.
 */

/** Why a payload could not be decoded. */
export type RecallDecodeProblem = "payload" | "status" | "space" | "build" | "calibration";

/** A decode either produced a value or names the part it could not read. */
export type RecallDecoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: RecallDecodeProblem };

/** Narrow an unknown to a plain record without trusting its prototype. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
export function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** A finite, non-negative integer count, or `null`. */
export function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A finite, non-negative amount (milliseconds, bytes), or `null`. */
export function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A finite ratio in `0..1`, or `null`. */
export function readRatio(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : null;
}

/** Read one quantization, or `null` when it is not a declared value. */
export function readQuantization(value: unknown): "float32" | "int8" | null {
  return value === "float32" || value === "int8" ? value : null;
}

/** Where a build may run its acceleration. */
export type RecallGpuRole = "auto" | "off" | "index-only";

/** Read one acceleration role, or `null` when it is not a declared value. */
export function readGpuRole(value: unknown): RecallGpuRole | null {
  return value === "auto" || value === "off" || value === "index-only" ? value : null;
}

/**
 * The bounded calibration pass the last build recorded, or `null`.
 *
 * Every member is `null` when the engine's calibration object omitted it: the
 * status read is the only source, and a missing measurement is not a zero. The
 * device facts here are the *measured* ones; the configured device lives on
 * {@link RecallIndexDevice}.
 */
export interface RecallIndexCalibration {
  /** Hardware/runtime fingerprint; a change re-runs calibration. */
  readonly fingerprint: string | null;
  /** ISO timestamp the calibration measured at. */
  readonly measuredAt: string | null;
  /** Query latency p50 in ms. */
  readonly queryLatencyP50Ms: number | null;
  /** Query latency p90 in ms. */
  readonly queryLatencyP90Ms: number | null;
  /** Batch throughput per second. */
  readonly batchThroughputPerS: number | null;
  /** The GPU role calibration measured. */
  readonly gpuRole: RecallGpuRole | null;
  /** The thread count calibration measured. */
  readonly threads: number | null;
  /** The quantization calibration measured. */
  readonly quantization: "float32" | "int8" | null;
  /** Why a probed GPU was not used; already redacted by the engine. */
  readonly gpuReason: string | null;
}

/**
 * The device settings the engine is configured to run with.
 *
 * The contract has no top-level `device` object: these are the resolved
 * `settings.gpu`, `settings.threads` and `settings.quantization` the status
 * carries, kept together because they answer one question ("what device does
 * the engine say it uses"). A member the reply omitted is `null`.
 */
export interface RecallIndexDevice {
  /** The configured acceleration role. */
  readonly gpu: RecallGpuRole | null;
  /** The configured thread count. */
  readonly threads: number | null;
  /** The configured storage precision. */
  readonly quantization: "float32" | "int8" | null;
}

/**
 * Decode the calibration block.
 *
 * A reported `null` stays `null`; an object is read member by member, and a
 * member the engine omitted or spelled outside the contract is `null` rather
 * than a fabricated zero. A non-object non-null value is a malformed reply.
 *
 * @param value raw `status.calibration`
 * @returns the decoded block, its absence, or the part that was malformed
 */
export function decodeCalibration(value: unknown): RecallDecoded<RecallIndexCalibration | null> {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  const record = asRecord(value);
  if (record === null) {
    return { ok: false, problem: "calibration" };
  }

  return {
    ok: true,
    value: {
      fingerprint: readText(record["fingerprint"]),
      measuredAt: readText(record["measured_at"]),
      queryLatencyP50Ms: readAmount(record["query_latency_p50_ms"]),
      queryLatencyP90Ms: readAmount(record["query_latency_p90_ms"]),
      batchThroughputPerS: readAmount(record["batch_throughput_per_s"]),
      gpuRole: readGpuRole(record["gpu_role"]),
      threads: readCount(record["threads"]),
      quantization: readQuantization(record["quantization"]),
      gpuReason: readText(record["gpu_reason"]),
    },
  };
}

/**
 * Decode the configured device facts out of the resolved settings.
 *
 * The whole settings block is required by the status decoder, so this always
 * answers an object; a member the reply omitted is `null`.
 *
 * @param settings the decoded status's `settings` record
 * @returns the device facts
 */
export function decodeDevice(settings: Record<string, unknown>): RecallIndexDevice {
  return {
    gpu: readGpuRole(settings["gpu"]),
    threads: readCount(settings["threads"]),
    quantization: readQuantization(settings["quantization"]),
  };
}
