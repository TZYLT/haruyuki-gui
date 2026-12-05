/**
 * The hooks configuration rows as compile-time tripwires.
 *
 * Same contract as the other domain tripwires: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read by
 * `tsc`, and its only job is to fail the build when the shape of a hooks row, the
 * scope union, or the stored layer changes.
 *
 * The request never carries a path: the scope enum is the only selector, and the
 * engine resolves the layer itself. That property is asserted here, so a future
 * field added to the request has to be argued for instead of slipping in.
 *
 * To see it fail: add `path` to `HooksConfigGetInput` and run the package
 * typecheck; remove it and the typecheck is green again.
 */

import type {
  HooksCommandHook,
  HooksConfig,
  HooksConfigGetInput,
  HooksConfigGetOutput,
  HooksConfigSetInput,
  HooksConfigSetOutput,
  HooksHook,
  HooksIo,
  HooksPromptHook,
  HooksScope,
  HooksSimpleMatcher,
  HooksToolMatcher,
} from "../hooks.js";
import type { CapabilityInput, CapabilityOutput } from "../types.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** The three layers are the engine's, not a client-side simplification. */
type ScopeMembers = Expect<Equal<HooksScope, "project" | "project-local" | "user">>;

/** The read names its scope and nothing else - in particular, no path. */
type GetInputKeys = Expect<Equal<keyof HooksConfigGetInput, "scope">>;

/** The write names its scope and the whole layer. */
type SetInputKeys = Expect<Equal<keyof HooksConfigSetInput, "hooks" | "scope">>;

/** Every reply field, including the refusal's `error` and the echoed scope. */
type GetReplyKeys = Expect<
  Equal<keyof HooksConfigGetOutput, "error" | "hooks" | "scope" | "success">
>;

type SetReplyKeys = Expect<
  Equal<keyof HooksConfigSetOutput, "error" | "hooks" | "scope" | "success">
>;

/** The layer is always present, so an empty layer is `{}` rather than missing. */
type LayerAlwaysPresent = Expect<Equal<HooksConfigGetOutput["hooks"], HooksConfig>>;

/** The scope echo is the engine's reply string, not the narrower request union. */
type ScopeEchoIsString = Expect<Equal<HooksConfigGetOutput["scope"], string>>;

/** Two hook kinds exist besides the shell one; both are stored the same way. */
type HookKinds = Expect<Equal<HooksHook["type"], "command" | "prompt">>;

type CommandKeys = Expect<Equal<keyof HooksCommandHook, "command" | "quiet" | "timeout" | "type">>;

type PromptKeys = Expect<
  Equal<keyof HooksPromptHook, "model" | "prompt" | "quiet" | "timeout" | "type">
>;

/** A tool event matches on a pattern; a simple event has no matcher field. */
type ToolMatcherKeys = Expect<Equal<keyof HooksToolMatcher, "hooks" | "matcher">>;

type SimpleMatcherKeys = Expect<Equal<keyof HooksSimpleMatcher, "hooks">>;

/** Every stored layer field, spelled out: one switch plus the eleven events. */
type ConfigKeys = Expect<
  Equal<
    keyof HooksConfig,
    | "disabled"
    | "Notification"
    | "PermissionRequest"
    | "PostToolUse"
    | "PostToolUseFailure"
    | "PreCompact"
    | "PreToolUse"
    | "SessionEnd"
    | "SessionStart"
    | "Stop"
    | "SubagentStop"
    | "UserPromptSubmit"
  >
>;

/** A stored layer is not a request: nothing in it is a path either. */
type LayerHasNoPath = Expect<Equal<Extract<keyof HooksConfig, "path">, never>>;

/** The typed rows are keyed by the capability names the table registers. */
type RowKeyed = Expect<Equal<keyof HooksIo, "hooks.configGet" | "hooks.configSet">>;

type GetRowShape = Expect<Equal<keyof HooksIo["hooks.configGet"], "input" | "output">>;

type SetRowShape = Expect<Equal<keyof HooksIo["hooks.configSet"], "input" | "output">>;

/** The package's typed aliases resolve the hooks rows, not a placeholder. */
type GetInputIsPublic = Expect<Equal<CapabilityInput<"hooks.configGet">, HooksConfigGetInput>>;

type SetOutputIsPublic = Expect<Equal<CapabilityOutput<"hooks.configSet">, HooksConfigSetOutput>>;

export type HooksIoContractTripwire =
  | ScopeMembers
  | GetInputKeys
  | SetInputKeys
  | GetReplyKeys
  | SetReplyKeys
  | LayerAlwaysPresent
  | ScopeEchoIsString
  | HookKinds
  | CommandKeys
  | PromptKeys
  | ToolMatcherKeys
  | SimpleMatcherKeys
  | ConfigKeys
  | LayerHasNoPath
  | RowKeyed
  | GetRowShape
  | SetRowShape
  | GetInputIsPublic
  | SetOutputIsPublic;
