/**
 * The engine's device status, decoded for the settings surface and nothing else.
 *
 * ## Why a second reader exists
 *
 * The session contract already projects this payload onto eight fields under a
 * 512-byte ceiling (`session/device.ts`). That projection is what a conversation
 * view draws, and it is deliberately not enough for settings: the permission-rule
 * list and the toolset catalogue are the two payload parts a settings page has to
 * show, and both are too large for a 512-byte row. So this module is the separate,
 * larger, read-only chain. It does not change the session projection, no caller
 * should feed one from the other, and the two byte ceilings are unrelated
 * numbers with unrelated jobs.
 *
 * ## What "authoritative" means here
 *
 * A device state change has no request/reply pairing: it is acknowledged only by
 * a later status frame for the same runtime scope. A reading is therefore
 * authoritative when the change is a device state change, the frame names the
 * exact `(agent_id, conversation_id)` that was asked for, and the payload
 * decodes. A caller that gets no authoritative reading has no confirmation; that
 * is its own "unconfirmed" state, and a rejection is not a receipt.
 *
 * ## The permission-mode lock gates a write; it is not a write
 *
 * The payload carries `permission_mode_locked`, and that field is the only
 * statement that a tier may be changed here: `unlocked` permits a write, `locked`
 * refuses one, and an engine that predates the field (`absent`) or sent something
 * that is not a boolean is refused exactly like `locked`. Reading the lock is the
 * whole job here; this module never decides what to do with it.
 *
 * ## Scope comes from the frame, not from the merger's default
 *
 * `MergerChange.conversationId` is the merger's *fallback*: a frame that names no
 * conversation lands under the connection default. Matching on that would let a
 * status frame for another conversation (or for no conversation) answer a
 * question about the selected one, which is the cross-conversation echo the
 * settings surface exists to avoid. The runtime block inside the frame's own
 * value is used instead, and a frame that does not name both ids is refused
 * rather than defaulted.
 *
 * ## Determinism, not guessing
 *
 * The reading carries the connection generation the caller stamped, the frame's
 * own `event_seq` and `idempotency_key` when present, and the payload's
 * `cwd_revision`. A caller compares those with what it already holds. This module
 * never orders frames, never deduplicates, remembers no previous reading and
 * sends nothing; it is a pure decode over one change.
 *
 * ## Missing lists are facts, not empty lists
 *
 * The permission-rule list is absent from the payload when the engine projects no
 * rules (measured), so absence there means "no rules" and is reported as such.
 * The toolset catalogue is different: absence means the engine did not report
 * one, and an array this build cannot read is not an empty catalogue either.
 * Every list failure keeps its own state, so an unreadable, malformed or
 * over-limit list can never be drawn as "none available".
 */

import type { CapabilityOutput } from "@haruyuki/protocol";

import { asRecord, readSeq, readString } from "../../merge/envelope.js";
import type { MergerChange } from "../../merge/types.js";
import { asPermissionMode } from "../permission-mode.js";
import type { PermissionMode } from "../permission-mode.js";
import type { RuntimeScope } from "./types";

/* ------------------------------------------------------------------------- */
/* The two enums, taken from the contract rather than restated               */
/* ------------------------------------------------------------------------- */

/** One `toolset.update` answer, the contract's own row. */
type ToolsetOutput = CapabilityOutput<"toolset.update">;

/**
 * A toolset preference the engine accepts, derived from the capability row.
 *
 * Deriving it means a rename in the contract breaks this file instead of leaving
 * a second spelling that silently stops matching.
 */
export type ToolsetPreference = NonNullable<ToolsetOutput["current_toolset_preference"]>;

/** A concrete toolset preset, derived from the same row. */
export type ToolsetName = NonNullable<ToolsetOutput["current_toolset"]>;

/**
 * The preference ids the engine can list, in the order the allow-list is checked.
 *
 * `satisfies` makes a contract member that this list does not contain a compile
 * error only in one direction; {@link ToolsetPreferenceCoverage} closes the other
 * and is asserted by the tests. The values are the measured catalogue ids: a
 * preference may be `auto`, while `current_toolset` names a concrete preset or
 * nothing at all.
 */
export const TOOLSET_PREFERENCES = [
  "auto",
  "codex",
  "default",
  "letta",
  "none",
] as const satisfies readonly ToolsetPreference[];

/** Compile-time proof that {@link TOOLSET_PREFERENCES} names every preference. */
export type ToolsetPreferenceCoverage =
  Exclude<ToolsetPreference, (typeof TOOLSET_PREFERENCES)[number]> extends never ? true : never;

/** The concrete toolset names, the subset of preferences that is not `auto`. */
export const TOOLSET_NAMES = [
  "codex",
  "default",
  "letta",
  "none",
] as const satisfies readonly ToolsetName[];

/** Compile-time proof that {@link TOOLSET_NAMES} names every concrete preset. */
export type ToolsetNameCoverage =
  Exclude<ToolsetName, (typeof TOOLSET_NAMES)[number]> extends never ? true : never;

/** The preference ids as a lookup; `satisfies` above keeps the tuple honest. */
const PREFERENCE_IDS: ReadonlySet<string> = new Set(TOOLSET_PREFERENCES);

/** The concrete presets as a lookup. */
const TOOLSET_IDS: ReadonlySet<string> = new Set(TOOLSET_NAMES);

/* ------------------------------------------------------------------------- */
/* Bounds                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * The most rules one reading may carry.
 *
 * The measured projection is a handful of rules; a settings home with a hundred
 * project rules is already unusual. The ceiling exists so one hostile or
 * generated file cannot turn a status frame into an unbounded copy, not to be a
 * product limit: a longer list is refused as `oversized`, never trimmed to the
 * first N, because a partial rule list is a security statement that is wrong.
 */
export const DEVICE_SETTINGS_MAX_RULES = 128;

/** The longest rule text kept; a longer one makes the list unreadable. */
export const DEVICE_SETTINGS_MAX_RULE_CHARS = 512;

/**
 * The most catalogue entries one reading may carry.
 *
 * The engine lists five; the ceiling leaves room for a few releases of growth
 * without letting a malformed frame allocate without bound.
 */
export const DEVICE_SETTINGS_MAX_TOOLSETS = 32;

/** The longest id or descriptive text kept on one catalogue entry. */
export const DEVICE_SETTINGS_MAX_TOOLSET_TEXT = 160;

/** The longest working directory kept; a longer path is reported as unreadable. */
export const DEVICE_SETTINGS_MAX_PATH_CHARS = 512;

/**
 * The largest the decoded settings view may be, in UTF-8 bytes.
 *
 * This is the separate settings chain's own budget, not the 512-byte session
 * projection and not the 16 KB control-frame limit: a caller still has to wrap
 * this view in its own frame. Eight kilobytes leaves the envelope and a rule
 * list of realistic size together, and a view over it is refused rather than
 * truncated - a half-drawn rule list is a settings screen that is wrong without
 * saying so.
 */
export const DEVICE_SETTINGS_VIEW_BYTES = 8 * 1024;

/* ------------------------------------------------------------------------- */
/* Permission rules                                                          */
/* ------------------------------------------------------------------------- */

/** Rule types the engine projects (measured). */
export type PermissionRuleType = "allow" | "alwaysAsk" | "ask" | "deny";

/** Scopes a rule can belong to (measured; `session` is memory-only). */
export type PermissionRuleScope = "local" | "project" | "session" | "user";

/** One read-only permission rule, exactly as the projection names it. */
export interface PermissionRule {
  /** The engine's own rule text, e.g. a tool and a pattern. */
  readonly rule: string;
  /** Whether the rule allows, denies or asks. */
  readonly type: PermissionRuleType;
  /** Which settings layer the rule came from. */
  readonly scope: PermissionRuleScope;
}

/** Why a rule list produced no entries. */
export type PermissionRulesProblem =
  /** The field is not an array. */
  | "shape"
  /** An entry is not an object. */
  | "entry"
  /** An entry's rule text is absent, empty or over the bound. */
  | "rule"
  /** An entry's type is not one of the four the engine projects. */
  | "unknown-type"
  /** An entry's scope is not one of the four the engine projects. */
  | "unknown-scope";

/**
 * The permission-rule projection.
 *
 * `none` is a positive statement, and `reported` records how the engine said it:
 * the measured projection omits the field when there are no rules, while an
 * explicit empty array is also read as none. Every other outcome is a distinct
 * refusal, so "the engine listed nothing" and "this build could not read the
 * list" cannot collapse into the same empty screen.
 */
export type PermissionRules =
  | { readonly state: "none"; readonly reported: "absent" | "empty" }
  | { readonly state: "listed"; readonly rules: readonly PermissionRule[] }
  | { readonly state: "invalid"; readonly reason: PermissionRulesProblem }
  | { readonly state: "oversized"; readonly count: number; readonly limit: number };

/* ------------------------------------------------------------------------- */
/* Toolset catalogue                                                         */
/* ------------------------------------------------------------------------- */

/** One entry of `available_toolsets`, projected. */
export interface ToolsetOption {
  /** The engine's id; not narrowed, so a newer id is still shown as itself. */
  readonly id: string;
  /** Whether this build recognises the id as a toolset preference. */
  readonly known: boolean;
  /** Human-readable name, when the engine sent one this build can keep. */
  readonly displayName: string | null;
  /** Short label, when reported. */
  readonly label: string | null;
  /** Description, when reported. */
  readonly description: string | null;
  /** Whether the engine features it, when reported. */
  readonly featured: boolean | null;
}

/** Why a catalogue produced no entries. */
export type ToolsetCatalogProblem =
  /** The field is present but not an array. */
  | "shape"
  /** An entry is not an object, or its id is absent or over the bound. */
  | "entry"
  /** Two entries name the same id, so the catalogue cannot be shown unambiguously. */
  | "duplicate-id";

/**
 * The toolset catalogue.
 *
 * `absent` is "the engine did not report a catalogue on this frame", which is
 * not the same fact as `empty` ("the engine reported that it offers none") and
 * is never drawn as an empty list. `invalid` and `oversized` are refusals, not
 * empty results: the caller must show that the catalogue could not be read
 * rather than that there is nothing to choose.
 */
export type ToolsetCatalog =
  | { readonly state: "listed"; readonly toolsets: readonly ToolsetOption[] }
  | { readonly state: "empty" }
  | { readonly state: "absent" }
  | { readonly state: "invalid"; readonly reason: ToolsetCatalogProblem }
  | { readonly state: "oversized"; readonly count: number; readonly limit: number };

/** One preference reading, keeping "not reported" apart from "not recognised". */
export type ToolsetPreferenceReading =
  | { readonly state: "known"; readonly value: ToolsetPreference }
  | { readonly state: "absent" }
  /** A string this build does not know; kept verbatim so a newer engine is visible. */
  | { readonly state: "unknown"; readonly reported: string }
  /** Not a string, empty, or over the text bound. */
  | { readonly state: "invalid" };

/** One concrete-toolset reading; `null` on the wire means no preset was resolved. */
export type ToolsetNameReading =
  | { readonly state: "known"; readonly value: ToolsetName }
  | { readonly state: "absent" }
  | { readonly state: "unknown"; readonly reported: string }
  | { readonly state: "invalid" };

/* ------------------------------------------------------------------------- */
/* The view and the reading                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The engine's permission-mode lock, read off the same payload.
 *
 * `unlocked` is the only arm that permits a mode write; every other arm means
 * "this build cannot prove the tier may be changed here", and the settings
 * surface stays read only for it. The arms are kept apart rather than collapsed
 * into a boolean because the sentences differ: an engine that pins the tier, an
 * engine that predates the field, and a frame that carried something other than
 * a boolean are three different facts, and none of them is "unlocked".
 */
export type PermissionModeLockReading =
  | { readonly state: "unlocked" }
  | { readonly state: "locked" }
  /** The payload did not carry the field: an engine older than the lock. */
  | { readonly state: "absent" }
  /** The field was present but not a boolean. */
  | { readonly state: "invalid" };

/**
 * The settings facts one device status carries.
 *
 * This is deliberately not the session contract's device entity. It has the
 * fields a settings page draws - mode, directory, revision, rules, catalogue,
 * preference - and none of the session row's flags, counts or loop state.
 */
export interface DeviceSettingsView {
  /** The current permission mode, or `null` when absent or not recognised. */
  readonly permissionMode: PermissionMode | null;
  /** Whether the engine would accept a mode write for this scope. */
  readonly permissionModeLock: PermissionModeLockReading;
  /** The effective working directory, or `null` when absent or over the bound. */
  readonly cwd: string | null;
  /** The listener-wide cwd revision, or `null` when absent or not a counter. */
  readonly cwdRevision: number | null;
  /** The read-only permission rules (see {@link PermissionRules}). */
  readonly rules: PermissionRules;
  /** The offered toolset catalogue (see {@link ToolsetCatalog}). */
  readonly toolsets: ToolsetCatalog;
  /** The recorded preference (see {@link ToolsetPreferenceReading}). */
  readonly preference: ToolsetPreferenceReading;
  /** The concrete preset the preference resolved to, when the engine named one. */
  readonly currentToolset: ToolsetNameReading;
}

/** What the caller asks to decode. */
export interface DeviceStatusQuery {
  /**
   * The runtime scope the reading must belong to, in the wire's own spelling.
   *
   * Both ids must be present: a status frame answers for exactly one
   * `(agent_id, conversation_id)`, and an unbound query would match the
   * merger's default conversation by accident.
   */
  readonly scope: RuntimeScope;
  /**
   * The caller's connection generation at capture time.
   *
   * Stamped by the caller, not read from the frame: the engine has no generation
   * number on the wire, and only the connection owner knows when a boundary was
   * crossed. A reading from an older generation must be discarded after a
   * rebind.
   */
  readonly generation: number;
}

/** Why a change produced no authoritative reading. */
export type DeviceStatusProblem =
  /** The change is not a device state change; the caller handed in another kind. */
  | "not-a-device-change"
  /** The query itself is unusable: no bound agent, no conversation, or no generation. */
  | "invalid-query"
  /** The value or its `device_status` member is not an object. */
  | "no-payload"
  /** The frame does not name both `agent_id` and `conversation_id`. */
  | "no-scope"
  /** The frame names a scope other than the one asked for. */
  | "scope-mismatch"
  /** The decoded view would exceed {@link DEVICE_SETTINGS_VIEW_BYTES}. */
  | "oversized"
  /** Reading the change threw; a hostile object can do that and must not escape. */
  | "unreadable";

/**
 * The outcome of one change.
 *
 * Branch on `outcome`: `authoritative` is the only arm that carries a view and
 * the only one a settings page may draw. `rejected` is a refusal, not a receipt:
 * a caller waiting for confirmation keeps waiting.
 */
export type DeviceStatusReading =
  | {
      readonly outcome: "authoritative";
      /** The connection generation the caller stamped on the query. */
      readonly generation: number;
      /** The frame's `event_seq`, or `null` when the frame carried none. */
      readonly eventSeq: number | null;
      /** The frame's `idempotency_key`, or `null` when it carried none. */
      readonly idempotencyKey: string | null;
      /** The exact scope the frame named, already known to match the query. */
      readonly scope: RuntimeScope;
      /** The bounded settings view. */
      readonly view: DeviceSettingsView;
    }
  | {
      readonly outcome: "rejected";
      /** The query's generation when it was usable, otherwise `null`. */
      readonly generation: number | null;
      readonly problem: DeviceStatusProblem;
      /** The scope the frame named, when it named a usable one. */
      readonly observedScope: RuntimeScope | null;
    };

/* ------------------------------------------------------------------------- */
/* Reading one change                                                        */
/* ------------------------------------------------------------------------- */

/** A non-empty string of at most `max` characters, or `null`. */
function readBoundedText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

/** A scope with both ids present, or `null`. Empty ids are absent, not defaults. */
function scopeOf(value: unknown): RuntimeScope | null {
  const record = asRecord(value);

  if (record === null) {
    return null;
  }

  const agentId = readString(record["agent_id"]);
  const conversationId = readString(record["conversation_id"]);

  if (agentId === null || conversationId === null) {
    return null;
  }

  return { agent_id: agentId, conversation_id: conversationId };
}

/** Exact scope equality; both fields are non-null after {@link scopeOf}. */
function sameScope(left: RuntimeScope, right: RuntimeScope): boolean {
  return left.agent_id === right.agent_id && left.conversation_id === right.conversation_id;
}

/** One preference id this build knows, or `null` for everything else. */
function preferenceOf(value: unknown): ToolsetPreference | null {
  return typeof value === "string" && PREFERENCE_IDS.has(value)
    ? (value as ToolsetPreference)
    : null;
}

/** One concrete preset this build knows, or `null`. */
function toolsetNameOf(value: unknown): ToolsetName | null {
  return typeof value === "string" && TOOLSET_IDS.has(value) ? (value as ToolsetName) : null;
}

/** One rule type this build knows, or `null`. */
function ruleTypeOf(value: unknown): PermissionRuleType | null {
  switch (value) {
    case "allow":
    case "alwaysAsk":
    case "ask":
    case "deny":
      return value;
    default:
      return null;
  }
}

/** One rule scope this build knows, or `null`. */
function ruleScopeOf(value: unknown): PermissionRuleScope | null {
  switch (value) {
    case "local":
    case "project":
    case "session":
    case "user":
      return value;
    default:
      return null;
  }
}

/**
 * Read the rule list.
 *
 * Absence is the engine's own spelling of an empty projection, and it is kept
 * distinct from an explicit `[]` only in `reported`; both are `none`. Anything
 * that is present but not a fully readable list is `invalid`/`oversized` rather
 * than `none`, because an empty permission list is a security statement.
 *
 * @param value the payload's `permission_rules` member
 * @returns the list state
 */
function readRules(value: unknown): PermissionRules {
  if (value === undefined) {
    return { state: "none", reported: "absent" };
  }

  if (!Array.isArray(value)) {
    return { state: "invalid", reason: "shape" };
  }

  if (value.length === 0) {
    return { state: "none", reported: "empty" };
  }

  if (value.length > DEVICE_SETTINGS_MAX_RULES) {
    return { state: "oversized", count: value.length, limit: DEVICE_SETTINGS_MAX_RULES };
  }

  const rules: PermissionRule[] = [];

  for (const entry of value) {
    const record = asRecord(entry);

    if (record === null) {
      return { state: "invalid", reason: "entry" };
    }

    const rule = readBoundedText(record["rule"], DEVICE_SETTINGS_MAX_RULE_CHARS);
    if (rule === null) {
      return { state: "invalid", reason: "rule" };
    }

    const type = ruleTypeOf(record["type"]);
    if (type === null) {
      return { state: "invalid", reason: "unknown-type" };
    }

    const scope = ruleScopeOf(record["scope"]);
    if (scope === null) {
      return { state: "invalid", reason: "unknown-scope" };
    }

    rules.push({ rule, type, scope });
  }

  return { state: "listed", rules };
}

/**
 * Read the toolset catalogue.
 *
 * An id this build does not know is kept with `known: false` rather than dropped:
 * a newer engine's catalogue is still a catalogue, and silently removing the
 * entry would report a smaller offer than the engine made. A malformed entry, a
 * duplicate id or a list over the bound refuses the whole catalogue; none of
 * those may read as an empty one.
 *
 * @param value the payload's `available_toolsets` member
 * @returns the catalogue state
 */
function readCatalog(value: unknown): ToolsetCatalog {
  if (value === undefined) {
    return { state: "absent" };
  }

  if (!Array.isArray(value)) {
    return { state: "invalid", reason: "shape" };
  }

  if (value.length === 0) {
    return { state: "empty" };
  }

  if (value.length > DEVICE_SETTINGS_MAX_TOOLSETS) {
    return { state: "oversized", count: value.length, limit: DEVICE_SETTINGS_MAX_TOOLSETS };
  }

  const toolsets: ToolsetOption[] = [];
  const seen = new Set<string>();

  for (const entry of value) {
    const record = asRecord(entry);

    if (record === null) {
      return { state: "invalid", reason: "entry" };
    }

    const id = readBoundedText(record["id"], DEVICE_SETTINGS_MAX_TOOLSET_TEXT);
    if (id === null) {
      return { state: "invalid", reason: "entry" };
    }

    if (seen.has(id)) {
      return { state: "invalid", reason: "duplicate-id" };
    }

    seen.add(id);
    toolsets.push({
      id,
      known: preferenceOf(id) !== null,
      displayName: readBoundedText(record["display_name"], DEVICE_SETTINGS_MAX_TOOLSET_TEXT),
      label: readBoundedText(record["label"], DEVICE_SETTINGS_MAX_TOOLSET_TEXT),
      description: readBoundedText(record["description"], DEVICE_SETTINGS_MAX_TOOLSET_TEXT),
      featured: typeof record["is_featured"] === "boolean" ? record["is_featured"] : null,
    });
  }

  return { state: "listed", toolsets };
}

/** Read the recorded preference, keeping unknown apart from invalid. */
function readPreference(value: unknown): ToolsetPreferenceReading {
  if (value === undefined) {
    return { state: "absent" };
  }

  if (
    typeof value !== "string" ||
    value === "" ||
    value.length > DEVICE_SETTINGS_MAX_TOOLSET_TEXT
  ) {
    return { state: "invalid" };
  }

  const known = preferenceOf(value);

  return known === null ? { state: "unknown", reported: value } : { state: "known", value: known };
}

/** Read the resolved concrete preset; a wire `null` is "none resolved". */
function readToolsetName(value: unknown): ToolsetNameReading {
  if (value === undefined || value === null) {
    return { state: "absent" };
  }

  if (
    typeof value !== "string" ||
    value === "" ||
    value.length > DEVICE_SETTINGS_MAX_TOOLSET_TEXT
  ) {
    return { state: "invalid" };
  }

  const known = toolsetNameOf(value);

  return known === null ? { state: "unknown", reported: value } : { state: "known", value: known };
}

/**
 * Read the permission-mode lock.
 *
 * `absent` and `invalid` are refusals to enable a write, not "unlocked": the
 * engine that pins a tier is the only party that may say the tier is free to
 * change, and silence about it is not permission.
 *
 * @param value the payload's `permission_mode_locked` member
 * @returns the lock reading
 */
function readPermissionModeLock(value: unknown): PermissionModeLockReading {
  if (value === undefined) {
    return { state: "absent" };
  }

  if (typeof value !== "boolean") {
    return { state: "invalid" };
  }

  return value ? { state: "locked" } : { state: "unlocked" };
}

/**
 * Compose the settings view from one device payload.
 *
 * Every field is independent: an unreadable rule list does not hide a readable
 * catalogue, and vice versa. The byte ceiling is applied by {@link
 * decodeDeviceStatus} to the composed view, because it is a property of the whole
 * answer rather than of one field.
 *
 * @param payload the frame's `device_status` object
 * @returns the bounded view
 */
function compose(payload: Record<string, unknown>): DeviceSettingsView {
  return {
    permissionMode: asPermissionMode(payload["current_permission_mode"]),
    permissionModeLock: readPermissionModeLock(payload["permission_mode_locked"]),
    cwd: readBoundedText(payload["current_working_directory"], DEVICE_SETTINGS_MAX_PATH_CHARS),
    cwdRevision: readSeq(payload["cwd_revision"]),
    rules: readRules(payload["permission_rules"]),
    toolsets: readCatalog(payload["available_toolsets"]),
    preference: readPreference(payload["current_toolset_preference"]),
    currentToolset: readToolsetName(payload["current_toolset"]),
  };
}

/** One refused reading; the only constructor so no arm can omit a field. */
function rejected(
  generation: number | null,
  problem: DeviceStatusProblem,
  observedScope: RuntimeScope | null = null,
): DeviceStatusReading {
  return { outcome: "rejected", generation, problem, observedScope };
}

/**
 * Decode one device status change for one runtime scope.
 *
 * The change must be the merger's `state.device` change, whose `value` is the
 * engine's whole message: the runtime block, `event_seq` and `idempotency_key`
 * live there, and the merger's derived fields cannot replace them (see the
 * module header). Every failure is an arm of {@link DeviceStatusReading}; nothing
 * throws, nothing is sent, and no previous reading is consulted.
 *
 * @param change the merged change to decode
 * @param query the scope and connection generation the caller is asking about
 * @returns an authoritative reading, or the reason there is none
 */
export function decodeDeviceStatus(
  change: MergerChange,
  query: DeviceStatusQuery,
): DeviceStatusReading {
  let generation: number | null = null;

  try {
    generation = readSeq(query.generation);

    if (change.kind !== "state.device") {
      return rejected(generation, "not-a-device-change");
    }

    const expected = scopeOf(query.scope);

    if (generation === null || expected === null) {
      return rejected(generation, "invalid-query");
    }

    const message = asRecord(change.value);

    if (message === null) {
      return rejected(generation, "no-payload");
    }

    // Scope first, before the payload is read: a frame about another
    // conversation (or about none) is not this caller's business at all.
    const observed = scopeOf(message["runtime"]);

    if (observed === null) {
      return rejected(generation, "no-scope");
    }

    if (!sameScope(observed, expected)) {
      return rejected(generation, "scope-mismatch", observed);
    }

    const payload = asRecord(message["device_status"]);

    if (payload === null) {
      return rejected(generation, "no-payload", observed);
    }

    const view = compose(payload);

    if (Buffer.byteLength(JSON.stringify(view), "utf8") > DEVICE_SETTINGS_VIEW_BYTES) {
      return rejected(generation, "oversized", observed);
    }

    return {
      outcome: "authoritative",
      generation,
      eventSeq: readSeq(message["event_seq"]),
      idempotencyKey: readString(message["idempotency_key"]),
      scope: observed,
      view,
    };
  } catch {
    // A payload or a query can be a proxy, a throwing getter or a revoked
    // object. The caller is an event callback: costing one reading is the
    // acceptable failure, and the next frame still flows.
    return rejected(generation, "unreadable");
  }
}
