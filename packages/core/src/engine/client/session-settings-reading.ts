/**
 * The value shapes a settings surface draws for one session, and the projection
 * from one decoded status onto them.
 *
 * ## Why these types live beside the projection and not beside the actions
 *
 * A reading is what a page paints; an action is what a page sends. The projection
 * has one job -- turn the decode's arms into the arms a page can branch on without
 * importing the decoder -- and it is the only place where a decoded refusal can
 * become "unreadable" for a reader. Keeping the types here means the mapping and
 * the shapes it produces cannot drift apart, and keeps the action module about
 * sending.
 *
 * ## What this module does not do
 *
 * It never sends, never listens and never decides scope: the caller passes the
 * pair it validated, and the status passed in is already matched to it. Nothing
 * here reads a clock, a transport or a file, so a projection test is a value test.
 */

import type {
  DeviceStatusReading,
  PermissionModeLockReading,
  PermissionRule,
  PermissionRules,
  ToolsetCatalog,
  ToolsetOption,
  ToolsetPreferenceReading,
} from "./settings-device-status.js";

/* ------------------------------------------------------------------------- */
/* Requests and the page's reading                                           */
/* ------------------------------------------------------------------------- */

/** The pair a session setting belongs to, in the page's own camel-case spelling. */
export interface SessionSettingsScope {
  /** The agent the session belongs to. Never empty. */
  readonly agentId: string;
  /** The conversation inside it. Never empty. */
  readonly conversationId: string;
}

/** One read: the pair to ask about, and the caller's connection generation. */
export interface SessionReadRequest {
  readonly scope: SessionSettingsScope;
  /** The generation stamped on the reading; an older one must be discarded. */
  readonly generation: number;
}

/** One working-directory write. */
export interface SessionCwdWriteRequest extends SessionReadRequest {
  /** The absolute directory the reader chose; the engine validates it. */
  readonly cwd: string;
}

/** One toolset write; the preference must be one the engine listed. */
export interface SessionToolsetWriteRequest extends SessionReadRequest {
  /** The engine's own preference id. */
  readonly preference: string;
}

/** One permission-mode write for a scoped session. */
export interface SessionModeWriteRequest extends SessionReadRequest {
  /** One of the four tiers the engine accepts. */
  readonly mode: string;
}

/**
 * Whether this session's tier may be changed, flattened for a page.
 *
 * Only `unlocked` permits a write. `unreported` is an engine older than the lock
 * field, and `unreadable` is a lock this build could not read; both are drawn as
 * read only, because silence about a permission gate is not permission.
 */
export type SessionPermissionModeLock = "unlocked" | "locked" | "unreported" | "unreadable";

/** The permission-rule list, with "none" kept apart from "unreadable". */
export type SessionRuleList =
  | { readonly state: "listed"; readonly rules: readonly PermissionRule[] }
  | { readonly state: "none" }
  | { readonly state: "unreadable"; readonly reason: string };

/** One toolset the settings page may offer. */
export interface SessionToolsetChoice {
  /** The engine's own id, sent back unchanged. */
  readonly id: string;
  /** The label to draw: the engine's own, or its id when it sent none. */
  readonly label: string;
}

/** The toolset catalogue: absent and unreadable are not "none on offer". */
export type SessionToolsetList =
  | { readonly state: "listed"; readonly choices: readonly SessionToolsetChoice[] }
  | { readonly state: "absent" }
  | { readonly state: "unreadable"; readonly reason: string };

/**
 * One authoritative reading, projected for a page.
 *
 * `scope` and `generation` are carried by the reading itself so a page can drop
 * an answer that is about another pair or from before a rebind. They are not
 * bookkeeping: painting a stale reading is the one failure this surface cannot
 * recover from, because the next frame may never come.
 */
export interface SessionSettingsReading {
  /** The exact pair this reading is about. */
  readonly scope: SessionSettingsScope;
  /** The connection generation the caller stamped when it asked. */
  readonly generation: number;
  /** The permission mode, or `null` when absent or not recognised. */
  readonly permissionMode: string | null;
  /** Whether a mode write is permitted for this scope (see the lock type). */
  readonly permissionModeLock: SessionPermissionModeLock;
  /** The read-only rules. */
  readonly rules: SessionRuleList;
  /** The effective working directory, or `null` when not reported. */
  readonly cwd: string | null;
  /** The listener-wide cwd revision, the cheap staleness signal. */
  readonly cwdRevision: number | null;
  /** The offered toolsets. */
  readonly toolsets: SessionToolsetList;
  /** The recorded preference, or `null` when absent or unreadable. */
  readonly toolsetPreference: string | null;
}

/** One decoded, scope-matched status: what a confirmation is made of. */
export type SessionSettingsStatus = Extract<DeviceStatusReading, { outcome: "authoritative" }>;

/* ------------------------------------------------------------------------- */
/* Projection                                                                */
/* ------------------------------------------------------------------------- */

/**
 * The rule list, with the decode's refusals kept apart from "none".
 *
 * The rules are passed through untouched: the decode's entry shape and the one a
 * page draws are the same three fields, and re-mapping them would be a second
 * spelling waiting to drift.
 *
 * @param rules the decoded rules
 * @returns the page's rule list
 */
function ruleListOf(rules: PermissionRules): SessionRuleList {
  switch (rules.state) {
    case "listed":
      return { state: "listed", rules: rules.rules };
    case "none":
      return { state: "none" };
    case "invalid":
      return { state: "unreadable", reason: rules.reason };
    case "oversized":
      return { state: "unreadable", reason: "oversized" };
  }
}

/** One catalogue entry as a choice: the engine's own words, then its id. */
function choiceOf(option: ToolsetOption): SessionToolsetChoice {
  return { id: option.id, label: option.label ?? option.displayName ?? option.id };
}

/**
 * The catalogue, with "reported nothing" kept apart from "offers nothing".
 *
 * An empty catalogue is a real, readable answer and is drawn as a choice list
 * with no choices; an absent or unreadable one is not a list at all, and no
 * affordance may be built from it.
 *
 * @param catalogue the decoded catalogue
 * @returns the page's catalogue
 */
function toolsetListOf(catalogue: ToolsetCatalog): SessionToolsetList {
  switch (catalogue.state) {
    case "listed":
      return { state: "listed", choices: catalogue.toolsets.map(choiceOf) };
    case "empty":
      return { state: "listed", choices: [] };
    case "absent":
      return { state: "absent" };
    case "invalid":
      return { state: "unreadable", reason: catalogue.reason };
    case "oversized":
      return { state: "unreadable", reason: "oversized" };
  }
}

/**
 * The preference as a string a page can compare.
 *
 * An id this build does not recognise is shown as the engine spelled it, so a
 * newer engine is visible instead of being drawn as "none".
 *
 * @param reading the decoded preference
 * @returns the preference, or `null` when nothing usable was reported
 */
function preferenceOfReading(reading: ToolsetPreferenceReading): string | null {
  switch (reading.state) {
    case "known":
      return reading.value;
    case "unknown":
      return reading.reported;
    case "absent":
    case "invalid":
      return null;
  }
}

/**
 * The lock, flattened for a page.
 *
 * Only the engine's own `unlocked` enables a control. An engine that predates the
 * field and a frame whose field is not a boolean are drawn as read only, so a
 * missing answer can never be read as permission.
 *
 * @param reading the decoded lock
 * @returns the page's lock state
 */
function lockOf(reading: PermissionModeLockReading): SessionPermissionModeLock {
  switch (reading.state) {
    case "unlocked":
      return "unlocked";
    case "locked":
      return "locked";
    case "absent":
      return "unreported";
    case "invalid":
      return "unreadable";
  }
}

/** The one field of the caller's bound target this projection needs. */
export interface SessionReadingTarget {
  /** The pair the caller validated against the frame's own scope. */
  readonly pair: SessionSettingsScope;
}

/**
 * Project one matched status onto the page's reading.
 *
 * The scope comes from the caller's validated pair, which is the pair the frame
 * named: `decodeDeviceStatus` refuses a frame that names anything else, so this
 * is not a restatement taken on trust.
 *
 * @param target the validated pair and generation
 * @param status the matched status
 * @returns the reading a page draws
 */
export function readingOf(
  target: SessionReadingTarget,
  status: SessionSettingsStatus,
): SessionSettingsReading {
  return {
    scope: target.pair,
    generation: status.generation,
    permissionMode: status.view.permissionMode,
    permissionModeLock: lockOf(status.view.permissionModeLock),
    rules: ruleListOf(status.view.rules),
    cwd: status.view.cwd,
    cwdRevision: status.view.cwdRevision,
    toolsets: toolsetListOf(status.view.toolsets),
    toolsetPreference: preferenceOfReading(status.view.preference),
  };
}
