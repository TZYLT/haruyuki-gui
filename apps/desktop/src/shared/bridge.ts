/**
 * The preload bridge: the three members the renderer can see, and the channel
 * names it may use them with.
 *
 * This module is the shape half of the bridge contract. The
 * Electron half is `index.ts`, and nothing here imports `electron`, for two
 * reasons: a sandboxed preload can only `require` a handful of modules, so a
 * dependency-free module is the only kind that survives bundling; and a bridge
 * that can be built over a fake `ipcRenderer` is a bridge whose deny path can be
 * tested without launching a browser process at all.
 *
 * Why the surface is three members and no more: `window.haruyuki` is the entire
 * host capability a compromised renderer would gain. Every extra member is a new
 * hole, and the obvious "helpful" additions are the worst ones -- `ipcRenderer`
 * is an open RPC, `process` leaks versions and environment, `Buffer` is a
 * stepping stone to native memory. D3 adds channel names to the allowlist; it
 * does not add members.
 */

import type { HomeDiscovery, UsageAggregateState } from "@haruyuki/core";
import type { Block } from "@haruyuki/protocol";

import type { RuntimeFailureKind } from "./runtime.js";
import { RUNTIME_CHANNELS } from "./runtime-channels.js";

/**
 * The prefix every channel name starts with (route doc section 3.4).
 *
 * A channel is `<prefix><channel>.<domain>.<action>`, e.g.
 * `bridge:control.app.ping`. The prefix is what keeps a host channel from being
 * confused with an engine frame type or a plain string in a handler table.
 */
const CHANNEL_PREFIX = "bridge:";

/**
 * The shape of one name segment after the prefix.
 *
 * Lowercase kebab only. The grammar is deliberately narrower than "any run
 * without a dot": names are compared against the allowlist as exact strings, so
 * a segment that differs only by case or by an underscore would be a second
 * spelling of a channel that nobody remembers to add to the list.
 */
const SEGMENT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The three channels of the render bridge, prefixed.
 *
 * Frozen, and frozen in the frame corpus too: `packages/core`'s
 * fixture parser accepts exactly `control`, `stream` and `bulk` as a frame's
 * `ch`. Two spellings of the same three channels would be a naming split the
 * allowlist could not see.
 */
export const BRIDGE_CHANNELS = {
  control: "bridge:control",
  stream: "bridge:stream",
  bulk: "bridge:bulk",
} as const;

/** A prefixed channel name, e.g. `bridge:control`. */
export type BridgeChannel = (typeof BRIDGE_CHANNELS)[keyof typeof BRIDGE_CHANNELS];

/** A short channel id: the keys of {@link BRIDGE_CHANNELS}, without the prefix. */
export type BridgeChannelName = keyof typeof BRIDGE_CHANNELS;

/**
 * The global the bridge is exposed under, so the renderer calls
 * `window.haruyuki.invoke(...)` (requirement doc 23 section 4.2).
 *
 * Frozen with the three members. A renamed global is a breaking change for every
 * renderer module at once, and the break is a `undefined is not an object` deep
 * inside a component rather than anything that names the bridge.
 */
export const BRIDGE_GLOBAL_NAME = "haruyuki" as const;

/**
/**
 * The three diagnostics commands D4 adds to the control channel.
 *
 * They are named here so the allowlist and `main/diagnostics/ipc.ts` cannot
 * drift into two spellings of one channel. They are still ordinary entries in
 * the allowlist below: naming a constant is not a permission of its own.
 */
export const DIAGNOSTICS_CHANNELS = {
  export: "bridge:control.diagnostics.export",
  relaunch: "bridge:control.diagnostics.relaunch",
  quit: "bridge:control.diagnostics.quit",
} as const;

/**
 * The about window's three channels: check for an update, read the read-only
 * facts, open one of the three legal documents shipped in the package.
 *
 * Named here, next to the rest, because the allowlist below is the one list the
 * preload compares against. `update.check` has a registrar already; the two
 * `about.*` names are allowed ahead of their handlers so the allowlist is
 * written once rather than twice. An allowed name with no handler is a rejected
 * `invoke`, which is loud -- unlike a name missing from this list, which is
 * indistinguishable from a channel nobody answers.
 */
export const UPDATE_CHECK_CHANNEL = "bridge:control.update.check" as const;
export const ABOUT_INFO_CHANNEL = "bridge:control.about.info" as const;
export const ABOUT_OPEN_CHANNEL = "bridge:control.about.open" as const;

/**
 * The envelope field a pane-bound reload travels in.
 *
 * Declared here because two processes need the same string: the renderer writes it
 * and the main process reads it, and a second spelling would be a reload that
 * never arrives. It is not part of the command call -- the call keeps its public
 * shape -- so it lives beside the channel names rather than in the command layer.
 *
 * The renderer cannot build the call itself: it may value-import nothing from the
 * command package, so it states the claim it holds and the main process builds the
 * call from the binding it verified.
 */
export const RELOAD_ENVELOPE_FIELD = "desktopReload" as const;

/**
 * The channel a dropped file is reported on.
 *
 * Declared here rather than in `preload/drop.ts` because two sides need the same
 * string -- the preload sends it and the main process registers a handler for it --
 * and a second spelling would be a channel that never receives anything.
 */
export const DROPPED_FILES_CHANNEL = "bridge:control.resource.dropped" as const;

/**
 * What a drop reports.
 *
 * `path` is absent rather than empty for an entry the preload could not locate: one
 * shape to handle instead of two spellings of "no path".
 */
export interface DroppedFileReport {
  readonly entries: readonly { name: string; path?: string }[];
}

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
 * The usage section's two channels: one read and one refresh.
 *
 * A pair rather than one verb channel, because the two answer different
 * questions. `state` reads what the main process already holds, so a page that
 * mounts after a read finished draws on its first render. `refresh` asks the
 * engine, so a failed read can be retried and a number is never re-derived in
 * the renderer.
 *
 * The `state` channel also carries the main process's own pushes: the held
 * answer changes when a turn ends, and a page that only asked once would keep
 * drawing the previous turn's total. The push payload is the same state shape
 * the read answers with, so the renderer narrows one thing rather than two.
 */
export const USAGE_CHANNELS = {
  state: "bridge:control.usage.state",
  refresh: "bridge:control.usage.refresh",
} as const;

/**
 * Why a usage channel answered without a reading.
 *
 * `not-bound` is the honest answer before the window has a conversation: the
 * aggregate is per agent, and a request naming an agent the window is not
 * showing is refused rather than answered about a stranger.
 */
export type UsageRefusalCode = "usage-unavailable" | "usage-bad-payload" | "usage-not-bound";

/** The reply both usage channels give: a held state, or the reason there is none. */
export type UsageStateReply =
  | { readonly ok: true; readonly state: UsageAggregateState }
  | { readonly ok: false; readonly code: UsageRefusalCode };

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
export const PREF_THEME_MODES = ["light", "dark"] as const;
export const PREF_THEME_CONTRASTS = ["normal", "high"] as const;

/** One stored theme mode. */
export type PrefThemeMode = (typeof PREF_THEME_MODES)[number];

/** One stored contrast level. */
export type PrefThemeContrast = (typeof PREF_THEME_CONTRASTS)[number];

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

/** The theme mode a boot parameter names, or `null` when it names none. */
export function asPrefThemeMode(value: unknown): PrefThemeMode | null {
  return isPrefThemeMode(value) ? value : null;
}

/** The contrast a boot parameter names, or `null` when it names none. */
export function asPrefThemeContrast(value: unknown): PrefThemeContrast | null {
  return isPrefThemeContrast(value) ? value : null;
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
export type PrefsStateReply =
  | { readonly ok: true; readonly fontScale?: PrefFontScale; readonly theme?: PrefTheme }
  | { readonly ok: false; readonly code: string };

/**
 * What a preferences write carries: the whole display state, not one field.
 *
 * All three travel together because the renderer knows its current mode, contrast
 * and density and therefore never has a reason to send a partial state -- and a
 * partial write would make "absent" ambiguous between "leave it" and "clear it",
 * which is the ambiguity that lets a file end up with one axis from one moment and
 * another from a later one.
 */
export interface PrefsSaveRequest {
  readonly fontScale: PrefFontScale;
  readonly theme: PrefTheme;
}

/** The reply to a preferences write; `ok:false` is a refusal, never a silent success. */
export type PrefsSaveReply = { readonly ok: true } | { readonly ok: false; readonly code: string };

/**
 * What the renderer asks for: one page of one conversation's history.
 *
 * The pair is required because the engine owns both ids and neither has a
 * defensible default here. `before` is the cursor the previous page returned and
 * is absent for the newest page; `limit` is absent when the caller accepts the
 * main process's page size.
 */
export interface ConversationHistoryRequest {
  /** The engine's id for the agent whose conversation is read. */
  readonly agentId: string;
  /** The engine's conversation id. */
  readonly conversationId: string;
  /** The oldest message id the renderer already holds; absent asks for the newest page. */
  readonly before?: string;
  /** How many messages one page carries; absent uses the main process's page size. */
  readonly limit?: number;
}

/**
 * What the main process answers: the page, or the reason there is none.
 *
 * Parsed blocks rather than wire messages, because `@haruyuki/core` is a Node
 * package and the renderer may import it for types only -- a value import
 * breaks the whole bundle before React renders. The parse therefore happens on
 * the main side and this shape is what crosses the bridge.
 *
 * `error` is a sentence, not a code: the engine's own text is the only thing
 * that can say why a conversation was refused, and the renderer has no engine
 * vocabulary to translate a code with. A non-null `error` always comes with an
 * empty page, so a consumer never has to decide which half to trust.
 */
export interface ConversationHistoryReply {
  /** The page's blocks, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`; `null` at the end. */
  readonly cursor: string | null;
  /** Why no page could be read, or `null` when one was. */
  readonly error: string | null;
}

/**
 * What the renderer asks for: the topic boundaries of one conversation.
 *
 * The pair is required for the same reason the history request requires it: the
 * engine owns both ids, and on the implicit `default` conversation it refuses a
 * request that does not name the owning agent -- the backend resolves a listed
 * conversation's owner itself, but the default one is keyed per agent and is
 * never listed, so a request without the agent's id answers "not found".
 */
export interface TopicBoundariesRequest {
  /** The engine's id for the agent that owns the conversation. */
  readonly agentId: string;
  /** The engine's conversation id. */
  readonly conversationId: string;
}

/**
 * What the main process answers: the boundaries, or the reason there are none.
 *
 * Only the two fields a divider is drawn from cross the bridge. The engine's
 * answer carries far more per block -- token counts, index ranges, absorbed
 * titles -- and none of it is drawn, so none of it travels: a wider payload is a
 * wider thing for the renderer to narrow, and the divisions are the main
 * process's parse to make.
 *
 * `error` is a sentence rather than a code, for the reason the history reply's is:
 * the engine's own text is the only thing that can say why a listing was refused,
 * and the renderer has no engine vocabulary to translate a code with. A non-null
 * `error` always comes with no boundaries.
 */
export interface TopicBoundariesReply {
  /** Where each named topic ends, oldest first. */
  readonly boundaries: readonly { boundaryMessageId: string; title: string | null }[];
  /** Why no boundaries could be read, or `null` when they were. */
  readonly error: string | null;
}

/**
 * The bridge protocol version this shell speaks.
 *
 * C5's handshake compares `bridgeVersion` with exact equality and never parses
 * it (C5-Q07). The value is kept here, next to the channel names, so the core's
 * sender and the renderer's ready frame cannot drift apart: a mismatch is the
 * one failure the handshake reports as `BRIDGE_VERSION_MISMATCH`.
 *
 * C5 does not export an authoritative constant; when it does, this is the one
 * line D3 changes. Until then `"1"` matches `FRAME_PROTOCOL_VERSION` and the
 * C5 fixture header.
 */
export const BRIDGE_VERSION = "1" as const;

/**
 * The channel names the bridge registers, in one place so the preload allowlist,
 * the main-process handlers and the renderer's subscriptions cannot drift apart.
 *
 * The frame envelope and the three frame channels (`control`, `stream`, `bulk`)
 * are frozen. These names are IPC pipes, not frame types: a frame's `ch` says
 * which semantic channel it belongs to, while these names say which
 * `ipcRenderer` channel carries the serialized string.
 */
export const BRIDGE_CHANNEL_NAMES = Object.freeze({
  frameSubmit: "bridge:control.frame.submit",
  frameDeliver: Object.freeze({
    control: "bridge:control.frame.deliver",
    stream: "bridge:stream.frame.deliver",
    bulk: "bridge:bulk.frame.deliver",
  }),
  layoutSave: "bridge:control.layout.save",
  layoutState: "bridge:control.layout.state",
  prefsSave: "bridge:control.prefs.save",
  prefsState: "bridge:control.prefs.state",
  conversationHistory: "bridge:control.conversation.history",
  conversationList: "bridge:control.conversation.list",
  conversationSend: "bridge:control.conversation.send",
  topicBoundaries: "bridge:control.topic.boundaries",
  compaction: "bridge:control.compaction.invoke",
  approvalAnswer: "bridge:control.approval.answer",
  draftRead: "bridge:control.draft.read",
  draftWrite: "bridge:control.draft.write",
  commandInvoke: "bridge:control.command.invoke",
  /**
   * Claiming, releasing and checking one pane's conversation binding.
   *
   * `event.sender` names a window, not a pane: every tab and every split leaf in
   * one renderer arrives over the same `WebContents`, so a request that must act
   * on "the conversation this pane shows" has nothing to name it by. This channel
   * is that name. A pane claims the pair it is showing, the main process verifies
   * the pair against what the engine reports and returns an opaque token, and a
   * later request presents the token instead of the pair.
   *
   * Why the pair is not simply echoed back
   *   A token the renderer must present is a value the renderer cannot forge for
   *   another pane: it names one claim record, and that record was written when
   *   this window's generation was current. An echoed pair would be an assertion,
   *   and the main process would have no way to tell one pane's assertion from
   *   another's.
   *
   * Why it is a channel rather than a field on a command call
   *   The command envelope is shared with every other caller and with the panel
   *   shell; a binding field there would be a public protocol change for a
   *   desktop-only need. This channel carries the binding, and the command call
   *   keeps its shape.
   */
  conversationBind: "bridge:control.conversation.bind",
  terminalAck: "bridge:stream.terminal.ack",
  terminalNotice: "bridge:stream.terminal.notice",
  appPing: "bridge:control.app.ping",
  /**
   * One diagnostic line from the renderer, written into the shell's own log.
   *
   * The renderer had no way to say anything: its logs went to the developer
   * console, so a defect that lived entirely in that process left no trace in the
   * file a support bundle collects. Three separate fixes were aimed at the main
   * process because its half was the only half that could be observed.
   *
   * Not a general logging API: it carries a code and counters, and the handler is
   * free to drop it.
   */
  diagEvent: "bridge:control.diag.event",
} as const);

/**
 * The conversation-history channel, read from the table above.
 *
 * The registrar and the host must use the same string, and a second literal is
 * a second chance to drift. The name is derived rather than restated for the
 * reason `LAYOUT_STATE` is.
 */
export const CONVERSATION_HISTORY_CHANNEL = BRIDGE_CHANNEL_NAMES.conversationHistory;

/**
 * The channels the main process answers.
 *
 * `ping` is the first and stays: it is the channel that makes the allow *and*
 * deny paths exercisable -- with an empty list every call would be refused and
 * the accept path would be untested code. Then come the three diagnostics
 * commands, registered by `main/diagnostics/ipc.ts`; the dropped-file report
 * (the preload's `File` conversion); and the seven bridge channels (frame
 * submit/deliver, layout save, terminal ack/notice), registered by
 * `main/bridge/register.ts`. The two display-preference channels have their
 * handler bodies in that same file and are registered by `main/prefs/wiring.ts`,
 * because their provider -- the prefs store -- exists only once the composition
 * root has read it. The conversation-history channel is registered by
 * `main/runtime/shell.ts` for the same kind of reason: its provider is the
 * command client the runtime already holds. Channels grow; the three members do not.
 *
 * Frozen at runtime as well as in the type, because the same array is handed to
 * the renderer through the bridge and read as a diagnostic: a renderer that
 * could push into it would be able to change what the preload then accepts.
 */
export const CHANNEL_ALLOWLIST: readonly string[] = Object.freeze([
  "bridge:control.app.ping",
  DIAGNOSTICS_CHANNELS.export,
  DIAGNOSTICS_CHANNELS.relaunch,
  DIAGNOSTICS_CHANNELS.quit,
  // The dropped-file report. The drop listener runs inside the preload (a `File`
  // cannot be read from the main process at all), so this channel carries an
  // already-converted `{name, path}[]` rather than files. The bridge is frozen at
  // three *members*; channels grow, members do not.
  DROPPED_FILES_CHANNEL,
  BRIDGE_CHANNEL_NAMES.frameSubmit,
  BRIDGE_CHANNEL_NAMES.frameDeliver.control,
  BRIDGE_CHANNEL_NAMES.frameDeliver.stream,
  BRIDGE_CHANNEL_NAMES.frameDeliver.bulk,
  BRIDGE_CHANNEL_NAMES.layoutSave,
  BRIDGE_CHANNEL_NAMES.layoutState,
  // The display-preference pair: one read, one write, and the write names the only
  // three values the renderer is allowed to change (density, theme mode, contrast).
  BRIDGE_CHANNEL_NAMES.prefsSave,
  BRIDGE_CHANNEL_NAMES.prefsState,
  // One page of a conversation's history, parsed in the main process. It carries
  // blocks, not messages, because the content model belongs to a Node package the
  // renderer may only type-import.
  CONVERSATION_HISTORY_CHANNEL,
  // The topic boundaries of one conversation, parsed in the main process. The
  // parse reads an engine answer and the engine's own `topic_list` wire, so it
  // lives beside the history parse for the same reason: the renderer may
  // type-import the Node packages and never value-import them.
  BRIDGE_CHANNEL_NAMES.topicBoundaries,
  // One compaction step, in and out. A request channel rather than a framed one:
  // prepare, commit and cancel each answer once and then say nothing. The reply
  // crosses unread for the same reason a history page does -- the parsers live in
  // a Node package the renderer may only type-import.
  BRIDGE_CHANNEL_NAMES.compaction,
  // Sending one message into the conversation the page is showing. The reply is
  // the dispatcher's three arms, not a boolean: a page has to be able to say why
  // a message did not leave.
  BRIDGE_CHANNEL_NAMES.conversationSend,
  BRIDGE_CHANNEL_NAMES.conversationList,
  // Answering one waiting approval, in the same direction and for the same
  // reason: the page holds the answer the engine is waiting for, and the reply
  // is the command layer's arms rather than a boolean.
  BRIDGE_CHANNEL_NAMES.approvalAnswer,
  // The draft pair, one conversation at a time. Kept out of the layout document
  // on purpose: a draft is unsent text, not a window arrangement, and it has to
  // survive the window closing.
  BRIDGE_CHANNEL_NAMES.draftRead,
  BRIDGE_CHANNEL_NAMES.draftWrite,
  // The settings page's engine-home section. Three channels, not one verb
  // channel: discovery and the native picker never change the active home, and
  // the separate confirmation names exactly the candidate path the page drew.
  ...Object.values(HOME_SETTINGS_CHANNELS),
  // The shared settings page's verbs and its connection-generation push. The
  // page is mounted above the frame, so both routes are window-wide rather than
  // one per pane; authorisation is performed in the main process against the
  // session this window currently shows.
  ...Object.values(SETTINGS_CHANNELS),
  // The usage section's pair: the held reading, and the one action that asks the
  // engine again. The read channel is also the push the main process sends when
  // a turn ends, which is why the page can stay current without a poll.
  ...Object.values(USAGE_CHANNELS),
  BRIDGE_CHANNEL_NAMES.commandInvoke,
  // The pane-binding claim. Listed for the same reason every other channel here
  // is: the preload refuses a name it cannot find, so a route that works in the
  // main process and not from the page is exactly the silent failure this list
  // exists to prevent.
  BRIDGE_CHANNEL_NAMES.conversationBind,
  BRIDGE_CHANNEL_NAMES.terminalAck,
  BRIDGE_CHANNEL_NAMES.terminalNotice,
  // The renderer's one-way diagnostic route. It has to be listed here or the
  // preload refuses it before the handler is ever reached -- which is what
  // happened when it was first added: the route was registered, the page called it,
  // and nothing was written, so the very instrument meant to explain a silent
  // failure failed silently too.
  BRIDGE_CHANNEL_NAMES.diagEvent,
  // G1's runtime surface: status, pick, reset, failed push and log. The error
  // page is the only consumer; the engine controller answers.
  ...RUNTIME_CHANNELS,
  // The about window's three. `update.check` is registered by
  // `main/update-check.ts`; `about.info`/`about.open` are allowed ahead of their
  // handlers for the reason given where they are declared.
  UPDATE_CHECK_CHANNEL,
  ABOUT_INFO_CHANNEL,
  ABOUT_OPEN_CHANNEL,
]);

/**
 * Why a channel name was refused.
 *
 * Distinct values rather than one `invalid`, for the same reason `protocol.ts`
 * separates `outside-root` from `bad-path`: the reason ends up in a log line or
 * a rejected promise, and "which rule fired" is the useful half of it.
 *
 * - `empty`            nothing was passed -- an unset variable, not a typo
 * - `wrong-prefix`     not the `bridge:` scheme at all
 * - `unknown-channel`  prefixed, but the first segment is not one of the three
 * - `missing-action`   fewer than `<domain>.<action>` segments after the channel
 * - `bad-shape`        a segment breaks the token grammar (space, uppercase, gap)
 * - `not-allowed`      well-formed, but the main process does not answer it
 */
export type ChannelRefusal =
  "empty" | "wrong-prefix" | "unknown-channel" | "missing-action" | "bad-shape" | "not-allowed";

/** The result of validating one channel name's shape. */
export type ChannelValidation =
  | { readonly ok: true; readonly channel: BridgeChannelName }
  | { readonly ok: false; readonly reason: ChannelRefusal };

/**
 * Whether `value` is one of the three short channel ids.
 *
 * `Object.hasOwn` rather than a property lookup, so `bridge:toString.app.ping`
 * is an unknown channel instead of a call to `Object.prototype.toString`.
 */
function isBridgeChannelName(value: string): value is BridgeChannelName {
  return Object.hasOwn(BRIDGE_CHANNELS, value);
}

/**
 * Check a channel name against the naming convention, without consulting the
 * allowlist.
 *
 * Returns a result instead of throwing, matching `resolveInside`: the caller
 * decides whether a refusal is a rejected promise, a thrown error or a log line,
 * and a validator that throws forces every one of those callers to wrap it in
 * `try`. Shape and permission are separate questions here on purpose -- an
 * allowlist typo should be reported as "not allowed", not as "malformed".
 *
 * @param name the channel name as the renderer passed it, untrusted
 */
export function validateChannelName(name: string): ChannelValidation {
  if (name.trim() === "") {
    return { ok: false, reason: "empty" };
  }

  if (!name.startsWith(CHANNEL_PREFIX)) {
    return { ok: false, reason: "wrong-prefix" };
  }

  const segments = name.slice(CHANNEL_PREFIX.length).split(".");
  const [shortName] = segments;

  if (shortName === undefined || !isBridgeChannelName(shortName)) {
    return { ok: false, reason: "unknown-channel" };
  }

  // The convention is exactly `<channel>.<domain>.<action>`. Fewer segments means
  // the action is missing; more means the name carries something the convention
  // has no place for, and a real split of channel names starts right there.
  if (segments.length < 3) {
    return { ok: false, reason: "missing-action" };
  }

  if (segments.length > 3) {
    return { ok: false, reason: "bad-shape" };
  }

  if (!segments.every((segment) => SEGMENT_PATTERN.test(segment))) {
    return { ok: false, reason: "bad-shape" };
  }

  return { ok: true, channel: shortName };
}

/**
 * The error code a denied call reports (requirement doc 23 section 4.2).
 *
 * A string constant rather than a class name, because the caller distinguishes a
 * policy refusal from a transport failure by reading it, and a code survives
 * being logged, shown, or sent back through the bridge as text.
 */
export const BRIDGE_CHANNEL_DENIED = "BRIDGE_CHANNEL_DENIED" as const;

/** The rejection a denied channel produces. */
export interface ChannelDeniedError extends Error {
  /** Always {@link BRIDGE_CHANNEL_DENIED}, so a caller can branch on one field. */
  readonly code: typeof BRIDGE_CHANNEL_DENIED;
  /** Which rule refused the name; the same values as {@link ChannelRefusal}. */
  readonly reason: ChannelRefusal;
}

/**
 * Build the refusal for one channel.
 *
 * The name is included in the message because the common failure is a typo in a
 * channel string, and a message that omits it makes the caller compare two
 * files to find the difference.
 *
 * @param name the channel that was refused
 * @param reason which rule refused it
 */
export function createChannelDeniedError(name: string, reason: ChannelRefusal): ChannelDeniedError {
  return Object.assign(new Error(`${BRIDGE_CHANNEL_DENIED}: ${reason}: ${name}`), {
    name: "ChannelDeniedError",
    code: BRIDGE_CHANNEL_DENIED,
    reason,
  });
}

/** The result of the guard: shape, allowlist, and the frozen refusal code. */
export type ChannelGuard =
  | { readonly ok: true; readonly channel: BridgeChannelName }
  | {
      readonly ok: false;
      readonly reason: ChannelRefusal;
      readonly code: typeof BRIDGE_CHANNEL_DENIED;
    };

/**
 * Decide whether a call may touch IPC at all.
 *
 * Membership is an exact-string test, never a prefix test. A `startsWith` check
 * on `bridge:control.` would admit every channel D3 has not audited yet, which
 * is precisely the failure the allowlist exists to prevent.
 *
 * @param name the channel name as the renderer passed it, untrusted
 */
export function guardChannel(name: string): ChannelGuard {
  const shape = validateChannelName(name);

  if (!shape.ok) {
    return { ok: false, reason: shape.reason, code: BRIDGE_CHANNEL_DENIED };
  }

  if (!CHANNEL_ALLOWLIST.includes(name)) {
    return { ok: false, reason: "not-allowed", code: BRIDGE_CHANNEL_DENIED };
  }

  return shape;
}

/**
 * The frozen renderer-visible surface (route doc section 3.4, requirement doc
 * section 4.2). Three members, no more; D3 adds channels, never members.
 */
export interface HaruyukiBridge {
  /**
   * Request/response. A channel outside `channelAllowlist` rejects immediately,
   * without reaching IPC.
   */
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  /**
   * Subscribe to one channel. Returns the unsubscribe function; calling it twice
   * is a no-op, because a window teardown may run cleanup more than once.
   */
  on(channel: string, listener: (payload: unknown) => void): () => void;
  /** The names `invoke` and `on` accept, read-only at runtime. */
  readonly channelAllowlist: readonly string[];
}

/**
 * The slice of `ipcRenderer` the bridge uses.
 *
 * Declared here rather than imported from `electron` so this module stays
 * Electron-free: `index.ts` passes the real object (and the assignment is
 * type-checked against `IpcRenderer` there), while the test passes a fake and
 * exercises the deny path without a browser process.
 *
 * The real `on` and `removeListener` return `this`; the return is `void` here
 * because the bridge must not depend on chaining, and a host that returns
 * something else should still fit.
 */
export interface BridgeIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, payload: unknown) => void): void;
  removeListener(channel: string, listener: (event: unknown, payload: unknown) => void): void;
}

/**
 * Build the bridge over one IPC implementation.
 *
 * Both entry points validate before touching `ipc`, so an unknown channel never
 * becomes a pending `ipcRenderer.invoke` and never registers a listener that
 * would receive frames from a channel nobody meant to subscribe to.
 *
 * @param ipc the host's IPC object, or a fake with the same shape
 */
export function createBridge(ipc: BridgeIpc): HaruyukiBridge {
  const invoke = (channel: string, payload?: unknown): Promise<unknown> => {
    const verdict = guardChannel(channel);

    if (!verdict.ok) {
      return Promise.reject(createChannelDeniedError(channel, verdict.reason));
    }

    // The payload is forwarded only when it was supplied: a handler sees
    // `(event)` versus `(event, undefined)`, and the second form tells it that
    // the caller passed an explicit undefined rather than nothing at all.
    return payload === undefined ? ipc.invoke(channel) : ipc.invoke(channel, payload);
  };

  const on = (channel: string, listener: (payload: unknown) => void): (() => void) => {
    const verdict = guardChannel(channel);

    // There is no promise here to reject, so the refusal is thrown. Returning a
    // no-op unsubscribe instead would be the silent ignore the contract forbids: a
    // misspelled channel would look like a quiet channel, and the mistake would
    // surface later as missing frames.
    if (!verdict.ok) {
      throw createChannelDeniedError(channel, verdict.reason);
    }

    // The wrapper exists for two reasons. `ipcRenderer.on` passes the listener an
    // `IpcRendererEvent` first, and the event is not part of the frozen
    // contract. And `ipcRenderer` has no unsubscribe: removal needs this exact
    // function reference, so the bridge has to be the one that keeps it.
    const wrapped = (_event: unknown, payload: unknown): void => listener(payload);

    ipc.on(channel, wrapped);

    let subscribed = true;

    return () => {
      // Idempotent on purpose. Cleanup that runs twice is normal when a window
      // reloads, and the second `removeListener` is either a no-op or an
      // exception depending on the host; the flag removes the question.
      if (!subscribed) return;

      subscribed = false;
      ipc.removeListener(channel, wrapped);
    };
  };

  return {
    invoke,
    on,
    channelAllowlist: CHANNEL_ALLOWLIST,
  };
}
