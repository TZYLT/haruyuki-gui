/**
 * Whether `/clear` may be answered by this host's own new-conversation path.
 *
 * What `/clear` actually does on a local backend
 *   It does not empty the conversation the reader is on. The engine asks the
 *   backend for a new conversation, keeps the old one and every message in it,
 *   and then reports success. The receipt is a success sentence and nothing else:
 *   it does not name the conversation that was created, and no frame on the old
 *   conversation's scope names it either. A client that ran the command therefore
 *   cannot tell which conversation the reader is now on -- and the next message it
 *   sends still carries the old scope, which the engine queues against a
 *   conversation the reader is no longer looking at.
 *
 *   The shell already owns a verified way to create a conversation and open the
 *   one the engine created: the same path `/new` uses. On a measured local build
 *   that path has the effect `/clear` produces, and it answers with the created
 *   conversation, so it is the only path this host may take for the command.
 *
 * Why the decision is a proof and not an inference
 *   Every fact below has to be present and explicit, because the failure this
 *   module prevents is silent: the reader would see the old conversation stay on
 *   screen, believe the command cleared it, and send their next message into a
 *   conversation whose history they think is gone.
 *
 *   - The connection has to be live. A handshake that succeeded a minute ago says
 *     nothing about a socket that has since closed, and the engine facade keeps
 *     the last handshake after a lost connection.
 *   - The backend word has to come from the untouched handshake frame. The facade
 *     exposes a normalised `backend`, and that field answers `"local"` for any
 *     word it does not recognise; treated as proof it would claim a local backend
 *     for a build that reported something else entirely. The raw frame is the only
 *     place the engine's own word survives, so that is what this module reads.
 *   - The build has to be the one the local behaviour was measured on. The
 *     command's meaning is the engine's, and a different build is a different
 *     promise. Build strings are compared exactly, the way the rest of this shell
 *     compares them: they are build strings, not semver ranges.
 *
 * What the answer is
 *   A support verdict names the action the surface is to run -- the shell's own
 *   create-and-open navigation -- and carries the facts it was decided on, so a
 *   log or a diagnostics field can show why. A refusal carries a stable reason and
 *   the same facts. The reason is for tests, logs and the transport's own
 *   vocabulary; the sentence the reader sees already exists for the command whose
 *   backend equivalence is unconfirmed, and this module deliberately writes no
 *   second copy.
 *
 * What this module does not do
 *   It runs nothing, opens no page and owns no channel: the caller passes the
 *   engine's current reading and gets a value. It never rewrites the typed word,
 *   never adds `/clear` to a migration table -- a migration entry would run the
 *   action on every backend, which is exactly the backend-blind substitution that
 *   must not happen -- and it says nothing about `/messages clear`. That command
 *   is a different one, the local backend refuses it by name, and it stays behind
 *   its own barrier.
 */

import type { AppServerInfo } from "@haruyuki/core";

/**
 * The engine build the local `/clear` behaviour was measured on.
 *
 * Exact string equality, and one build rather than a range: the recorded
 * behaviour -- a new conversation created, the old history kept, no new
 * conversation id in the receipt -- is a fact about this build's command handler.
 * A build that reports any other string is unmeasured, whatever its version looks
 * like, and unmeasured is refused rather than assumed.
 */
export const MEASURED_LOCAL_CLEAR_ENGINE = "0.7.0";

/**
 * Why `/clear` cannot be answered by the new-conversation path here.
 *
 * Stable identifiers, not sentences: a log line and a test assertion both need a
 * value that survives a copy edit. Each one names a different repair, which is
 * the only reason the list is this long.
 */
export type LocalClearRefusal =
  /** No live engine connection, so nothing may be claimed about its backend. */
  | "engine-not-ready"
  /** The connection is live but the handshake carried no readable backend word. */
  | "backend-unreported"
  /** The engine proxies a hosted backend; the local behaviour does not apply. */
  | "backend-api"
  /** The handshake named a backend word neither `local` nor `api`. */
  | "backend-unrecognized"
  /** The engine is not the build the local behaviour was measured on. */
  | "engine-unmeasured";

/**
 * The facts a verdict was decided on.
 *
 * `backend` is the handshake's own word, preserved exactly as it arrived, so a
 * reader can tell "the engine said `api`" from "the engine said nothing". Both
 * version and backend are `null` when the source did not carry them; neither is
 * ever a guess.
 */
export interface LocalClearEvidence {
  /** The backend word from the untouched handshake frame, or `null`. */
  readonly backend: string | null;
  /** The engine build the handshake reported, or `null`. */
  readonly engineVersion: string | null;
}

/** The engine facts the caller reads at the moment of the decision. */
export interface LocalClearReading {
  /**
   * Whether the engine facade is ready now -- its socket is up, not merely that
   * it connected once.
   */
  readonly ready: boolean;
  /**
   * The last successful handshake, or `null` before one.
   *
   * Passed whole rather than as extracted fields: the raw frame is the proof, and
   * a caller that pre-extracted the normalised `backend` would hand this module
   * the one value it must not trust.
   */
  readonly appServerInfo: AppServerInfo | null;
}

/**
 * The surface action a supported verdict names.
 *
 * One action, not a variant of `/new`: the caller runs the shell's verified
 * create-and-open navigation without rewriting the word the reader typed, so the
 * command keeps its own entry, its own help line and its own receipt.
 */
export type LocalClearAction = "new-conversation-navigation";

/** What the surface may do with `/clear`, and the action when it may. */
export type LocalClearVerdict =
  | {
      readonly ok: true;
      readonly action: LocalClearAction;
      readonly evidence: LocalClearEvidence;
    }
  | {
      readonly ok: false;
      readonly reason: LocalClearRefusal;
      readonly evidence: LocalClearEvidence;
    };

/** The two-word vocabulary the conversation transport advertises a path with. */
export type LocalClearSupport = "supported" | "unsupported";

/**
 * The canonical command-tree path this permission point answers.
 *
 * The path is the tree's own word, so a surface does not spell it a second time
 * and a migrated spelling cannot reach this decision.
 */
export const CLEAR_COMMAND_PATH = "clear";

/**
 * Decide whether `/clear` may run the local new-conversation path.
 *
 * The order of the checks is the order a reader would repair them in: connect,
 * read the backend, rule out the hosted backend, recognise the word, match the
 * build. Every failure returns the same shape, so a transport can answer
 * `unsupported` and log one reason without branching on the case.
 *
 * @param reading the engine's current readiness and last handshake, or `null`
 *   when the caller has no reading at all
 * @returns the action to run, or why it must not run
 */
export function decideLocalClear(reading: LocalClearReading | null): LocalClearVerdict {
  const info = reading?.appServerInfo ?? null;
  const evidence: LocalClearEvidence = {
    backend: backendWordOf(info),
    engineVersion: info === null ? null : info.engineVersion,
  };

  if (reading === null || !reading.ready) {
    return { ok: false, reason: "engine-not-ready", evidence };
  }

  if (info === null) {
    return { ok: false, reason: "backend-unreported", evidence };
  }

  if (evidence.backend === null) {
    return { ok: false, reason: "backend-unreported", evidence };
  }

  if (evidence.backend === "api") {
    return { ok: false, reason: "backend-api", evidence };
  }

  if (evidence.backend !== "local") {
    return { ok: false, reason: "backend-unrecognized", evidence };
  }

  if (evidence.engineVersion !== MEASURED_LOCAL_CLEAR_ENGINE) {
    return { ok: false, reason: "engine-unmeasured", evidence };
  }

  return { ok: true, action: "new-conversation-navigation", evidence };
}

/**
 * Read the backend word out of the handshake's untouched frame.
 *
 * The facade's normalised field is deliberately unread here. It falls back to
 * `"local"` for an unknown word, so a value taken from it proves nothing about
 * what the engine said; only the raw frame can.
 *
 * @param info the last successful handshake, or `null`
 * @returns the engine's own backend word, or `null` when it carried none
 */
function backendWordOf(info: AppServerInfo | null): string | null {
  if (info === null) return null;

  const raw = info.raw;

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;

  const word = (raw as Record<string, unknown>)["backend"];

  return typeof word === "string" && word.length > 0 ? word : null;
}

/**
 * Translate a verdict into the vocabulary the conversation transport advertises.
 *
 * The surface advertises a path as supported or not; the reason rides beside it
 * so the host can log one line without re-deciding anything. A refusal reason is
 * never turned into a sentence here -- the transport already has the word for the
 * command whose backend equivalence is unconfirmed.
 *
 * @param verdict what {@link decideLocalClear} answered
 * @returns the transport-facing support word and, when refused, its reason
 */
export function clearSupportOf(verdict: LocalClearVerdict): {
  readonly support: LocalClearSupport;
  readonly reason: LocalClearRefusal | null;
} {
  return verdict.ok
    ? { support: "supported", reason: null }
    : { support: "unsupported", reason: verdict.reason };
}

/**
 * The host's `/clear` permission point, bound to one live reading.
 *
 * The reading is a function rather than a captured value because the answer moves
 * with the engine: a window can reconnect, a backend can be restarted, an engine
 * can crash, and a permission point that answered from the moment it was built
 * would advertise the command after the proof had gone. Each call reads again, so
 * a transport that calls this during render gets the current answer and nothing
 * has to invalidate a cache.
 *
 * This is the whole surface the shared command transport needs from this host: a
 * path, the two-word support answer, and the reason for a log line. It deliberately
 * does not run anything -- running the navigation is the session surface's job --
 * so the transport's `supports` can call {@link support} and its `run` can keep
 * dispatching the action the verdict names.
 */
export interface LocalClearPermissionPoint {
  /** The canonical tree path this point answers. */
  readonly path: typeof CLEAR_COMMAND_PATH;
  /** The verdict for the engine as it is now. */
  verdict(): LocalClearVerdict;
  /** The transport's word for the path right now. */
  support(): LocalClearSupport;
  /** The reason behind an `unsupported` answer, for the log; `null` when supported. */
  refusal(): LocalClearRefusal | null;
}

/**
 * Build the permission point over a live reading.
 *
 * @param read reads the engine's readiness and last handshake at call time
 * @returns the point the conversation transport advertises `/clear` through
 */
export function createLocalClearPermissionPoint(
  read: () => LocalClearReading | null,
): LocalClearPermissionPoint {
  const supportAndReason = (): {
    readonly support: LocalClearSupport;
    readonly reason: LocalClearRefusal | null;
  } => clearSupportOf(decideLocalClear(read()));

  return {
    path: CLEAR_COMMAND_PATH,
    verdict: () => decideLocalClear(read()),
    support: () => supportAndReason().support,
    refusal: () => supportAndReason().reason,
  };
}
