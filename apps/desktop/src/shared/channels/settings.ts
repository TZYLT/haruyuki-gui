/**
 * The settings page's channels and payloads: the engine-home section, the
 * narrow verb channel with its generation push, and the display preferences.
 *
 * The renderer-facing split matters here. The engine-home section answers three
 * different questions with three different effects, and the display preferences
 * carry a closed set of values rather than a general key-value write; both are
 * decisions taken where the names are declared, not at the call site.
 */

import type {
  HomeDiscovery,
  HooksConfigScope,
  HooksLayerConfig,
  McpServerConfig,
  PassiveRecallNowReading,
  PassiveRecallPatch,
  PassiveRecallSnapshot,
  RecallCorpusSummary,
} from "@haruyuki/core";

import type { RuntimeFailureKind } from "../runtime.js";

/**
 * The three channels behind the settings page's engine-home section.
 *
 * They are split into three because they answer three different questions and
 * have three different effects: discovery reads the filesystem and changes
 * nothing, the picker opens the platform's directory chooser and changes
 * nothing, and only confirmation restarts the engine and writes the choice.
 * One "home" channel with a verb field would make it possible to send the
 * writing verb by accident from a path whose job was to look.
 *
 * The picked candidate travels from the picker to discovery in the main
 * process, not through the renderer: a payload naming an arbitrary directory
 * would let a compromised renderer offer a folder the user never chose. The
 * renderer only names a candidate when it confirms one the discovery returned.
 *
 * The names follow the bridge grammar exactly (`<channel>.<domain>.<action>`,
 * three segments after the prefix); a fourth segment would be refused by the
 * preload's shape check before the handler ran.
 */
export const HOME_SETTINGS_CHANNELS = {
  discover: "bridge:control.home.discover",
  pick: "bridge:control.home.pick",
  confirm: "bridge:control.home.confirm",
} as const;

/**
 * The settings page's production-action pair.
 *
 * One request channel carries the narrow verbs the shared page injects; the
 * reply is that action's own result, not a second envelope. The push channel is
 * the host's connection generation: the page must discard readings from before a
 * reconnect, and only this process knows when that boundary was crossed.
 *
 * The verbs are named by the page's own action set rather than by capability:
 * a renderer that sent a capability name could address the engine directly, and
 * the authorisation this process performs is about the page's session, not about
 * a wire id.
 */
export const SETTINGS_CHANNELS = {
  invoke: "bridge:control.settings.invoke",
  changed: "bridge:control.settings.changed",
} as const;

/**
 * The vector-index settings verbs.
 *
 * They ride the same settings channel and the same claim/generation fence as the
 * rest; they are listed here as their own family so the page adapter, this wire
 * and the main-process route cannot drift about which verbs exist.
 */
export const EMBEDDING_SETTINGS_ACTION_NAMES = [
  "embeddingReadConfig",
  "embeddingWriteConfig",
  "embeddingReadDevice",
  "embeddingTestDevice",
  "embeddingConnect",
  "embeddingListProfiles",
  "embeddingSelectProfile",
  "embeddingDeleteProfile",
  "embeddingPinProfile",
  // The reset pair: the preview and the confirmed call travel as one verb, and
  // the confirmation itself is the window's own modal before anything is sent.
  "embeddingResetSpace",
] as const;

/** One vector-index settings verb. */
export type EmbeddingSettingsActionName = (typeof EMBEDDING_SETTINGS_ACTION_NAMES)[number];

/**
 * The passive-recall settings verbs.
 *
 * `/recall status`, `on`, `off`, `config` and `now` are the *passive* recall
 * family: they read and write the lexical settings record a real turn consults,
 * never the vector index's switch or its build. The verbs are their own family
 * because they answer a different question from the `recall*` group above,
 * which is the vector index's lifecycle; a page that mounts both must be able to
 * name which one it means.
 *
 * They ride the same settings channel and the same claim and generation fence as
 * every other verb here.
 */
export const PASSIVE_RECALL_ACTION_NAMES = [
  "passiveRecallRead",
  "passiveRecallWrite",
  "passiveRecallNow",
] as const;

/** One passive-recall settings verb. */
export type PassiveRecallActionName = (typeof PASSIVE_RECALL_ACTION_NAMES)[number];

/**
 * The transcript-index build verb.
 *
 * `/recall build` rebuilds the lexical corpus passive recall searches. It is not
 * the vector index's build (`recallBuild`, above), and it answers the engine's
 * whole-pass summary rather than a switch state, so it is its own verb here. It
 * rides the same settings channel, claim and generation fence as every other
 * action on this channel.
 */
export const RECALL_CORPUS_ACTION_NAMES = ["recallBuildCorpus"] as const;

/** One transcript-index build verb. */
export type RecallCorpusActionName = (typeof RECALL_CORPUS_ACTION_NAMES)[number];

/**
 * The MCP-server settings verbs.
 *
 * The list belongs to one agent, and the store keys it by name with no
 * per-entry identity, so the write is the whole list and the read is the list
 * the engine holds. The reveal is a display verb, not a second read: the list
 * already carries `env` and `headers` verbatim, so asking the engine again
 * would be a second answer to a question this connection has already asked.
 *
 * They ride the same settings channel, pair and generation fence as every other
 * verb here, and a request names only the pair -- never a filesystem path,
 * because no path belongs on this surface.
 */
export const MCP_SETTINGS_ACTION_NAMES = [
  "mcpReadServers",
  "mcpSaveServers",
  "mcpRevealSecrets",
] as const;

/** One MCP-server settings verb. */
export type McpSettingsActionName = (typeof MCP_SETTINGS_ACTION_NAMES)[number];

/**
 * The hooks-configuration settings verbs.
 *
 * A hooks layer is one object inside one of the engine's three settings files,
 * and the engine owns which file that is. The request therefore names the layer
 * and never a location: a client cannot aim a hook write at a directory it does
 * not own, and there is deliberately no field here for one.
 */
export const HOOKS_SETTINGS_ACTION_NAMES = ["hooksReadConfig", "hooksSaveConfig"] as const;

/** One hooks-configuration settings verb. */
export type HooksSettingsActionName = (typeof HOOKS_SETTINGS_ACTION_NAMES)[number];

/**
 * Every verb the settings channel accepts.
 *
 * Closed on purpose: an unknown action is refused before any engine call, so a
 * typo cannot become a second, undocumented route.
 */
export const SETTINGS_ACTION_NAMES = [
  "context",
  "readProviders",
  "connectProvider",
  "disconnectProvider",
  "readModels",
  "readAgents",
  "createAgent",
  "readAllowAllNotice",
  "dismissAllowAllNotice",
  "readSession",
  "writeCwd",
  "writeToolset",
  "writePermissionMode",
  "recallRead",
  "recallSetEnabled",
  "recallBuild",
  "recallCancel",
  "hiddenList",
  "hiddenRead",
  "bindAgent",
  "readSecretNames",
  "applySecrets",
  "readExperiments",
  "setExperiment",
  "readCompactionSettings",
  "writeCompactionSettings",
  ...EMBEDDING_SETTINGS_ACTION_NAMES,
  ...PASSIVE_RECALL_ACTION_NAMES,
  ...RECALL_CORPUS_ACTION_NAMES,
  ...MCP_SETTINGS_ACTION_NAMES,
  ...HOOKS_SETTINGS_ACTION_NAMES,
] as const;

/** One accepted action name. */
export type SettingsActionName = (typeof SETTINGS_ACTION_NAMES)[number];

/** One settings request: the verb and its unread payload. */
export interface SettingsInvokeRequest {
  readonly action: SettingsActionName;
  readonly request?: unknown;
}

/** The pair a settings reading belongs to, in the page's spelling. */
export interface SettingsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * What the renderer needs before it can stamp a request.
 *
 * `scope === null` means the host has not bound a session; `generation` is the
 * host's reconnect boundary and changes whenever the connection behind the page
 * is replaced or re-established.
 */
export interface SettingsContext {
  readonly scope: SettingsScope | null;
  readonly generation: number;
}

/** Why a discovery request produced no view. */
export type HomeDiscoverFailure = "bad-request" | "read-failed";

/**
 * The current home and the candidates, or why they could not be read.
 *
 * `discovery` is the shared model both shells render, not a desktop-specific
 * projection: the standard terminal home, the picked folder and the active one
 * are classified by the same rules the editor shell uses. Nothing in this
 * payload is active; a reader must call `confirm` with one candidate path.
 */
export type HomeDiscoverReply =
  | { readonly ok: true; readonly discovery: HomeDiscovery }
  | { readonly ok: false; readonly reason: HomeDiscoverFailure; readonly detail: string };

/**
 * The native chooser's answer.
 *
 * A cancellation is a normal result rather than a failure: the user dismissed a
 * dialog, and a page that drew an error for that would be telling them they did
 * something wrong.
 */
export type HomePickReply =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly canceled: true }
  | { readonly ok: false; readonly canceled: false; readonly detail: string };

/** A confirmation: the exact candidate path the page rendered. */
export interface HomeConfirmRequest {
  /**
   * One of the `path` values discovery returned.
   *
   * The main process never resolves this against another directory and never
   * trims it: the transaction compares the string with the candidates it
   * offered, so a path typed by hand is refused as not offered.
   */
  readonly path: string;
}

/**
 * What happened to a confirmed home.
 *
 * On failure `home` is the selection that remains in force when the transaction
 * knows it, and `null` when the request failed before one was read. `restored`
 * is reported separately because "the choice was refused" and "the previous
 * engine came back" are different facts: a failed trial that could not restore
 * leaves the user with no engine, and the page has to be able to say so.
 */
export type HomeConfirmReply =
  | { readonly ok: true; readonly home: string }
  | {
      readonly ok: false;
      readonly reason:
        "refused" | "start-failed" | "save-failed" | "closed" | "bad-request" | "request-failed";
      readonly home: string | null;
      readonly detail: string;
      readonly failureKind?: RuntimeFailureKind;
      readonly refusal?: string;
      readonly restored?: "restored" | "not-needed" | "failed";
      readonly restoreDetail?: string;
    };

/**
 * The display-preference pair, read from the same table shape as the rest.
 *
 * A read and a write, because the renderer boots from the stored values and
 * then changes them; there is no third verb for "clear", since the token layer
 * owns what an absent field means.
 */
export const PREF_CHANNEL_NAMES = Object.freeze({
  prefsSave: "bridge:control.prefs.save",
  prefsState: "bridge:control.prefs.state",
} as const);

/**
 * The per-machine display preferences the renderer may change: density, theme mode
 * and contrast.
 *
 * A fixed set of values, and the channel pair below is shaped to them on purpose. A
 * general settings channel would let the renderer rewrite any preference key, which
 * is a much larger capability than the three things it needs -- which density and
 * which theme combination to paint -- and the allowlist is the place that difference
 * is decided.
 *
 * The strings are restated here even though the renderer's token layer owns them:
 * the main process needs the same values and must not carry the renderer package.
 * This list only says which values may travel; `applyFontScale` and `applyTheme`
 * remain the only functions that apply them.
 */
export const PREF_FONT_SCALE_KEY = "ui.fontScale" as const;
export const PREF_FONT_SCALES = ["s", "m", "l"] as const;
export type PrefFontScale = (typeof PREF_FONT_SCALES)[number];

/** Whether `value` is one of the three densities the transport accepts. */
export function isPrefFontScale(value: unknown): value is PrefFontScale {
  return typeof value === "string" && PREF_FONT_SCALES.some((scale) => scale === value);
}

/** The density a boot parameter names, or `null` when it names none. */
export function asPrefFontScale(value: unknown): PrefFontScale | null {
  return isPrefFontScale(value) ? value : null;
}

/**
 * The two theme keys `ui.theme.*`, and the values that may travel through them.
 *
 * Stored as two independent keys rather than as one of the four combination names:
 * the token layer's axes are mode and contrast, a file written by a build that only
 * knows one of them stays readable, and a value this build cannot honour is refused
 * per field instead of throwing the usable half away.
 */
export const PREF_THEME_MODE_KEY = "ui.theme.mode" as const;
export const PREF_THEME_CONTRAST_KEY = "ui.theme.contrast" as const;
export const PREF_THEME_PRESET_KEY = "ui.theme.preset" as const;
export const PREF_THEME_MODES = ["light", "dark"] as const;
export const PREF_THEME_CONTRASTS = ["normal", "high"] as const;
export const PREF_THEME_PRESETS = ["neutral", "warm", "snow"] as const;

/** One stored theme mode. */
export type PrefThemeMode = (typeof PREF_THEME_MODES)[number];

/** One stored contrast level. */
export type PrefThemeContrast = (typeof PREF_THEME_CONTRASTS)[number];

/** One stored tone preset. */
export type PrefThemePreset = (typeof PREF_THEME_PRESETS)[number];

/** A theme combination as the two keys remember it. */
export interface PrefTheme {
  readonly mode: PrefThemeMode;
  readonly contrast: PrefThemeContrast;
}

/** Whether `value` is one of the two theme modes the transport accepts. */
export function isPrefThemeMode(value: unknown): value is PrefThemeMode {
  return typeof value === "string" && PREF_THEME_MODES.some((mode) => mode === value);
}

/** Whether `value` is one of the two contrast levels the transport accepts. */
export function isPrefThemeContrast(value: unknown): value is PrefThemeContrast {
  return typeof value === "string" && PREF_THEME_CONTRASTS.some((level) => level === value);
}

/** Whether `value` is one of the three tone presets the transport accepts. */
export function isPrefThemePreset(value: unknown): value is PrefThemePreset {
  return typeof value === "string" && PREF_THEME_PRESETS.some((preset) => preset === value);
}

/** The theme mode a boot parameter names, or `null` when it names none. */
export function asPrefThemeMode(value: unknown): PrefThemeMode | null {
  return isPrefThemeMode(value) ? value : null;
}

/** The contrast a boot parameter names, or `null` when it names none. */
export function asPrefThemeContrast(value: unknown): PrefThemeContrast | null {
  return isPrefThemeContrast(value) ? value : null;
}

/** The tone preset a boot parameter names, or `null` when it names none. */
export function asPrefThemePreset(value: unknown): PrefThemePreset | null {
  return isPrefThemePreset(value) ? value : null;
}

/**
 * Read a theme out of an untrusted value.
 *
 * Both fields must be present and valid. A half-stored theme is reported as "none
 * stored" rather than completed with a guess: the platform's own combination is a
 * defined answer, and a mode from this file paired with a contrast from a default
 * would be a combination nobody chose.
 */
export function asPrefTheme(value: unknown): PrefTheme | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const mode = asPrefThemeMode(record["mode"]);
  const contrast = asPrefThemeContrast(record["contrast"]);

  return mode === null || contrast === null ? null : { mode, contrast };
}

/**
 * The reply to a preferences read.
 *
 * A field is absent rather than defaulted when nothing is stored: the defaults
 * belong to the token layer that decides what a medium density and a light theme
 * are, and a second copy in the main process would be a default that drifts from it.
 */
export interface RailVisibility {
  readonly leftHidden: boolean;
  readonly rightHidden: boolean;
}

export const DEFAULT_RAIL_VISIBILITY: RailVisibility = Object.freeze({
  leftHidden: false,
  rightHidden: true,
});

export function readRailVisibility(value: unknown): RailVisibility | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("leftHidden" in value) || typeof value.leftHidden !== "boolean") return null;
  if (!("rightHidden" in value) || typeof value.rightHidden !== "boolean") return null;
  return { leftHidden: value.leftHidden, rightHidden: value.rightHidden };
}

/**
 * The agent a rail preference request names, if it names one this build can use.
 *
 * Rail visibility is per agent: two agents in one engine home have two rail
 * arrangements, and a request that names no agent is the legacy global value a
 * build before the split wrote. The agent is only half of the pair -- the
 * canonical home travels beside it -- but it is read on its own because an
 * upgraded file keeps its old per-agent keys as the fallback a keyed read lands
 * on. A blank or oversized id names no agent we could have stored, so it is
 * treated the same as an absent one rather than becoming a key of its own.
 *
 * @param value any request body
 * @returns the trimmed agent id, or undefined when the request names none
 */
export function readRailAgentId(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  const agentId = (value as Record<string, unknown>)["agentId"];

  if (typeof agentId !== "string") return undefined;

  const trimmed = agentId.trim();

  return trimmed === "" || trimmed.length > 256 ? undefined : trimmed;
}

/**
 * The canonical home a rail preference request names, if it names one this build
 * can use.
 *
 * The token is the main process's opaque name for the engine home it activated.
 * It travels beside the agent id because two homes can each host an agent with
 * the same id, and a rail arrangement belongs to the pair: keying by the agent
 * alone would let one home's choice overwrite the other home's. A request from a
 * build before the home split -- or one made while no home is active yet -- names
 * none, and stays on the legacy keys.
 *
 * @param value any request body
 * @returns the trimmed home token, or undefined when the request names none
 */
export function readRailHomeToken(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  const home = (value as Record<string, unknown>)["home"];

  if (typeof home !== "string") return undefined;

  const trimmed = home.trim();

  return trimmed === "" || trimmed.length > 256 ? undefined : trimmed;
}

/**
 * The pair a rail preference request belongs to.
 *
 * Both halves are optional: an absent `home` is the legacy global value a build
 * before the home split wrote, and an absent `agentId` is the same value read
 * for a run whose agent is not chosen yet. A request that names both is keyed by
 * the pair.
 */
export interface RailPreferenceScope {
  /** The canonical home the request was made under, when one is active. */
  readonly home?: string;
  /** The agent the request was made for, when one is chosen. */
  readonly agentId?: string;
}

/**
 * Read the pair out of an untrusted rail preference request.
 *
 * @param value any request body
 * @returns the scope the request names; an absent half is left absent rather than
 *   invented, because the main process falls back to the legacy keys for it
 */
export function readRailScope(value: unknown): RailPreferenceScope {
  const home = readRailHomeToken(value);
  const agentId = readRailAgentId(value);

  return {
    ...(home === undefined ? {} : { home }),
    ...(agentId === undefined ? {} : { agentId }),
  };
}

export type PrefsStateReply =
  | {
      readonly ok: true;
      readonly fontScale?: PrefFontScale;
      readonly theme?: PrefTheme;
      readonly themePreset?: PrefThemePreset;
      readonly rails?: RailVisibility;
      readonly systemReminders?: PrefsSystemReminders;
      readonly renderMath?: PrefsRenderMath;
    }
  | { readonly ok: false; readonly code: string };

/**
 * What a preferences write carries: the whole display state, not one field.
 *
 * All axes travel together because the renderer knows its current mode, contrast,
 * tone preset and density and therefore never has a reason to send a partial state --
 * and a partial write would make "absent" ambiguous between "leave it" and "clear it",
 * which is the ambiguity that lets a file end up with one axis from one moment and
 * another from a later one. `themePreset` remains optional for older callers.
 */
export interface PrefsSaveRequest {
  readonly fontScale: PrefFontScale;
  readonly theme: PrefTheme;
  readonly themePreset?: PrefThemePreset;
}

/** The reply to a preferences write; `ok:false` is a refusal, never a silent success. */
export type PrefsSaveReply =
  | {
      readonly ok: true;
      readonly systemReminders?: PrefsSystemReminders;
      readonly renderMath?: PrefsRenderMath;
    }
  | { readonly ok: false; readonly code: string; readonly message?: string };

/**
 * Whether the window draws the engine's own system reminders.
 *
 * A preference of its own rather than a fourth display axis, for two reasons
 * worth keeping in view. The display pair is written as a whole because its two
 * halves describe one painted state; this switch has no second half to be
 * consistent with, so a write that named only it is complete. And the reminder
 * blocks are the conversation's content, not the window's appearance: a reader
 * may want reminders in one window and not another, and a value stored beside
 * the theme would suggest it belonged to the same decision.
 *
 * The engine never consults this value. It is injected into the turn before the
 * window draws anything, so the switch changes only what a reader sees; that is
 * why it lives in the shell's preferences rather than in any engine call.
 */
export interface PrefsSystemReminders {
  /** Whether reminders are drawn. */
  readonly show: boolean;
}

/** The store key the switch is persisted under. */
export const PREF_SYSTEM_REMINDERS_KEY = "systemReminders.show" as const;

/**
 * Read one reminder switch out of a stored value or a channel body.
 *
 * The same reader on the way in and the way out: a value the renderer sends and
 * a value the file already holds are held to one rule, so a reply can never
 * describe a shape a write would have refused.
 *
 * @param value an untrusted value
 * @returns the switch, or `null` when the value is not one
 */
export function readPrefSystemReminders(value: unknown): PrefsSystemReminders | null {
  if (typeof value !== "object" || value === null) return null;

  const show = (value as { readonly show?: unknown }).show;

  return typeof show === "boolean" ? { show } : null;
}

/**
 * The body a reminder write carries.
 *
 * Deliberately its own request shape rather than an optional field on
 * {@link PrefsSaveRequest}: the display pair is written together because it
 * describes one painted state, and a write that had to name the theme to change
 * a reminder would rewrite a value the page may not even watch.
 */
export interface PrefsSystemRemindersSaveRequest {
  readonly systemReminders: PrefsSystemReminders;
}

/**
 * Whether a Markdown answer's formulas are typeset.
 *
 * Its own preference, beside the reminder switch and for the same reason: it
 * describes the conversation's content rather than the window's appearance, so it
 * is not a fourth display axis and a write that names only it is complete. The
 * engine never consults it -- the text already is Markdown when it arrives -- so
 * the switch changes what a parser is allowed to do to it, and nothing else.
 */
export interface PrefsRenderMath {
  /** Whether formulas written between `$…$` or `$$…$$` are typeset. */
  readonly render: boolean;
}

/** The store key the switch is persisted under. */
export const PREF_RENDER_MATH_KEY = "renderMath.enabled" as const;

/**
 * Read one render-math switch out of a stored value or a channel body.
 *
 * The same reader on the way in and the way out: a value the renderer sends and
 * a value the file already holds are held to one rule, so a reply can never
 * describe a shape a write would have refused.
 *
 * @param value an untrusted value
 * @returns the switch, or `null` when the value is not one
 */
export function readPrefRenderMath(value: unknown): PrefsRenderMath | null {
  if (typeof value !== "object" || value === null) return null;

  const render = (value as { readonly render?: unknown }).render;

  return typeof render === "boolean" ? { render } : null;
}

/**
 * The body a render-math write carries.
 *
 * Its own request shape for the same reason the reminder body has one: a write
 * that had to name the display pair to change a parser switch would rewrite
 * values the page may not even watch.
 */
export interface PrefsRenderMathSaveRequest {
  readonly renderMath: PrefsRenderMath;
}

/**
 * Why one passive-recall verb produced no value.
 *
 * `code` is the shared action's own reason (`invalid-input`, `scope-mismatch`,
 * `refused`, ...) or the transport's, so a page branches on one vocabulary rather
 * than on this shell's spelling of it.
 */
export interface PassiveRecallRouteFailure {
  readonly code: string;
  readonly message: string;
}

/**
 * The vector index's two knobs, as the passive-recall read reports them.
 *
 * They are shown beside the ten lexical values because the terminal's
 * `/recall config` prints all twelve, and they are reported separately because
 * they are **not** passive recall's own: the lexical settings write neither accepts
 * nor returns them. `enabled` here is the index's switch, a different fact from
 * the snapshot's `enabled`.
 */
export interface PassiveRecallVectorReading {
  readonly enabled: boolean;
  /** Vector-arm weight in `0..1`; `0` means lexical only. */
  readonly weight: number;
  /** Per-arm candidate depth; both arms are always equal. */
  readonly candidateDepth: number;
}

/** The answer to a passive-recall read. */
export type PassiveRecallReadAnswer =
  | {
      readonly ok: true;
      /** The ten lexical values, read through the passive-recall read verb. */
      readonly snapshot: PassiveRecallSnapshot;
      /** The vector index's two knobs, read from the index's own config verb. */
      readonly vector: PassiveRecallVectorReading | null;
      /** Why the vector read produced nothing, when it did not. */
      readonly vectorUnavailable: string | null;
    }
  | { readonly ok: false; readonly error: PassiveRecallRouteFailure };

/** The answer to a passive-recall write: the request beside its readback. */
export type PassiveRecallWriteAnswer =
  | {
      readonly ok: true;
      /** What the caller asked for; not a statement about the stored values. */
      readonly requested: PassiveRecallPatch;
      /** The values read after the write; the only proof they moved. */
      readonly snapshot: PassiveRecallSnapshot;
      readonly vector: PassiveRecallVectorReading | null;
      readonly vectorUnavailable: string | null;
    }
  | { readonly ok: false; readonly error: PassiveRecallRouteFailure };

/** The answer to the dry-run search. */
export type PassiveRecallNowAnswer =
  | { readonly ok: true; readonly reading: PassiveRecallNowReading }
  | { readonly ok: false; readonly error: PassiveRecallRouteFailure };

/** What one passive-recall write carries, before it reaches this process. */
export interface PassiveRecallWriteRequest {
  readonly patch: PassiveRecallPatch;
}

/** What the dry-run search carries. */
export interface PassiveRecallNowRequest {
  readonly query: string;
}

/** Why one transcript-index build produced no summary. */
export interface RecallCorpusRouteFailure {
  readonly code: string;
  readonly message: string;
}

/**
 * The answer to one transcript-index build.
 *
 * A successful answer is the engine's whole-pass summary: the counts, the
 * per-conversation failures, the elapsed time and whether the budget cut the
 * pass short. A partial pass is not a failed one, so `failures` travels as
 * facts beside the counts rather than replacing them.
 */
export type RecallCorpusBuildAnswer =
  | { readonly ok: true; readonly summary: RecallCorpusSummary }
  | { readonly ok: false; readonly error: RecallCorpusRouteFailure };

/** What one transcript-index build carries, before it reaches this process. */
export interface RecallCorpusBuildRequest {
  readonly scope: SettingsScope;
  readonly generation: number;
  /** Wall-clock budget; omitted means the engine's own default (no budget). */
  readonly timeoutMs?: number;
}

/* ------------------------------------------------------------------------- */
/* MCP servers and hooks configuration                                       */
/* ------------------------------------------------------------------------- */

/**
 * One MCP list read.
 *
 * The pair and the generation are the same fence every settings verb carries;
 * the claim, when the page has one, travels beside the action in the request
 * envelope rather than in this body, exactly as it does for the rest of the
 * channel.
 */
export interface McpReadServersRequest {
  readonly scope: SettingsScope;
  readonly generation: number;
}

/**
 * One whole-list save.
 *
 * The list is sent complete because the store has no per-entry identity to
 * merge on. It carries `env` and `headers` exactly as they were read: masking is
 * the page's display rule, and a masked value returned here would overwrite a
 * stored secret the reader never touched.
 */
export interface McpSaveServersRequest {
  readonly scope: SettingsScope;
  readonly generation: number;
  readonly servers: readonly McpServerConfig[];
}

/**
 * One reveal of a stored server's secret values.
 *
 * This asks the connection for the values its own read already carried, so it
 * costs no engine call. `server` is the stored name, which is the list's only
 * identity.
 */
export interface McpRevealSecretsRequest {
  readonly scope: SettingsScope;
  readonly generation: number;
  readonly server: string;
}

/**
 * One secret pair as a reveal answers it.
 *
 * The value is the stored one, untouched: it is the value the read carried, and
 * hiding it is a decision the surface makes while drawing.
 */
export interface SettingsRevealedSecret {
  /** The environment variable or header name. */
  readonly key: string;
  /** The stored value, exactly as the engine answered it. */
  readonly value: string;
}

/**
 * One hooks-layer read.
 *
 * `layer` is the only selector this surface has: the engine resolves the file
 * from its own home and its own working directory, so the request names which
 * settings layer, never where it lives. There is no path field, by design.
 */
export interface HooksReadConfigRequest {
  readonly scope: SettingsScope;
  readonly generation: number;
  readonly layer: HooksConfigScope;
}

/**
 * One whole-layer save.
 *
 * The layer is replaced whole, and the request names it by scope for the same
 * reason the read does: a client cannot choose a file, only one of the engine's
 * three layers.
 */
export interface HooksSaveConfigRequest {
  readonly scope: SettingsScope;
  readonly generation: number;
  readonly layer: HooksConfigScope;
  readonly hooks: HooksLayerConfig;
}
