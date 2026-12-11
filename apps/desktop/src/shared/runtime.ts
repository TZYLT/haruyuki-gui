/**
 * The runtime's public status and failure shapes.
 *
 * Shared by the main process (which produces them), the preload (which carries
 * them unchanged) and the renderer (which shows them). Keeping the shape here
 * means the error page cannot invent a field the main process never sends, and
 * the main process cannot rename one without breaking the page's type check.
 *
 * The failure kinds are the route's vocabulary (`42` §3.7): a missing bundle, an
 * entry mismatch, a tree mismatch, an invalid external pick and a failed start.
 * This is not a `ShellErrorCode`: a runtime failure is a state with a recovery
 * action, not a thrown shell error.
 */

/** Where the running engine came from. */
export type RuntimeSource = "bundled" | "external" | "path";

/**
 * What failed, in the route's vocabulary.
 *
 * `home-in-use` is not the engine failing to start: it is the engine refusing to
 * start because another live process owns the home directory its spawn spec
 * named. It gets its own kind rather than a `start-failed` detail because the
 * page offers a different answer for it (pick another directory, or quit) and a
 * user must not read it as a crash or a broken install.
 *
 * `home-taken-over` is the other end of the same event. The directory is held
 * too, but by the process that took this window's home away: this window's
 * engine is gone because the other instance stopped it, so the answer is
 * reconnecting or moving elsewhere, never taking the directory back from the
 * window that legitimately owns it now.
 */
export type RuntimeFailureKind =
  | "missing-bundle"
  | "entry-mismatch"
  | "tree-mismatch"
  | "external-invalid"
  | "start-failed"
  | "home-in-use"
  | "home-taken-over";

/**
 * The structured facts about the process that holds an engine home.
 *
 * A sentence naming the holder would have to be parsed to decide whether a
 * takeover may offer anything, and a surface that parsed it would one day
 * disagree with the lock about the same claim. The fields travel instead: the
 * main process reads them off the claim, and the conflict page renders them
 * without re-reading a record it does not own.
 */
export interface RuntimeHomeHolder {
  /** Host process id; the same value as {@link hostPid}, as the claim records it. */
  readonly pid: number;
  /** The shell family that claimed the home, or `null` when the record names none. */
  readonly shell: "desktop" | "vscode" | null;
  /** The process that claimed the home and keeps its heartbeat; never a stop target. */
  readonly hostPid: number;
  /** The child engine that host started, or `null` when the claim records none. */
  readonly enginePid: number | null;
  /**
   * Image path of the engine the host spawned, or absent when it was not recorded.
   *
   * The lock's holder carries this as the identity fact a takeover compares
   * against the operating system, so the wire keeps it rather than dropping it at
   * the shell boundary. Absent means "not recorded", never "no engine".
   */
  readonly engineExePath?: string;
  /**
   * Epoch ms at which the host spawned the engine, or absent when not recorded.
   *
   * The instant the engine's own creation time is compared against.
   */
  readonly engineStartedAt?: number;
  /** `Date.now()` when the holder claimed the home. */
  readonly startedAt: number;
  /** The last heartbeat, or `null` when neither the file nor the record carries one. */
  readonly heartbeatAt: number | null;
  /** Whether the host process still existed at the moment of the read. */
  readonly alive: boolean;
  /** Whether the claim counted as reclaimable at the moment of the read. */
  readonly stale: boolean;
  /** Whether the record was written before the identity fields existed. */
  readonly legacy: boolean;
}

/**
 * Whether a value crossing a process boundary is a {@link RuntimeHomeHolder}.
 *
 * The conflict page switches on these fields to decide whether a takeover may be
 * offered at all, so a half-read holder must be refused here rather than
 * becoming a page that offers to stop process `undefined`.
 *
 * @param value whatever the bridge carried
 * @returns whether the value is a complete holder
 */
export function isRuntimeHomeHolder(value: unknown): value is RuntimeHomeHolder {
  if (typeof value !== "object" || value === null) return false;

  const holder = value as Record<string, unknown>;

  if (holder["shell"] !== "desktop" && holder["shell"] !== "vscode" && holder["shell"] !== null) {
    return false;
  }

  const hostPid = holder["hostPid"];
  const pid = holder["pid"];
  const enginePid = holder["enginePid"];
  const startedAt = holder["startedAt"];
  const heartbeatAt = holder["heartbeatAt"];
  const engineExePath = holder["engineExePath"];
  const engineStartedAt = holder["engineStartedAt"];

  if (typeof hostPid !== "number" || !Number.isInteger(hostPid) || hostPid <= 0) return false;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  if (enginePid !== null && (typeof enginePid !== "number" || !Number.isInteger(enginePid))) {
    return false;
  }
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return false;
  if (heartbeatAt !== null && typeof heartbeatAt !== "number") return false;

  // The identity fields may be absent (a claim from an older build), but a
  // present one must be usable: a half-read fact is worse than a missing one.
  if (
    engineExePath !== undefined &&
    (typeof engineExePath !== "string" || engineExePath.trim() === "")
  ) {
    return false;
  }
  if (
    engineStartedAt !== undefined &&
    (typeof engineStartedAt !== "number" || !Number.isFinite(engineStartedAt))
  ) {
    return false;
  }

  return (
    typeof holder["alive"] === "boolean" &&
    typeof holder["stale"] === "boolean" &&
    typeof holder["legacy"] === "boolean"
  );
}

/** A failure the runtime error page can explain and offer actions for. */
export interface RuntimeFailure {
  readonly kind: RuntimeFailureKind;
  /** One sentence, already suitable as secondary text. */
  readonly detail: string;
  readonly engineDir?: string;
  readonly expectedSha256?: string;
  readonly actualSha256?: string;
  readonly logPath?: string;
  /** Present when an external pick was invalid and the app fell back. */
  readonly externalInvalid?: { readonly dir: string; readonly reason: string };
  /**
   * The engine home the failed start's spawn spec carried.
   *
   * Set only when the failure is about that directory (`home-in-use`,
   * `home-taken-over`). The page shows it so the user knows which directory the
   * other process owns; a shell that re-derived the home here could disagree
   * with the spec the engine read.
   */
  readonly homeDir?: string;
  /**
   * The holder facts, when the claim was present and readable.
   *
   * Only a home conflict carries one: the holder is the structured view of the
   * claim, read before the start, and every other failure is about a directory
   * or a bundle with no process to name.
   */
  readonly holder?: RuntimeHomeHolder;
}

/**
 * The agent and conversation the shell shows.
 *
 * The renderer cannot name either one by itself: an agent id belongs to the engine,
 * and the conversation a session reads is the engine's own primary conversation for
 * that agent. The main process resolves the pair once, when the engine becomes
 * ready, and the pair travels here so the status channel and the boot URL read one
 * value instead of each deriving its own.
 */
export interface RuntimeConversation {
  /** The engine's id for the agent whose conversation is shown. */
  readonly agentId: string;
  /** The engine's id for that agent's primary conversation. */
  readonly conversationId: string;
}

/** The state the status channel returns. */
export type RuntimeStatus =
  | {
      readonly phase: "starting" | "ready";
      readonly source?: RuntimeSource;
      readonly engineVersion?: string;
      readonly appVersion: string;
      /** Set when an external pick was invalid but the app recovered. */
      readonly externalNotice?: string;
      /**
       * The engine home a draft read or write belongs to, once one is active.
       *
       * A scope, not a path: the main process derives the token from the home the
       * running engine was actually started with, and the renderer only carries it
       * back. It is absent while the runtime is starting (a restart is a notice,
       * not a new identity) and while the runtime is failing, which is what keeps a
       * page on the previous home's drafts until a change is committed.
       */
      readonly draftHome?: RuntimeDraftHome;
      /**
       * The pair the shell should read history for.
       *
       * `null` is a settled answer: the engine listed no agent, or the question
       * could not be answered, and the page reports history as unavailable rather
       * than guessing. Absent means the runtime did not settle it, so a reader keeps
       * whatever it already had instead of clearing a pair it was given earlier.
       */
      readonly conversation?: RuntimeConversation | null;
      /**
       * Whether `/clear` may run this shell's create-and-open path right now.
       *
       * Read-only and derived: the main process decides it from the engine's own
       * handshake, and the renderer never re-derives it. Absent means no decision
       * was published yet, which is not permission -- the command stays
       * unavailable, exactly as it does on an engine that failed the proof.
       */
      readonly clearSupport?: {
        readonly supported: boolean;
        readonly reason: string | null;
      };
    }
  | {
      readonly phase: "failed";
      readonly failure: RuntimeFailure;
      readonly appVersion: string;
      readonly externalNotice?: string;
    };

/**
 * One activation of one engine home, as the renderer names its draft scope.
 *
 * `home` is opaque and `generation` numbers the committed activations, so a page
 * holding an older scope is holding a request the main process can place rather
 * than mis-attribute. Neither value is a path, and neither reaches the disk key.
 */
export interface RuntimeDraftHome {
  readonly home: string;
  readonly generation: number;
}

/** A directory choice, kept as a named shape for the picker payload. */
export interface RuntimeChoice {
  readonly engineDir: string;
}

/**
 * Result of asking the main process to open the log directory.
 *
 * `shell.openPath` can fail (directory missing, no default handler), and a
 * hard-coded `{ok:true}` would make the page claim success while nothing opened.
 */
export type RuntimeLogResult =
  { readonly ok: true } | { readonly ok: false; readonly detail?: string };
