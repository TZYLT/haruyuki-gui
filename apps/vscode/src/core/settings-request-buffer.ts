/**
 * Holds the settings requests that arrive before the engine wiring exists.
 *
 * The host begins asking for settings as soon as its document boots, while the
 * core child is still starting the engine. The action host is created only when
 * the wiring is complete, so a request offered between "the child is ready" and
 * "the action host exists" used to fall through to the session store, which
 * does not own it, and disappear. The document then waited its own timeout.
 *
 * This buffer is deliberately tiny: it recognises the one message family the
 * core child owns, keeps a bounded number of its requests, and replays them in
 * arrival order once the host exists. It is not a command queue and it never
 * answers: an engine that fails to start still leaves the host's own timeout as
 * the answer, which is the same failure the caller would have seen without a
 * engine at all.
 */

/** Most settings requests held while the engine starts. */
export const SETTINGS_REQUEST_BUFFER_LIMIT = 32;

/** What the buffer needs from the action host when it flushes. */
export interface SettingsRequestTarget {
  /** @returns whether this host owned the payload */
  handle(payload: string): boolean;
}

/** The deferred-request store for one core process. */
export interface SettingsRequestBuffer {
  /**
   * Hold one payload when it is a settings action.
   *
   * @param payload the renderer's JSON text
   * @returns whether this family owns it, even when the buffer is full
   */
  defer(payload: string): boolean;
  /** Replay every held payload into the host that now exists. */
  flush(target: SettingsRequestTarget): void;
  /** Drop everything; for a process that is stopping. */
  clear(): void;
  /** @returns how many requests are waiting */
  size(): number;
}

/**
 * Whether a payload is a settings action request.
 *
 * Parsed here rather than with the shared panel code because the core child
 * must not load a host-facing module just to answer a process-level question.
 * Only the discriminant is read; the action host validates the rest.
 *
 * @param payload the renderer's JSON text
 * @returns whether it names the settings action family
 */
export function isSettingsActionPayload(payload: string): boolean {
  try {
    const parsed: unknown = JSON.parse(payload);

    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)["kind"] === "settings.action"
    );
  } catch {
    return false;
  }
}

/**
 * Build the buffer for one core process.
 *
 * @param limit the most requests to hold; the default is the documented bound
 * @returns the buffer
 */
export function createSettingsRequestBuffer(
  limit: number = SETTINGS_REQUEST_BUFFER_LIMIT,
): SettingsRequestBuffer {
  const held: string[] = [];

  return {
    defer(payload: string): boolean {
      if (!isSettingsActionPayload(payload)) return false;

      // A full buffer is still this family's message: returning `false` would
      // hand it to the session store, which would then log a refusal for a frame
      // it was never meant to answer. Dropping it leaves the host's timeout as
      // the only answer, which is honest for a start that has not completed.
      if (held.length < limit) held.push(payload);

      return true;
    },

    flush(target: SettingsRequestTarget): void {
      for (const payload of held.splice(0)) target.handle(payload);
    },

    clear(): void {
      held.length = 0;
    },

    size(): number {
      return held.length;
    },
  };
}
