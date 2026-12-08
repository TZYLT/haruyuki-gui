/**
 * The preload bridge: the three members the renderer can see, and the guard
 * that decides which channel names they accept.
 *
 * This module is the shape half of the bridge contract. The Electron half is
 * `index.ts`, and nothing here imports `electron`, for two reasons: a sandboxed
 * preload can only `require` a handful of modules, so a dependency-free module is
 * the only kind that survives bundling; and a bridge that can be built over a
 * fake `ipcRenderer` is a bridge whose deny path can be tested without launching
 * a browser process at all.
 *
 * The channel names themselves are declared under `channels/`, one file per
 * domain, and assembled into the single allowlist this module consults. They are
 * re-exported here so that every caller keeps importing from `shared/bridge.js`;
 * the security-relevant half of the contract is the guard below, not the
 * spelling of a route.
 *
 * Why the surface is three members and no more: `window.haruyuki` is the entire
 * host capability a compromised renderer would gain. Every extra member is a new
 * hole, and the obvious "helpful" additions are the worst ones -- `ipcRenderer`
 * is an open RPC, `process` leaks versions and environment, `Buffer` is a
 * stepping stone to native memory. A new channel means a new name in the
 * allowlist; it never means a new member.
 */

import { CHANNEL_ALLOWLIST } from "./channels/catalog.js";
import { BRIDGE_CHANNELS, type BridgeChannelName } from "./channels/frame.js";

// The channel catalogue and the per-domain declarations are re-exported, not
// restated: every existing import from `shared/bridge.js` keeps working, and a
// channel added to a domain file is visible here without a second edit.
export { BRIDGE_CHANNEL_NAMES, CHANNEL_ALLOWLIST } from "./channels/catalog.js";
export {
  BRIDGE_CHANNELS,
  BRIDGE_GLOBAL_NAME,
  BRIDGE_VERSION,
  DROPPED_FILES_CHANNEL,
  RELOAD_ENVELOPE_FIELD,
  type BridgeChannel,
  type BridgeChannelName,
  type DroppedFileReport,
} from "./channels/frame.js";
export {
  CONVERSATION_HISTORY_CHANNEL,
  type ConversationHistoryReply,
  type ConversationHistoryRequest,
  type TopicBoundariesReply,
  type TopicBoundariesRequest,
} from "./channels/conversation.js";
export { DIAGNOSTICS_CHANNELS } from "./channels/diagnostics.js";
export {
  DREAM_RUN_CHANNEL,
  DREAM_RUN_FAILURE_CODES,
  DREAM_RUN_OPERATIONS,
  type DreamRunClaim,
  type DreamRunFailureCode,
  type DreamRunFailureReply,
  type DreamRunOperation,
  type DreamRunPayload,
  type DreamRunReadingReply,
  type DreamRunRemovalReceipt,
  type DreamRunRemoveNoteReply,
  type DreamRunReply,
  type DreamRunSettingsPatch,
} from "./channels/dream.js";
export {
  MESSAGE_SEARCH_CHANNEL,
  MESSAGE_SEARCH_FAILURE_CODES,
  type MessageSearchClaim,
  type MessageSearchFailureCode,
  type MessageSearchMode,
  type MessageSearchReading,
  type MessageSearchReply,
  type MessageSearchRequest,
} from "./channels/message-search.js";
export {
  MEMORY_RUN_CHANNEL,
  MEMORY_RUN_FAILURE_CODES,
  MEMORY_RUN_OPERATIONS,
  type MemoryDeleteRunReceipt,
  type MemoryFileAtRefRunReading,
  type MemoryFileRunReading,
  type MemoryHistoryRunReading,
  type MemoryListRunReading,
  type MemoryRunClaim,
  type MemoryRunEncoding,
  type MemoryRunFailureCode,
  type MemoryRunFailureReply,
  type MemoryRunOperation,
  type MemoryRunPayload,
  type MemoryRunReply,
  type MemoryRunSuccess,
  type MemoryWriteRunReceipt,
} from "./channels/memory.js";
export {
  SCHEDULE_RUN_CHANNEL,
  SCHEDULE_RUN_FAILURE_CODES,
  SCHEDULE_RUN_OPERATIONS,
  type ScheduleDeleteAllRunPayload,
  type ScheduleListRunPayload,
  type ScheduleRunClaim,
  type ScheduleRunFailureCode,
  type ScheduleRunFailureReply,
  type ScheduleRunOperation,
  type ScheduleRunPayload,
  type ScheduleRunReply,
  type ScheduleTaskRunPayload,
  type ScheduleWriteRunPayload,
} from "./channels/schedule.js";
export {
  AUTOSTART_RUN_CHANNEL,
  AUTOSTART_RUN_FAILURE_CODES,
  AUTOSTART_RUN_OPERATIONS,
  type AutostartReadRunRequest,
  type AutostartReading,
  type AutostartRunFailureCode,
  type AutostartRunFailureReply,
  type AutostartRunOperation,
  type AutostartRunReply,
  type AutostartRunRequest,
  type AutostartSetRunRequest,
} from "./channels/autostart.js";
export {
  TOPIC_CHANNELS,
  TOPIC_LIST_CHANNEL,
  TOPIC_MARK_CHANNEL,
  TOPIC_RUN_FAILURE_CODES,
  TOPIC_RUN_LIST_MODES,
  TOPIC_SHOW_CHANNEL,
  type TopicListRunPayload,
  type TopicListRunReply,
  type TopicMarkRunPayload,
  type TopicMarkRunReply,
  type TopicRunClaim,
  type TopicRunFailureCode,
  type TopicRunFailureReply,
  type TopicRunListMode,
  type TopicShowRunPayload,
  type TopicShowRunReply,
} from "./channels/topic.js";
export {
  ABOUT_INFO_CHANNEL,
  ABOUT_OPEN_CHANNEL,
  ABOUT_REVEAL_CHANNEL,
  UPDATE_CHECK_CHANNEL,
} from "./channels/about.js";
export {
  HOME_SETTINGS_CHANNELS,
  PREF_FONT_SCALES,
  PREF_FONT_SCALE_KEY,
  PREF_THEME_CONTRASTS,
  PREF_THEME_CONTRAST_KEY,
  PREF_THEME_MODES,
  PREF_THEME_MODE_KEY,
  PREF_THEME_PRESETS,
  PREF_THEME_PRESET_KEY,
  SETTINGS_ACTION_NAMES,
  SETTINGS_CHANNELS,
  asPrefFontScale,
  asPrefTheme,
  asPrefThemeContrast,
  asPrefThemeMode,
  asPrefThemePreset,
  isPrefFontScale,
  isPrefThemeContrast,
  isPrefThemeMode,
  isPrefThemePreset,
  type HomeConfirmReply,
  type HomeConfirmRequest,
  type HomeDiscoverFailure,
  type HomeDiscoverReply,
  type HomePickReply,
  type PrefFontScale,
  type PrefTheme,
  type PrefThemeContrast,
  type PrefThemeMode,
  type PrefThemePreset,
  type PrefsSaveReply,
  type PrefsSaveRequest,
  type PrefsStateReply,
  type SettingsActionName,
  type SettingsContext,
  type SettingsInvokeRequest,
  type SettingsScope,
} from "./channels/settings.js";
export { USAGE_CHANNELS, type UsageRefusalCode, type UsageStateReply } from "./channels/usage.js";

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
 * on `bridge:control.` would admit every channel nobody has audited yet, which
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
 * section 4.2). Three members, no more; a new channel is a new allowlist entry,
 * never a new member.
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
