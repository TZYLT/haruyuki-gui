/**
 * Redaction for provider credentials the engine echoes back inside a frame.
 *
 * ## Why this module exists
 *
 * A provider's own failure text is interpolated verbatim into the engine's error
 * payload. A rejected API key comes back as a sentence like
 * `401: {"message":"Incorrect API key provided: Bearer sk-..."}`, and the engine
 * ships that sentence inside an ordinary inbound frame. A frame is handed to the
 * merge, the content model, both shells and the renderer; nothing between the
 * socket and those consumers inspects its text.
 *
 * `diagnostics.ts` already fences the *diagnostic* copies of that text: shape
 * rules plus the per-channel `secrets` value scrub. It does not fence the frame,
 * so the credential reached every consumer while every stored record was clean.
 * This module closes the other half. It rewrites one inbound frame before the
 * channel parses it, which is the single place in the production path where the
 * raw text of a frame exists (the wiring's `onFrame` handler calls
 * `engine.ingest`).
 *
 * ## What is redacted, and what must survive
 *
 * Only the payload fields that carry error text are visited:
 *
 * - `error` and `api_error` are error containers: every string inside them is
 *   treated as error text;
 * - `detail`, `description`, `reason`, `message`, `output` and `stack` are the
 *   fields the readers already treat as an engine's own words for a failure,
 *   and the recorded corpus agrees: the only payload key sets that carry an
 *   error are the two that pair `message` with `api_error`, and the one that
 *   pairs `message` with `detail` and `error_type`.
 *
 * Everything else is left alone, deliberately:
 *
 * - assistant text is `content[].text` and is never visited, so a model that
 *   prints a hash, an absolute path or the word `Bearer` is unchanged;
 * - message ids, `run_id`, `stop_reason` and the wire envelope (`runtime`,
 *   `event_seq`, `emitted_at`, `idempotency_key`) are not visited either, and a
 *   frame whose text does not change is returned as the *same* string, so an
 *   ordinary frame is never re-serialised. Only a frame that actually carried a
 *   credential is rebuilt from its parsed value.
 *
 * The same `redactDiagnosticText` pass is reused rather than a second rule list,
 * because a second list would drift from the first. The scope is narrowed
 * instead: only the error fields listed above are passed through it, and the
 * result reads exactly like the diagnostic record of the same failure. A path
 * inside that text becomes `<path>` for the same reason it does in a record -
 * one fence, so what a user is shown and what a bundle would contain can be
 * compared - and doing it this way keeps the table's documented rule ordering
 * intact, which a hand-picked subset would not.
 *
 * ## Exact values, not only shapes
 *
 * A shape rule cannot recognise a key that has no recognizable form: a provider
 * accepting short or provider-specific keys writes them as plain words, below
 * the `sk-` rule's length floor. The wiring therefore registers the exact value
 * submitted with the connect command and passes it to this module with the
 * endpoint token, so the same per-value scrub that protects the token also
 * protects a key no shape can see. The list is process memory only (bounded,
 * newest first): nothing here is exported, logged or persisted, and a frame is
 * still only rewritten when an error field actually changes.
 *
 * ## Why it reads protocol field names
 *
 * Same distinction as `frame-reader.ts`: field names are protocol facts, and this
 * module reads them only to find error text. It names no wire id - no command and
 * no event type - so the containment rule for `client/` still holds.
 */

import { TOKEN_PLACEHOLDER, redactDiagnosticText } from "./diagnostics";
import type { CommandRequest } from "./types";

/**
 * Payload fields whose whole subtree is error text.
 *
 * A frame's `error` is an object on a refusal and a bare string elsewhere; both
 * are covered by visiting the value rather than assuming a shape.
 */
const ERROR_SUBTREE_FIELDS: ReadonlySet<string> = new Set(["error", "api_error"]);

/**
 * Payload fields that hold one error sentence.
 *
 * `message` is the provider echo's usual home: the engine interpolates the
 * provider's JSON body into it, so the credential can sit two levels deep inside
 * a JSON document that is itself a string.
 */
const ERROR_TEXT_FIELDS: ReadonlySet<string> = new Set([
  "detail",
  "description",
  "reason",
  "message",
  "output",
  "stack",
]);

/**
 * How deep the walk descends.
 *
 * `JSON.parse` accepts structures far deeper than this module should recurse
 * through, and a `RangeError` here would escape into the transport's frame
 * handler. A frame nested past the cap is left as it arrived: the readers this
 * redaction protects do not reach that far either, so nothing downstream can
 * display what was skipped.
 */
const MAX_DEPTH = 64;

/** Keys that would mutate a prototype if assigned through a plain object. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** One string, with known secret values first and credential shapes second. */
function redactText(text: string, secrets: readonly string[]): string {
  let redacted = text;

  for (const secret of secrets) {
    if (secret.length === 0) {
      continue;
    }

    // Split/join rather than a pattern: a secret is a literal, and an endpoint
    // token is hex today but the format is not this module's business.
    redacted = redacted.split(secret).join(TOKEN_PLACEHOLDER);
  }

  return redactDiagnosticText(redacted);
}

/** The result of one walk: the same tree, plus whether any string changed. */
interface Walk {
  changed: boolean;
}

/** Visit one value, rewriting the error text it contains in place. */
function visit(
  node: unknown,
  inError: boolean,
  depth: number,
  walk: Walk,
  secrets: readonly string[],
): void {
  if (depth > MAX_DEPTH) {
    return;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      visit(item, inError, depth + 1, walk, secrets);
    }

    return;
  }

  if (node === null || typeof node !== "object") {
    return;
  }

  for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
    if (UNSAFE_KEYS.has(key)) {
      continue;
    }

    const inside = inError || ERROR_SUBTREE_FIELDS.has(key);

    if (typeof child === "string" && (inside || ERROR_TEXT_FIELDS.has(key))) {
      const next = redactText(child, secrets);

      if (next !== child) {
        (node as Record<string, unknown>)[key] = next;
        walk.changed = true;
      }

      continue;
    }

    visit(child, inside, depth + 1, walk, secrets);
  }
}

/**
 * Mask credentials in the error text of one inbound frame.
 *
 * Total: any string in, a string out. Text that is not a JSON object, or that
 * carries no error field, is returned unchanged - the same string, not a
 * re-serialised copy - so this can sit in front of every frame without touching
 * the wire envelope of the frames it does not need to touch.
 *
 * @param raw the inbound frame text, exactly as the transport delivered it
 * @param secrets values that must never survive, in practice the endpoint token
 */
export function redactProviderErrorFrame(raw: string, secrets: readonly string[] = []): string {
  let frame: unknown;

  try {
    frame = JSON.parse(raw);
  } catch {
    // Malformed text is not this module's to judge: the channel reports it, and
    // rewriting it here would replace one diagnostic with a less precise one.
    return raw;
  }

  if (frame === null || typeof frame !== "object" || Array.isArray(frame)) {
    return raw;
  }

  const walk: Walk = { changed: false };

  visit(frame, false, 0, walk, secrets);

  return walk.changed ? JSON.stringify(frame) : raw;
}

/* ------------------------------------------------------------------------- */
/* Exact values submitted at provider connect                                */
/* ------------------------------------------------------------------------- */

/**
 * How many submitted values one registry keeps.
 *
 * Enough for a page that connects a provider, retries and connects another one
 * without a restart; small enough that the memory is a few kilobytes. The list
 * lives in the process only: never exported, never written to a diagnostic,
 * never persisted.
 */
export const SUBMITTED_CREDENTIAL_LIMIT = 16;

/**
 * The exact values one client remembers from its connect commands.
 *
 * One registry per client, not one per process: the wiring owns it for as long
 * as the client lives, so a reconnect keeps the registrations while a new client
 * (another home, another test) starts empty. Nothing reads it except the frame
 * ingress.
 */
export interface SubmittedCredentialRegistry {
  /** Remember values, newest last, within the bound. */
  remember(values: readonly string[]): void;
  /** The values to scrub from one frame, newest first. */
  values(): readonly string[];
}

/**
 * Shortest submitted value kept.
 *
 * Below four characters a split/join over a sentence would replace ordinary
 * text and stop the error being readable. The diagnostic value scrub uses the
 * same floor; a shorter key stays covered only by the shape rules.
 */
const SUBMITTED_CREDENTIAL_MIN_LENGTH = 4;

/**
 * Longest submitted value kept.
 *
 * A provider key is short. A value larger than this is not a credential a failure
 * text can echo, and keeping it would spend the bound on text that cannot be the
 * thing being protected.
 */
const SUBMITTED_CREDENTIAL_MAX_LENGTH = 4096;

/** The credential-bearing fields a connect body carries. */
const SUBMITTED_CREDENTIAL_FIELDS: ReadonlySet<string> = new Set(["apiKey", "api_key"]);

/** A plain record, or `null` for every other value. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The credential values one outbound command submits, if any.
 *
 * Only the provider connect body is inspected: it is the one command that carries
 * a credential the user typed, and a later failure text can quote it back. Reading
 * the capability name is reading a capability, not a wire id, which is what this
 * module is allowed to do.
 *
 * @param request the command about to be written
 * @returns the values worth remembering, in field order
 */
export function submittedProviderCredentials(request: CommandRequest): readonly string[] {
  if (request.capability !== "provider.connect") {
    return [];
  }

  const body = recordOf(request.body);
  const fields = body === null ? null : recordOf(body["fields"]);

  if (fields === null) {
    return [];
  }

  const values: string[] = [];

  for (const [field, value] of Object.entries(fields)) {
    if (SUBMITTED_CREDENTIAL_FIELDS.has(field) && typeof value === "string") {
      values.push(value);
    }
  }

  return values;
}

/**
 * Create the bounded list of exact values a client remembers.
 *
 * Bounded by construction: the newest values win, a repeat moves to the end, a
 * value outside the readable length band is ignored, and the oldest value is
 * dropped when the bound is reached.
 *
 * @returns the registry the wiring owns
 */
export function createSubmittedCredentialRegistry(): SubmittedCredentialRegistry {
  const kept: string[] = [];

  return {
    remember(values: readonly string[]): void {
      for (const value of values) {
        if (value.length < SUBMITTED_CREDENTIAL_MIN_LENGTH) {
          continue;
        }

        if (value.length > SUBMITTED_CREDENTIAL_MAX_LENGTH) {
          continue;
        }

        const existing = kept.indexOf(value);

        if (existing !== -1) {
          kept.splice(existing, 1);
        }

        kept.push(value);

        while (kept.length > SUBMITTED_CREDENTIAL_LIMIT) {
          kept.shift();
        }
      }
    },

    values(): readonly string[] {
      // A copy: a caller cannot change the registry through the returned array.
      return [...kept].reverse();
    },
  };
}
