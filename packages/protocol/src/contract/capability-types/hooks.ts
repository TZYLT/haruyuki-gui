/**
 * Capability IO for the `hooks` family.
 *
 * Hooks are three layers of the same shape: `user` (the harness home's
 * `settings.json`), `project` (`<cwd>/.haruyuki/settings.json`) and
 * `project-local` (`<cwd>/.haruyuki/settings.local.json`). The two rows here are
 * the read and write face of one layer.
 *
 * The request names a scope, never a path. The engine resolves it, so a client
 * cannot aim a hook write at another directory; that is why no path field exists
 * here and why the scope union is the only selector. Saving never runs or
 * previews a hook: this is configuration, not an execution surface. Whether the
 * host user agreed to a hook that will run is the host UI's decision; the engine
 * stores what it is given and reads the layer back.
 *
 * Both rows are unscoped by the capability table's meaning: the layer belongs to
 * a hooks scope, not to an agent or conversation runtime, and the wire carries no
 * `runtime` object and no agent id.
 */

/** Which stored configuration a request addresses. */
export type HooksScope = "user" | "project" | "project-local";

/** A shell command hook. */
export interface HooksCommandHook {
  readonly type: "command";
  /** The command line, exactly as the engine would run it. */
  readonly command: string;
  /** Kill the hook after this many milliseconds; omitted = the engine default. */
  readonly timeout?: number;
  /** Suppress the hook's output in the TUI. */
  readonly quiet?: boolean;
}

/** A prompt hook: the model decides, the engine does not run a shell. */
export interface HooksPromptHook {
  readonly type: "prompt";
  /** Prompt text sent to the model; `$ARGUMENTS` is replaced with the event JSON. */
  readonly prompt: string;
  /** Model override; omitted = the session model. */
  readonly model?: string;
  readonly timeout?: number;
  readonly quiet?: boolean;
}

export type HooksHook = HooksCommandHook | HooksPromptHook;

/**
 * One matcher entry for a tool event.
 *
 * `matcher` is a tool-name pattern (`"Bash"`, `"Edit|Write"`, `"*"` or `""` for
 * every tool). Two entries in one event may not share a matcher string, because
 * the engine runs every matching entry and the duplicate would fire the same hook
 * twice; the handler refuses such a layer instead of writing it.
 */
export interface HooksToolMatcher {
  readonly matcher: string;
  readonly hooks: readonly HooksHook[];
}

/** One matcher entry for a simple (non-tool) event; it has no matcher pattern. */
export interface HooksSimpleMatcher {
  readonly hooks: readonly HooksHook[];
}

/**
 * One stored layer.
 *
 * `disabled` disables every hook of this layer; any `true` anywhere disables. Every
 * event key is optional and an empty array is a stored "none". A prompt hook is
 * only accepted on the events the engine can evaluate one for.
 */
export interface HooksConfig {
  readonly disabled?: boolean;
  readonly PreToolUse?: readonly HooksToolMatcher[];
  readonly PostToolUse?: readonly HooksToolMatcher[];
  readonly PostToolUseFailure?: readonly HooksToolMatcher[];
  readonly PermissionRequest?: readonly HooksToolMatcher[];
  readonly UserPromptSubmit?: readonly HooksSimpleMatcher[];
  readonly Notification?: readonly HooksSimpleMatcher[];
  readonly Stop?: readonly HooksSimpleMatcher[];
  readonly SubagentStop?: readonly HooksSimpleMatcher[];
  readonly PreCompact?: readonly HooksSimpleMatcher[];
  readonly SessionStart?: readonly HooksSimpleMatcher[];
  readonly SessionEnd?: readonly HooksSimpleMatcher[];
}

export interface HooksConfigGetInput {
  /** The only selector; an out-of-range scope is refused by the handler. */
  readonly scope: HooksScope;
}

/**
 * The stored layer, or a refusal.
 *
 * `hooks` is always present, so a layer with nothing configured is
 * `success: true, hooks: {}`. A refusal carries the layer that is still stored
 * and an `error`.
 */
export interface HooksConfigGetOutput {
  readonly success: boolean;
  /** Echoes the requested scope so a refusal can name what was asked for. */
  readonly scope: string;
  readonly hooks: HooksConfig;
  readonly error?: string;
}

export interface HooksConfigSetInput {
  readonly scope: HooksScope;
  /**
   * The whole layer, not a partial update: a layer is one object in the settings
   * file, and these entries carry no per-entry identity to merge on.
   */
  readonly hooks: HooksConfig;
}

/**
 * The layer as stored after the write.
 *
 * A refused write persists nothing and answers the layer the engine still holds.
 * A write that reaches the settings manager but not the file is reported as a
 * failure with the file's content, because the file is what the next process
 * reads; a client renders this reply rather than its own cache.
 */
export interface HooksConfigSetOutput {
  readonly success: boolean;
  readonly scope: string;
  readonly hooks: HooksConfig;
  readonly error?: string;
}

/** Every row of the `hooks` domain. */
export interface HooksIo {
  readonly "hooks.configGet": {
    readonly input: HooksConfigGetInput;
    readonly output: HooksConfigGetOutput;
  };
  readonly "hooks.configSet": {
    readonly input: HooksConfigSetInput;
    readonly output: HooksConfigSetOutput;
  };
}
