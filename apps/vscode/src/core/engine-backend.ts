/**
 * The backend word the engine names for itself in its handshake.
 *
 * Why this is its own module
 *   The status message is the only host/child family that carries this word, and
 *   the rule that decides it is three things at once: which raw value proves it,
 *   which values are refused, and why the facade's normalised field must never be
 *   the source. That rule is one responsibility, so it lives here and the message
 *   union re-exports the two names its callers already import.
 *
 * Why only the untouched frame is accepted
 *   The engine facade exposes a normalised `backend` that answers `"local"` for
 *   any word it does not recognise. A value taken from it would report "the
 *   engine said something else" as a local backend, and a wrong `local` is the
 *   one wrong answer that would enable a destructive command on a backend where
 *   its equivalence was never measured. Only the frame can prove what the engine
 *   said, so a frame that carries no recognised word -- or no frame at all --
 *   becomes `null`, and `null` is a refusal on the host side rather than a
 *   default.
 */

/** The two backend words the engine may name, and nothing else. */
export type CoreEngineBackend = "local" | "api";

/**
 * Read the backend word out of an untouched `app_server_info` frame.
 *
 * Only the frame can prove what the engine said: the facade exposes a normalised
 * `backend` that answers `"local"` for any word it does not recognise, so a value
 * taken from it would report "the engine said something else" as a local backend.
 * Everything that is not one of the two documented words -- a third word, a frame
 * without the field, a frame that is not an object -- becomes `null`, and `null`
 * is a refusal on the host side rather than a default.
 *
 * @param raw the handshake frame, exactly as it arrived
 * @returns the explicit backend word, or `null` when the frame carried none
 */
export function explicitBackendOfHandshake(raw: unknown): CoreEngineBackend | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;

  const word = (raw as Record<string, unknown>)["backend"];

  return word === "local" || word === "api" ? word : null;
}

/**
 * One status message's backend field, after narrowing.
 *
 * The three arms are the three statements the status family makes: absent (the
 * field was not sent), `null` (the child states it has no backend to name), and
 * one of the two words. A fourth value is a refusal, not a coercion.
 */
export type StatusBackendReading =
  | { readonly ok: true; readonly value: CoreEngineBackend | null | undefined }
  | { readonly ok: false };

/**
 * Narrow the `backend` field of one status message.
 *
 * The closed pair plus `null` is the whole vocabulary. A third word is refused
 * rather than forwarded: a host that received it could only guess, and guessing
 * `local` is the one wrong answer that would enable a destructive command.
 *
 * @param value the untrusted field
 * @returns the reading, or the refusal
 */
export function narrowStatusBackend(value: unknown): StatusBackendReading {
  if (value === undefined || value === null) return { ok: true, value };
  if (value === "local" || value === "api") return { ok: true, value };

  return { ok: false };
}
