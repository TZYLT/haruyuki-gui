/**
 * The small wire vocabulary the agent command assembly's helpers share.
 *
 * Why this is its own module
 *   The assembly's toolset client, subagent projection and visible-result
 *   adapter all read the same frame text and the same connection fact. A copy of
 *   the narrowing in each would be three answers to "what is a readable value",
 *   and the one that drifted would be the one that wrote.
 *
 * What this module owns
 *   Frame and timer shapes, the non-throwing readers the helpers need, and the
 *   one connection read that turns a runtime getter into a value or `null`.
 *   Nothing here sends, writes or decides; it narrows.
 */

/** The connection facts a frame's trust and a read's fence are checked against. */
export interface AgentCommandConnection {
  /** The engine home the child serves. */
  readonly home: string;
  /** The connection generation; it moves when the child restarts. */
  readonly generation: number;
  /** The runtime's phase, read where a frame's trust depends on it. */
  readonly phase?: string;
}

/**
 * One frame as the helpers read it.
 *
 * One required field: the serialized frame. `channel` is read when present so a
 * content frame is never mistaken for a control answer.
 */
export interface AgentCommandFrame {
  /** `control` for a control frame; other values are ignored. */
  readonly channel?: string;
  /** The frame's JSON text. */
  readonly payload: string;
}

/** Timers, injected so a test does not have to wait on the wall clock. */
export interface AgentCommandTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The diagnostic sink the helpers report codes and ids to. */
export type AgentCommandLog = (code: string, detail?: Record<string, unknown>) => void;

/** The narrow source members this module's helpers read. */
export interface AgentCommandConnectionSource {
  connection(): {
    readonly home: string;
    readonly generation: number;
    readonly phase?: string;
  };
}

/** The environment's own timers. */
export const DEFAULT_TIMERS: AgentCommandTimers = {
  setTimeout: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clearTimeout: (handle: unknown): void => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/**
 * @param value whatever named a record
 * @returns the record when it is one
 */
export function recordOf(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/**
 * @param value whatever carried a text
 * @returns the text, or `null` when it is not a non-empty string
 */
export function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * @param value whatever carried a count
 * @returns a non-negative safe integer, or `null`
 */
export function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * @param value whatever carried an optional text
 * @returns the text, `null` when the field is absent or null, or `undefined` when mistyped
 */
export function nullableTextOf(value: unknown): string | null | undefined {
  if (value === null) return null;

  return typeof value === "string" ? value : undefined;
}

/**
 * Parse one frame payload as a record.
 *
 * @param frame the frame
 * @returns the message, or `null` when the text is not a JSON object
 */
export function messageOf(frame: AgentCommandFrame): Readonly<Record<string, unknown>> | null {
  if (frame.channel !== "control") return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(frame.payload);
  } catch {
    return null;
  }

  return recordOf(parsed);
}

/**
 * Read the live connection, or `null` when the runtime cannot state one.
 *
 * @param source the runtime's connection getter
 * @returns the two facts a fence needs, or `null`
 */
export function liveConnectionOf(
  source: AgentCommandConnectionSource,
): AgentCommandConnection | null {
  try {
    const connection = source.connection();

    if (
      typeof connection.home !== "string" ||
      connection.home === "" ||
      !Number.isSafeInteger(connection.generation)
    ) {
      return null;
    }

    return {
      home: connection.home,
      generation: connection.generation,
      ...(typeof connection.phase === "string" ? { phase: connection.phase } : {}),
    };
  } catch {
    return null;
  }
}
