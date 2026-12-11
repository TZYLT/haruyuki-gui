/**
 * The two runtime values the renderer reads off the bridge, validated.
 *
 * Why they live outside `main.tsx`
 *   `main.tsx` assembles the window: it owns the stores, the gate and the frame.
 *   These two functions own no window state at all -- they take an `unknown` that
 *   crossed a `contextBridge` boundary and either narrow it or refuse it. Keeping
 *   them in the assembler made it grow without making it clearer, and it left the
 *   file one line short of the repository's size ceiling, so the next change
 *   would have had to extract under time pressure. That is the reason they are
 *   here: the ceiling is a real limit, and hitting it during an unrelated change
 *   is how a file gets split badly.
 *
 * Why validation is not optional on either
 *   Both values arrive as `unknown` from another process. A renderer that trusted
 *   them would be trusting whatever the other side happened to send, and the
 *   failure would surface far from the boundary -- a dispatch on an undefined
 *   `kind`, or a log panel that draws a shape nobody produced. Narrowing here
 *   means the rest of the renderer only ever sees a value it can switch on.
 *
 * Why an unrecognised shape returns `null` rather than throwing
 *   These are drawn as a page and a panel, not as a startup precondition. A
 *   window that cannot read a failure's detail should still open; a window that
 *   throws while handling a failure takes the whole app down and hides the very
 *   thing it was trying to report.
 */

import {
  isRuntimeHomeHolder,
  type RuntimeFailure,
  type RuntimeLogResult,
} from "../shared/runtime.js";

/**
 * Narrow one bridge reply to a {@link RuntimeFailure}, or refuse it.
 *
 * `kind` is checked against the closed set rather than merely being a string:
 * the renderer switches on it to choose which sentence to draw, and an unknown
 * kind would fall through to no branch at all.
 *
 * Every optional field is copied only when it is a string. Copying `undefined`
 * through would be a field that is present and empty, which is a different claim
 * from one that is absent -- the distinction this renderer keeps everywhere else.
 *
 * @param value whatever the bridge answered
 * @returns the failure, or `null` when the value is not one
 */
export function asRuntimeFailure(value: unknown): RuntimeFailure | null {
  if (typeof value !== "object" || value === null) return null;

  const candidate = value as Record<string, unknown>;
  const kind = candidate["kind"];
  const detail = candidate["detail"];

  if (
    kind !== "missing-bundle" &&
    kind !== "entry-mismatch" &&
    kind !== "tree-mismatch" &&
    kind !== "external-invalid" &&
    kind !== "start-failed" &&
    kind !== "home-in-use" &&
    kind !== "home-taken-over"
  ) {
    return null;
  }

  if (typeof detail !== "string") return null;

  return {
    kind,
    detail,
    ...(typeof candidate["engineDir"] === "string" ? { engineDir: candidate["engineDir"] } : {}),
    ...(typeof candidate["expectedSha256"] === "string"
      ? { expectedSha256: candidate["expectedSha256"] }
      : {}),
    ...(typeof candidate["actualSha256"] === "string"
      ? { actualSha256: candidate["actualSha256"] }
      : {}),
    ...(typeof candidate["logPath"] === "string" ? { logPath: candidate["logPath"] } : {}),
    ...(typeof candidate["homeDir"] === "string" ? { homeDir: candidate["homeDir"] } : {}),
    // The conflict page switches on the holder to decide whether a takeover may
    // be offered, so a half-read one is left out rather than passed on as a page
    // that would offer to stop an unnamed process.
    ...(isRuntimeHomeHolder(candidate["holder"]) ? { holder: candidate["holder"] } : {}),
  };
}

/**
 * Validate the log result's two possible shapes.
 *
 * A failure carries an optional `detail`; a success carries none. `ok` must be a
 * real boolean, not a truthy value, because the panel renders `ok === false` as
 * the copy path and a `1` there would silently become a success.
 *
 * @param value whatever the bridge answered
 * @returns whether the value is a log result the panel can draw
 */
export function isRuntimeLogResult(value: unknown): value is RuntimeLogResult {
  if (typeof value !== "object" || value === null) return false;

  const candidate = value as Record<string, unknown>;

  if (candidate["ok"] === true) return true;
  if (candidate["ok"] === false) {
    return candidate["detail"] === undefined || typeof candidate["detail"] === "string";
  }

  return false;
}
