/**
 * The three stored hooks layers: the read a settings surface starts from and the
 * whole-layer write it saves.
 *
 * ## The scope is the only selector; no path exists on this surface
 *
 * A hooks layer is one object inside a settings file, and the engine owns the
 * three files (the harness home's settings, the project's, and the project-local
 * one). The request says *which* layer, never *where*: the engine resolves the
 * file from its own home and its own working directory, so a client cannot aim a
 * hook write at a directory it does not own. That is why the scope union below
 * is the only thing a caller can name, why nothing in the request or in the
 * types below is a filesystem path, and why this module never builds one. The
 * failure vocabulary follows the same rule: an `unwritable` answer carries the
 * engine's own class of filesystem failure, and the engine's sentence -- which
 * can embed the resolved file path -- is deliberately dropped rather than
 * repeated.
 *
 * ## Saving is configuration, and running is somebody else's decision
 *
 * These two capabilities store what they are given. They never execute, test or
 * preview a hook, and whether the host user agreed to a hook that will run later
 * is the host UI's decision, not a fact either call observes. The module keeps
 * that structural rather than documentary: its only imports are types, so there
 * is no executor, no process spawn and no shell to reach from here. A test reads
 * the module's own import statements and fails if a runtime import appears.
 *
 * ## A write answers the layer the engine read back
 *
 * The engine writes the layer, persists it and answers the layer it now holds --
 * read from the store, not the request echoed back. This module returns that
 * answer, so a surface renders what the store says instead of what it asked for.
 * A refused write persists nothing and answers the layer that is still stored,
 * which is why a refusal carries it beside the classified reason. A reply that
 * cannot be read is `malformed-reply`: no layer is assumed.
 *
 * ## Strictness: a layer this build does not know is not a layer it passes on
 *
 * An unknown event key, an unknown hook type, a matcher on a lifecycle event or
 * a field of the wrong type is a malformed reply, not a value to forward. A
 * client that passed one through would render -- and then save -- a layer whose
 * meaning it cannot state, and a save would replace the stored layer with the
 * lossy reading. The same walk validates a caller's layer before it is sent, so
 * a shape the engine would refuse costs no round trip.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors";
import type { CommandRequest, CommandResult } from "./types";

/* ------------------------------------------------------------------------- */
/* Capabilities and vocabulary                                               */
/* ------------------------------------------------------------------------- */

/** The two capability names this module sends, for tests and route tables. */
export const HOOKS_CONFIG_CAPABILITIES = {
  /** Read one stored layer. */
  read: "hooks.configGet",
  /** Replace one stored layer and answer the layer as stored. */
  write: "hooks.configSet",
} as const satisfies Readonly<Record<string, CapabilityName>>;

/** The three stored layers, from broadest to narrowest. */
export const HOOKS_CONFIG_SCOPES = ["user", "project", "project-local"] as const;

/** One stored layer's scope; the only selector this surface has. */
export type HooksConfigScope = (typeof HOOKS_CONFIG_SCOPES)[number];

/** The four events whose entries carry a tool-name matcher. */
export const HOOKS_TOOL_EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
] as const;

/** The seven lifecycle events whose entries carry no matcher. */
export const HOOKS_SIMPLE_EVENTS = [
  "UserPromptSubmit",
  "Notification",
  "Stop",
  "SubagentStop",
  "PreCompact",
  "SessionStart",
  "SessionEnd",
] as const;

/** Every event key a stored layer may hold. */
export const HOOKS_EVENT_KEYS = [...HOOKS_TOOL_EVENTS, ...HOOKS_SIMPLE_EVENTS] as const;

/** One event key a stored layer may hold. */
export type HooksEventKey = (typeof HOOKS_EVENT_KEYS)[number];

const TOOL_EVENT_SET: ReadonlySet<string> = new Set<string>(HOOKS_TOOL_EVENTS);
const SIMPLE_EVENT_SET: ReadonlySet<string> = new Set<string>(HOOKS_SIMPLE_EVENTS);
const SCOPE_SET: ReadonlySet<string> = new Set<string>(HOOKS_CONFIG_SCOPES);

/* ------------------------------------------------------------------------- */
/* The stored shapes, as the contract declares them                          */
/* ------------------------------------------------------------------------- */

/** A shell command hook. */
export interface HooksCommandHookConfig {
  readonly type: "command";
  /** The command line, exactly as the engine would run it. */
  readonly command: string;
  /** Kill the hook after this many milliseconds; omitted = engine default. */
  readonly timeout?: number;
  /** Suppress the hook's output in the TUI. */
  readonly quiet?: boolean;
}

/** A prompt hook: the model decides, the engine runs no shell. */
export interface HooksPromptHookConfig {
  readonly type: "prompt";
  /** Prompt text sent to the model; `$ARGUMENTS` is replaced with the event. */
  readonly prompt: string;
  /** Model override; omitted = the session model. */
  readonly model?: string;
  readonly timeout?: number;
  readonly quiet?: boolean;
}

/** One stored hook. */
export type HooksHookConfig = HooksCommandHookConfig | HooksPromptHookConfig;

/**
 * A hook with its `readonly` markers removed, so the decoder can state one field
 * at a time.
 *
 * The decoder names the required field in the literal that carries the hook's
 * `type` and applies the optional fields afterwards. A spread in that literal is
 * the shape the frame gate cannot read: a literal `type` beside a spread looks
 * like a frame envelope whose channel is unknown, while a hook type is not a
 * frame type at all. Emitting `timeout: undefined` in the literal instead would
 * change the decoded shape, because a field the wire omitted must stay absent.
 * The mapped type keeps this description derived from {@link HooksHookConfig}
 * rather than a hand-written second copy of it.
 */
type MutableHook<H> = { -readonly [K in keyof H]: H[K] };

/** One matcher entry for a tool event. */
export interface HooksToolMatcherConfig {
  /** A tool-name pattern; the empty string matches every tool. */
  readonly matcher: string;
  readonly hooks: readonly HooksHookConfig[];
}

/** One entry for a lifecycle event; it has no matcher pattern. */
export interface HooksSimpleMatcherConfig {
  readonly hooks: readonly HooksHookConfig[];
}

/**
 * One whole stored layer.
 *
 * Every event key is optional and an empty array is a stored "none"; `disabled`
 * disables every hook of this layer.
 */
export interface HooksLayerConfig {
  readonly disabled?: boolean;
  readonly PreToolUse?: readonly HooksToolMatcherConfig[];
  readonly PostToolUse?: readonly HooksToolMatcherConfig[];
  readonly PostToolUseFailure?: readonly HooksToolMatcherConfig[];
  readonly PermissionRequest?: readonly HooksToolMatcherConfig[];
  readonly UserPromptSubmit?: readonly HooksSimpleMatcherConfig[];
  readonly Notification?: readonly HooksSimpleMatcherConfig[];
  readonly Stop?: readonly HooksSimpleMatcherConfig[];
  readonly SubagentStop?: readonly HooksSimpleMatcherConfig[];
  readonly PreCompact?: readonly HooksSimpleMatcherConfig[];
  readonly SessionStart?: readonly HooksSimpleMatcherConfig[];
  readonly SessionEnd?: readonly HooksSimpleMatcherConfig[];
}

/* ------------------------------------------------------------------------- */
/* Port and results                                                          */
/* ------------------------------------------------------------------------- */

/** What these actions need from the channel: the send path and nothing else. */
export interface HooksConfigPort {
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/**
 * Which filesystem class the engine's own `unwritable` answer named.
 *
 * The four are the engine's classification, not this build's guess: a permission
 * denial, a read-only flag or mount, a path that cannot be used, and anything it
 * could not classify.
 */
export type HooksLayerFailureReason = "permission" | "read-only" | "path" | "unknown";

/**
 * Why one hooks operation produced nothing.
 *
 * The first five mirror the engine's own refusal tokens, so a caller can branch
 * on what the engine said without parsing a sentence. The rest are this
 * module's: a caller value refused before sending, a reply this build cannot
 * read, and a transport fact.
 */
export type HooksConfigFailureCode =
  | "invalid-scope"
  | "invalid-request"
  | "invalid-config"
  | "unavailable"
  | "unwritable"
  | "invalid-input"
  | "malformed-reply"
  | "refused"
  | "command-failed";

/** One failed operation, in this module's vocabulary. */
export interface HooksConfigFailure {
  readonly code: HooksConfigFailureCode;
  /**
   * One English sentence written by this module. The engine's own sentence is
   * never copied here: it can embed the resolved layer path, and no path belongs
   * on this surface.
   */
  readonly detail: string;
  /** Only for `unwritable`; `null` for every other code. */
  readonly reason: HooksLayerFailureReason | null;
  /** The client code behind a transport failure; `null` otherwise. */
  readonly clientCode: EngineClientErrorCode | null;
}

/**
 * The outcome of one verb.
 *
 * `stored` carries the layer the reply stated even when the operation failed:
 * a refusal answers the layer the engine still holds, and a surface that
 * reported the failure while hiding that layer would leave the reader guessing
 * what is actually configured. It is `null` only when no readable layer came
 * back at all.
 */
export type HooksConfigResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: HooksConfigFailure;
      readonly stored: HooksLayerConfig | null;
    };

/** A decode either produced a value or names the field it could not read. */
export type HooksConfigDecoded<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly field: string };

/* ------------------------------------------------------------------------- */
/* Small readers                                                             */
/* ------------------------------------------------------------------------- */

/** A plain object, or `null`. Local so the client barrel cannot grow a cycle. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A positive, safe-integer timeout, or `undefined` when the field is absent. */
function readTimeout(value: unknown, where: string): HooksConfigDecoded<number | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return { ok: false, field: `${where}.timeout` };
  }
  return { ok: true, value };
}

/** A boolean flag, or `undefined` when the field is absent. */
function readFlag(value: unknown, where: string): HooksConfigDecoded<boolean | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "boolean") return { ok: false, field: where };
  return { ok: true, value };
}

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Read one hook.
 *
 * `type` chooses the required field: a command hook needs a non-empty command, a
 * prompt hook a non-empty prompt. A hook type this build does not know is a
 * malformed reply rather than a value to forward -- an editor cannot render it
 * and a save would drop it. Fields the contract does not declare for a type
 * (`model` on a command hook, say) are ignored, the same way an unknown field of
 * a server entry is.
 *
 * @param value one entry of a matcher's `hooks` array
 * @param where the entry's position, for the failure
 * @returns the hook, or the field that could not be read
 */
function decodeHook(value: unknown, where: string): HooksConfigDecoded<HooksHookConfig> {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: where };

  const quiet = readFlag(record["quiet"], `${where}.quiet`);
  if (!quiet.ok) return quiet;

  const timeout = readTimeout(record["timeout"], where);
  if (!timeout.ok) return timeout;

  const type = record["type"];

  if (type === "command") {
    const command = record["command"];
    if (typeof command !== "string" || command === "") {
      return { ok: false, field: `${where}.command` };
    }
    const hook: MutableHook<HooksCommandHookConfig> = { type: "command", command };
    if (timeout.value !== undefined) hook.timeout = timeout.value;
    if (quiet.value !== undefined) hook.quiet = quiet.value;
    return { ok: true, value: hook };
  }

  if (type === "prompt") {
    const prompt = record["prompt"];
    if (typeof prompt !== "string" || prompt === "") {
      return { ok: false, field: `${where}.prompt` };
    }
    const model = record["model"];
    if (model !== undefined && typeof model !== "string") {
      return { ok: false, field: `${where}.model` };
    }
    const hook: MutableHook<HooksPromptHookConfig> = { type: "prompt", prompt };
    if (model !== undefined) hook.model = model;
    if (timeout.value !== undefined) hook.timeout = timeout.value;
    if (quiet.value !== undefined) hook.quiet = quiet.value;
    return { ok: true, value: hook };
  }

  return { ok: false, field: `${where}.type` };
}

/** Read one matcher entry's `hooks` array. */
function decodeHooks(
  value: unknown,
  where: string,
): HooksConfigDecoded<readonly HooksHookConfig[]> {
  if (!Array.isArray(value)) return { ok: false, field: `${where}.hooks` };

  const rows = value as readonly unknown[];
  const hooks: HooksHookConfig[] = [];

  for (let index = 0; index < rows.length; index += 1) {
    const decoded = decodeHook(rows[index], `${where}.hooks[${index}]`);
    if (!decoded.ok) return decoded;
    hooks.push(decoded.value);
  }

  return { ok: true, value: hooks };
}

/** Read one tool-event entry: a matcher string and its hooks. */
function decodeToolMatcher(
  value: unknown,
  where: string,
): HooksConfigDecoded<HooksToolMatcherConfig> {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: where };

  const matcher = record["matcher"];
  if (typeof matcher !== "string") return { ok: false, field: `${where}.matcher` };

  const hooks = decodeHooks(record["hooks"], where);
  if (!hooks.ok) return hooks;

  return { ok: true, value: { matcher, hooks: hooks.value } };
}

/** Read one lifecycle-event entry: hooks only, and no matcher. */
function decodeSimpleMatcher(
  value: unknown,
  where: string,
): HooksConfigDecoded<HooksSimpleMatcherConfig> {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: where };

  // A lifecycle event has no tool to match, so a matcher here is a shape this
  // build cannot represent (and the engine refuses to store one).
  if (record["matcher"] !== undefined) return { ok: false, field: `${where}.matcher` };

  const hooks = decodeHooks(record["hooks"], where);
  if (!hooks.ok) return hooks;

  return { ok: true, value: { hooks: hooks.value } };
}

/**
 * Walk a whole layer.
 *
 * @param value the layer to read
 * @param duplicates whether a repeated matcher inside one tool event is refused
 * @returns the layer, or the field that could not be read
 */
function walkLayer(
  value: unknown,
  duplicates: "allow" | "refuse",
): HooksConfigDecoded<HooksLayerConfig> {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: "hooks" };

  const layer: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(record)) {
    if (key === "disabled") {
      if (typeof entry !== "boolean") return { ok: false, field: "hooks.disabled" };
      layer["disabled"] = entry;
      continue;
    }

    if (TOOL_EVENT_SET.has(key)) {
      if (!Array.isArray(entry)) return { ok: false, field: `hooks.${key}` };

      const rows = entry as readonly unknown[];
      const matchers: HooksToolMatcherConfig[] = [];
      const seen = new Set<string>();

      for (let index = 0; index < rows.length; index += 1) {
        const decoded = decodeToolMatcher(rows[index], `hooks.${key}[${index}]`);
        if (!decoded.ok) return decoded;

        // Two entries with the same pattern would both run, so the engine refuses
        // to store the layer. A caller's list is refused for the same reason; a
        // stored one is still readable, because a hand-edited file can hold it.
        if (duplicates === "refuse" && seen.has(decoded.value.matcher)) {
          return { ok: false, field: `hooks.${key}[${index}].matcher` };
        }

        seen.add(decoded.value.matcher);
        matchers.push(decoded.value);
      }

      layer[key] = matchers;
      continue;
    }

    if (SIMPLE_EVENT_SET.has(key)) {
      if (!Array.isArray(entry)) return { ok: false, field: `hooks.${key}` };

      const rows = entry as readonly unknown[];
      const matchers: HooksSimpleMatcherConfig[] = [];

      for (let index = 0; index < rows.length; index += 1) {
        const decoded = decodeSimpleMatcher(rows[index], `hooks.${key}[${index}]`);
        if (!decoded.ok) return decoded;
        matchers.push(decoded.value);
      }

      layer[key] = matchers;
      continue;
    }

    // An event key this build does not know cannot be rendered or saved back
    // without losing it, so it is refused instead of dropped.
    return { ok: false, field: `hooks.${key}` };
  }

  return { ok: true, value: layer as HooksLayerConfig };
}

/**
 * Read one stored layer.
 *
 * @param value the reply's `hooks` member, or a caller's layer
 * @returns the layer, or the field that could not be read
 */
export function decodeHooksLayer(value: unknown): HooksConfigDecoded<HooksLayerConfig> {
  return walkLayer(value, "allow");
}

/**
 * Validate a caller's layer before it is sent.
 *
 * The walk is the decoder's own, with the engine's duplicate-matcher rule added:
 * two entries with the same pattern inside one tool event would both run, and
 * the engine refuses to store such a layer, so the request is refused here
 * without spending a round trip. Nothing in this check reads or writes a file.
 *
 * @param value the layer the caller wants stored
 * @returns the exact layer that would be sent, or why it will not be sent
 */
export function readHooksLayerConfig(value: unknown): HooksConfigDecoded<HooksLayerConfig> {
  return walkLayer(value, "refuse");
}

/* ------------------------------------------------------------------------- */
/* Refusal classification                                                    */
/* ------------------------------------------------------------------------- */

/** The engine's refusal tokens, mapped onto this module's codes. */
const REFUSAL_TOKENS: ReadonlyMap<string, HooksConfigFailureCode> = new Map<
  string,
  HooksConfigFailureCode
>([
  ["invalid_hooks_scope", "invalid-scope"],
  ["invalid_hooks_request", "invalid-request"],
  ["invalid_hooks_config", "invalid-config"],
  ["hooks_config_unavailable", "unavailable"],
  ["hooks_config_unwritable", "unwritable"],
]);

/** The four classes the engine names inside an `unwritable` sentence. */
const LAYER_REASONS = ["permission", "read-only", "path", "unknown"] as const;

/** Read the filesystem class out of an `unwritable` sentence. */
function readLayerReason(text: string): HooksLayerFailureReason {
  for (const reason of LAYER_REASONS) {
    if (text.includes(`(${reason})`)) return reason;
  }
  return "unknown";
}

/**
 * Classify a refusal sentence.
 *
 * The engine states its refusal family in the sentence's leading token, so the
 * token is the branch and the rest of the sentence -- which can quote a resolved
 * path -- is not kept. An unrecognised sentence is still a refusal; it simply
 * has no finer class.
 *
 * @param text the engine's `error` member, when it sent one
 * @returns the code and, for `unwritable`, the classified filesystem reason
 */
function classifyRefusal(text: string | null): {
  readonly code: HooksConfigFailureCode;
  readonly reason: HooksLayerFailureReason | null;
} {
  if (text === null) return { code: "refused", reason: null };

  const token = text.split(":", 1)[0]?.trim() ?? "";
  const code = REFUSAL_TOKENS.get(token) ?? "refused";

  return { code, reason: code === "unwritable" ? readLayerReason(text) : null };
}

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The sentence for one failure code.
 *
 * They are fixed: a refusal's engine text can quote the layer's path, so it is
 * classified and then dropped instead of being repeated to a surface.
 *
 * @param code the classified failure
 * @param reason the classified filesystem reason, for `unwritable`
 * @returns the sentence this module owns
 */
function fixedDetail(code: HooksConfigFailureCode, reason: HooksLayerFailureReason | null): string {
  switch (code) {
    case "invalid-scope":
      return "the hooks scope must be user, project or project-local";
    case "invalid-request":
      return "the engine refused the hooks request";
    case "invalid-config":
      return "the engine refused this hooks layer as invalid";
    case "unavailable":
      return "the hooks configuration is not available on this engine";
    case "unwritable":
      return `the hooks layer is not writable (${reason ?? "unknown"})`;
    case "invalid-input":
      return "the hooks layer is not one this build can send; nothing was sent";
    case "malformed-reply":
      return "the engine's hooks configuration answer could not be read";
    case "refused":
      return "the engine refused the hooks request without a reason";
    case "command-failed":
      return "the hooks request could not be answered";
  }
}

/** One failure this module constructs. */
function failure(
  code: HooksConfigFailureCode,
  clientCode: EngineClientErrorCode | null = null,
  reason: HooksLayerFailureReason | null = null,
): HooksConfigFailure {
  return { code, detail: fixedDetail(code, reason), reason, clientCode };
}

/* ------------------------------------------------------------------------- */
/* The send path                                                             */
/* ------------------------------------------------------------------------- */

/** One send outcome, before it becomes an action's answer. */
type SendOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: HooksConfigFailure };

/** Send one request and classify its failure. */
async function send(port: HooksConfigPort, request: CommandRequest): Promise<SendOutcome> {
  let result: CommandResult;
  try {
    result = await port.send(request);
  } catch {
    return { ok: false, error: failure("command-failed") };
  }

  if (result.ok) return { ok: true, data: result.data };

  const { code } = result.error;

  if (code === "REJECTED") {
    // The engine refused the command itself. A sentence it wrote is classified
    // like a payload refusal, so both refusal paths answer the same vocabulary.
    const text = result.error.engineText ?? result.error.detail;
    const classified = classifyRefusal(text);
    return { ok: false, error: failure(classified.code, code, classified.reason) };
  }

  return { ok: false, error: failure("command-failed", code) };
}

/**
 * Read one layer reply.
 *
 * The echoed scope is checked before anything else is believed: a reply about a
 * different layer than the one asked for is a malformed answer, not this
 * layer's contents. The verdict comes next, because "the engine refused" is not
 * "this layer is empty"; a refusal answers the layer still stored, so that layer
 * is decoded and returned with the refusal.
 *
 * A reply that reached this function through a shell's command layer has already
 * lost the verdict: the transport answers an unsuccessful frame as a classified
 * failure and forwards only the payload of a successful correlated answer, so
 * `scope` and `hooks` with no `success` member is the ordinary shape. The
 * removed flag therefore decides one thing -- an answer arrived. An explicit
 * `false`, or a non-empty `error` sentence with no flag, is a refusal whose
 * sentence is classified (and kept off the surface, since it can quote a path);
 * a non-boolean verdict is unreadable.
 *
 * Whatever the arm, `hooks` is still required. In particular a save receipt
 * without a readable layer is never a success.
 *
 * @param data the reply body
 * @param scope the layer the request asked for
 * @returns the layer the engine reported, or the refusal with that layer
 */
function decodeReply(data: unknown, scope: HooksConfigScope): HooksConfigResult<HooksLayerConfig> {
  const malformed = (): HooksConfigResult<HooksLayerConfig> => ({
    ok: false,
    error: failure("malformed-reply"),
    stored: null,
  });

  const record = asRecord(data);
  if (record === null) return malformed();

  const success = record["success"];
  if (success !== undefined && typeof success !== "boolean") return malformed();

  const echoed = record["scope"];
  if (typeof echoed !== "string" || echoed !== scope) return malformed();

  const text =
    typeof record["error"] === "string" && record["error"] !== "" ? record["error"] : null;
  const decoded = decodeHooksLayer(record["hooks"]);

  if (success === false || (success === undefined && text !== null)) {
    // A refusal answers the layer still stored; when the reply carried no
    // readable layer the refusal stands on its own and `stored` stays null.
    const classified = classifyRefusal(text);
    return {
      ok: false,
      error: failure(classified.code, null, classified.reason),
      stored: decoded.ok ? decoded.value : null,
    };
  }

  if (!decoded.ok) return malformed();

  return { ok: true, value: decoded.value };
}

/* ------------------------------------------------------------------------- */
/* Actions                                                                   */
/* ------------------------------------------------------------------------- */

/** The verbs a settings surface injects. Every method resolves. */
export interface HooksConfigActions {
  /** Read one stored layer. Never rejects. */
  readonly read: (scope: HooksConfigScope) => Promise<HooksConfigResult<HooksLayerConfig>>;
  /**
   * Replace one whole layer.
   *
   * The engine validates the layer, writes it, persists it and answers the layer
   * it read back; that answer is the value here. No hook is executed, tested or
   * previewed by either call. Never rejects.
   */
  readonly write: (
    scope: HooksConfigScope,
    config: HooksLayerConfig,
  ) => Promise<HooksConfigResult<HooksLayerConfig>>;
}

/**
 * Decide whether `scope` is one of the three layers.
 *
 * The union already says so at compile time; this check exists because a scope
 * can arrive as data from a form or a route. An out-of-range scope is refused
 * here, before any request: the engine would refuse it too, and the local answer
 * cannot be mistaken for a statement about a stored layer.
 *
 * @param value the candidate scope
 * @returns `true` when it names one of the three layers
 */
export function isHooksConfigScope(value: unknown): value is HooksConfigScope {
  return typeof value === "string" && SCOPE_SET.has(value);
}

/**
 * Build the two actions over one channel.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no layer is cached and no request is retried.
 *
 * @param port the channel (or a shell adapter)
 * @returns the layer read and the whole-layer write
 */
export function createHooksConfig(port: HooksConfigPort): HooksConfigActions {
  return {
    async read(scope) {
      if (!isHooksConfigScope(scope)) {
        return { ok: false, error: failure("invalid-scope"), stored: null };
      }

      const outcome = await send(port, {
        capability: HOOKS_CONFIG_CAPABILITIES.read,
        body: { scope } satisfies CapabilityInput<"hooks.configGet">,
      });
      if (!outcome.ok) return { ok: false, error: outcome.error, stored: null };

      return decodeReply(outcome.data, scope);
    },

    async write(scope, config) {
      if (!isHooksConfigScope(scope)) {
        return { ok: false, error: failure("invalid-scope"), stored: null };
      }

      const typed = readHooksLayerConfig(config);
      if (!typed.ok) {
        return { ok: false, error: failure("invalid-input"), stored: null };
      }

      const outcome = await send(port, {
        capability: HOOKS_CONFIG_CAPABILITIES.write,
        body: { scope, hooks: typed.value } satisfies CapabilityInput<"hooks.configSet">,
      });
      if (!outcome.ok) return { ok: false, error: outcome.error, stored: null };

      return decodeReply(outcome.data, scope);
    },
  };
}
