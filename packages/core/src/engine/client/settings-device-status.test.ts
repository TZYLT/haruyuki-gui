/**
 * The settings-side device status decode.
 *
 * The cases below pin the four properties the module exists for:
 *
 * - **scope** - a status frame answers for exactly one `(agent_id,
 *   conversation_id)`; another scope is refused, and a frame that names neither
 *   is refused rather than defaulted;
 * - **authority** - only a matching, readable frame is a reading; a rejection is
 *   not a receipt, and the frame's `event_seq`/`idempotency_key` and the caller's
 *   generation survive so the caller can order or discard it;
 * - **missing lists** - the measured permission-rule projection omits the field
 *   when there are no rules, so absence is `none`; an unreadable or over-limit
 *   list is never `none`, and an unreported toolset catalogue is never `empty`;
 * - **bounds** - the rule list, the catalogue and the composed view each have a
 *   ceiling, and exceeding one is a refusal rather than a silent trim.
 *
 * One case reads a tracked engine recording instead of a hand-built payload, so
 * the valid path is proved against the shape the engine actually sent (including
 * the absent rule list and the five-entry catalogue) rather than only against
 * this file's idea of it.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { MergerChange } from "../../merge/types.js";
import type { RuntimeScope } from "./types";
import {
  DEVICE_SETTINGS_MAX_PATH_CHARS,
  DEVICE_SETTINGS_MAX_RULES,
  DEVICE_SETTINGS_MAX_RULE_CHARS,
  DEVICE_SETTINGS_MAX_TOOLSETS,
  DEVICE_SETTINGS_MAX_TOOLSET_TEXT,
  DEVICE_SETTINGS_VIEW_BYTES,
  TOOLSET_NAMES,
  TOOLSET_PREFERENCES,
  decodeDeviceStatus,
} from "./settings-device-status.js";
import type {
  DeviceStatusQuery,
  DeviceStatusReading,
  PermissionRule,
  ToolsetNameCoverage,
  ToolsetPreferenceCoverage,
} from "./settings-device-status.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** One recorded line: the recorder's own wrapper around the engine message. */
type Recorded = { readonly dir?: string; readonly at?: number; readonly msg?: unknown };

const RECORDINGS = new URL("../../../../../fixtures/engine/recordings/", import.meta.url);

/** A plain object, or `null`; the same narrow `asRecord` gives the module. */
function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** A required non-empty string on a fixture record. */
function textOf(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key];

  if (typeof value !== "string" || value === "") {
    throw new Error(`the fixture carries no ${key}`);
  }

  return value;
}

/** Every recorded line of one file, in order. */
function readRecording(file: string): Recorded[] {
  const text = readFileSync(new URL(file, RECORDINGS), "utf8");

  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Recorded);
}

/**
 * The first recorded engine message that carries a device status.
 *
 * The event's own name is not written here: a wire id is vocabulary this
 * directory's scan rejects, and the payload key is the shape the decoder reads.
 */
function recordedStatus(): Record<string, unknown> {
  for (const frame of readRecording("approval.jsonl")) {
    if (frame.dir !== "s2c") {
      continue;
    }

    const message = objectOf(frame.msg);

    if (message !== null && objectOf(message["device_status"]) !== null) {
      return message;
    }
  }

  throw new Error("the recording carries no device status message");
}

/** The one scope every hand-built fixture uses. */
const RUNTIME: RuntimeScope = { agent_id: "agent-a", conversation_id: "conversation-a" };

/** A query for {@link RUNTIME} in generation 1. */
const QUERY = { scope: RUNTIME, generation: 1 } as const;

/** A merged change of the device kind, carrying `value` as the engine message. */
function changeOf(
  value: unknown,
  kind: "state.device" | "state.loop" = "state.device",
): MergerChange {
  return {
    kind,
    authorAgentId: "agent-a",
    runtimeAgentId: "agent-a",
    subagentId: null,
    conversationId: "conversation-a",
    at: 1,
    value,
  };
}

/** One engine message with a payload and the scope/sequence header fields. */
function messageOf(
  payload: unknown,
  runtime: unknown = RUNTIME,
  eventSeq: unknown = 9,
  idempotencyKey: unknown = "status:9:fixture",
): Record<string, unknown> {
  return {
    device_status: payload,
    runtime,
    event_seq: eventSeq,
    idempotency_key: idempotencyKey,
  };
}

/** The authoritative arm, or a failed test with the refusal that came back. */
function decoded(
  change: MergerChange,
  query: { readonly scope: RuntimeScope; readonly generation: number } = QUERY,
): Extract<DeviceStatusReading, { outcome: "authoritative" }> {
  const reading = decodeDeviceStatus(change, query);

  if (reading.outcome !== "authoritative") {
    throw new Error(`expected an authoritative reading, got ${reading.problem}`);
  }

  return reading;
}

/** Four rules covering every type and scope the projection can carry. */
const RULES: readonly PermissionRule[] = [
  { rule: "Write(./project-allowed.txt)", type: "allow", scope: "project" },
  { rule: "Bash(npm publish:*)", type: "ask", scope: "local" },
  { rule: "Read(./profile-user-rule.txt)", type: "deny", scope: "user" },
  { rule: "Write(./cwd-a-file.txt)", type: "alwaysAsk", scope: "session" },
];

/** A repeated rule, for the over-limit cases. */
function repeatRule(index: number, text: string): PermissionRule {
  return {
    rule: `${String(index)}:${text}`.slice(0, DEVICE_SETTINGS_MAX_RULE_CHARS),
    type: "allow",
    scope: "user",
  };
}

/* ------------------------------------------------------------------------- */
/* Contract coverage, checked by the compiler                                */
/* ------------------------------------------------------------------------- */

// If the contract gains a preference or a concrete name that the exported
// tuples do not list, these two assignments stop compiling. A runtime count
// check cannot see a type-level addition; this can.
const preferenceCoverage: ToolsetPreferenceCoverage = true;
const nameCoverage: ToolsetNameCoverage = true;

describe("the toolset ids come from the contract", () => {
  it("names every preference and every concrete preset", () => {
    expect(preferenceCoverage).toBe(true);
    expect(nameCoverage).toBe(true);
    expect([...TOOLSET_PREFERENCES]).toEqual(["auto", "codex", "default", "letta", "none"]);
    expect([...TOOLSET_NAMES]).toEqual(["codex", "default", "letta", "none"]);
  });

  it("pins the bounds a status decode relies on", () => {
    expect(DEVICE_SETTINGS_MAX_RULES).toBe(128);
    expect(DEVICE_SETTINGS_MAX_RULE_CHARS).toBe(512);
    expect(DEVICE_SETTINGS_MAX_TOOLSETS).toBe(32);
    expect(DEVICE_SETTINGS_MAX_TOOLSET_TEXT).toBe(160);
    expect(DEVICE_SETTINGS_MAX_PATH_CHARS).toBe(512);
    expect(DEVICE_SETTINGS_VIEW_BYTES).toBe(8 * 1024);
    // The settings chain is deliberately not the session projection's 512-byte
    // row; reusing that ceiling would refuse every real rule list.
    expect(DEVICE_SETTINGS_VIEW_BYTES).toBeGreaterThan(512);
  });
});

/* ------------------------------------------------------------------------- */
/* The recorded valid path                                                   */
/* ------------------------------------------------------------------------- */

describe("a recorded device status is authoritative for its own scope", () => {
  const message = recordedStatus();
  const payload = objectOf(message["device_status"]) ?? {};
  const runtime = objectOf(message["runtime"]);
  const scope: RuntimeScope = {
    agent_id: textOf(runtime, "agent_id"),
    conversation_id: textOf(runtime, "conversation_id"),
  };
  const reading = decoded(changeOf(message), { scope, generation: 7 });

  it("carries the caller's generation and the frame's ordering facts", () => {
    expect(reading.generation).toBe(7);
    expect(reading.scope).toEqual(scope);
    expect(reading.eventSeq).toBe(message["event_seq"]);
    expect(reading.idempotencyKey).toBe(message["idempotency_key"]);
  });

  it("keeps exactly the settings fields", () => {
    expect(Object.keys(reading.view).sort()).toEqual([
      "currentToolset",
      "cwd",
      "cwdRevision",
      "permissionMode",
      "permissionModeLock",
      "preference",
      "rules",
      "toolsets",
    ]);
  });

  it("reads the mode, directory and revision from the payload", () => {
    expect(reading.view.permissionMode).toBe(payload["current_permission_mode"]);
    expect(reading.view.cwd).toBe(payload["current_working_directory"]);
    expect(reading.view.cwdRevision).toBe(payload["cwd_revision"]);
  });

  it("takes a status that predates the lock field as not permitting a write", () => {
    expect("permission_mode_locked" in payload).toBe(false);
    expect(reading.view.permissionModeLock).toEqual({ state: "absent" });
  });

  it("takes the measured absent rule list as no rules, not as unreadable", () => {
    // The tracked frame was recorded with an empty projection: the engine omits
    // the field rather than sending `[]`.
    expect("permission_rules" in payload).toBe(false);
    expect(reading.view.rules).toEqual({ state: "none", reported: "absent" });
  });

  it("reads the whole five-entry catalogue, preserving the engine's order", () => {
    const listed = payload["available_toolsets"];

    expect(Array.isArray(listed)).toBe(true);
    if (!Array.isArray(listed)) {
      throw new Error("the recorded payload names no catalogue");
    }

    expect(reading.view.toolsets.state).toBe("listed");
    if (reading.view.toolsets.state !== "listed") {
      throw new Error("the recorded catalogue did not decode");
    }

    expect(reading.view.toolsets.toolsets.map((option) => option.id)).toEqual(
      listed.map((entry) => objectOf(entry)?.["id"]),
    );
    expect(reading.view.toolsets.toolsets.every((option) => option.known)).toBe(true);
    expect(reading.view.toolsets.toolsets.every((option) => option.featured !== null)).toBe(true);
  });

  it("keeps the preference known and the unresolved concrete preset absent", () => {
    expect(reading.view.preference).toEqual({
      state: "known",
      value: payload["current_toolset_preference"],
    });
    expect(payload["current_toolset"]).toBeNull();
    expect(reading.view.currentToolset).toEqual({ state: "absent" });
  });

  it("fits the settings budget, which is not the session projection's", () => {
    const bytes = Buffer.byteLength(JSON.stringify(reading.view), "utf8");

    console.log(`recorded settings view: ${bytes} B (budget ${DEVICE_SETTINGS_VIEW_BYTES} B)`);

    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(DEVICE_SETTINGS_VIEW_BYTES);
  });
});

/* ------------------------------------------------------------------------- */
/* The permission-mode lock                                                  */
/* ------------------------------------------------------------------------- */

describe("the mode lock says whether a tier may change", () => {
  it("reads a boolean as the engine's own answer", () => {
    expect(
      decoded(changeOf(messageOf({ permission_mode_locked: true }))).view.permissionModeLock,
    ).toEqual({ state: "locked" });
    expect(
      decoded(changeOf(messageOf({ permission_mode_locked: false }))).view.permissionModeLock,
    ).toEqual({ state: "unlocked" });
  });

  it("keeps an absent field apart from a false one", () => {
    expect(decoded(changeOf(messageOf({}))).view.permissionModeLock).toEqual({ state: "absent" });
  });

  it("refuses a lock that is not a boolean instead of coercing it", () => {
    for (const value of ["false", 0, 1, null, {}]) {
      expect(
        decoded(changeOf(messageOf({ permission_mode_locked: value }))).view.permissionModeLock,
        String(value),
      ).toEqual({ state: "invalid" });
    }
  });

  it("does not let the lock hide the tier it belongs to", () => {
    const reading = decoded(
      changeOf(messageOf({ current_permission_mode: "standard", permission_mode_locked: true })),
    );

    expect(reading.view.permissionMode).toBe("standard");
    expect(reading.view.permissionModeLock).toEqual({ state: "locked" });
  });
});

/* ------------------------------------------------------------------------- */
/* Scope and event acceptance                                                */
/* ------------------------------------------------------------------------- */

describe("scope is matched exactly, never defaulted", () => {
  const message = messageOf({});

  it("refuses a status frame for another conversation", () => {
    const reading = decodeDeviceStatus(changeOf(message), {
      scope: { agent_id: "agent-a", conversation_id: "conversation-b" },
      generation: 1,
    });

    expect(reading).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "scope-mismatch",
      observedScope: RUNTIME,
    });
  });

  it("refuses a status frame for another agent", () => {
    const reading = decodeDeviceStatus(changeOf(message), {
      scope: { agent_id: "agent-b", conversation_id: "conversation-a" },
      generation: 1,
    });

    expect(reading).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "scope-mismatch",
      observedScope: RUNTIME,
    });
  });

  it("refuses a frame that names no conversation instead of using the merger's default", () => {
    const unscoped = messageOf({}, { agent_id: "agent-a" });

    expect(decodeDeviceStatus(changeOf(unscoped), QUERY)).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "no-scope",
      observedScope: null,
    });
  });

  it("refuses a frame with no runtime block at all", () => {
    const unscoped = { device_status: {} };

    expect(decodeDeviceStatus(changeOf(unscoped), QUERY)).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "no-scope",
      observedScope: null,
    });
  });

  it("accepts only the device change kind", () => {
    expect(decodeDeviceStatus(changeOf(message, "state.loop"), QUERY)).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "not-a-device-change",
      observedScope: null,
    });
  });

  it("refuses an unusable query rather than matching on half of it", () => {
    const cases: readonly (readonly [DeviceStatusQuery, number | null])[] = [
      [{ scope: { agent_id: null, conversation_id: "conversation-a" }, generation: 1 }, 1],
      [{ scope: { agent_id: "agent-a", conversation_id: "" }, generation: 1 }, 1],
      [{ scope: RUNTIME, generation: -1 }, null],
      [{ scope: RUNTIME, generation: 1.5 }, null],
    ];

    for (const [query, generation] of cases) {
      expect(decodeDeviceStatus(changeOf(message), query)).toEqual({
        outcome: "rejected",
        generation,
        problem: "invalid-query",
        observedScope: null,
      });
    }
  });
});

/* ------------------------------------------------------------------------- */
/* Shapes that must not throw                                                */
/* ------------------------------------------------------------------------- */

describe("a change that cannot be read is a code, not a throw", () => {
  it("refuses a value that is not an object", () => {
    expect(decodeDeviceStatus(changeOf("not an object"), QUERY)).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "no-payload",
      observedScope: null,
    });
  });

  it("refuses a message with no device status member", () => {
    expect(decodeDeviceStatus(changeOf({ runtime: RUNTIME }), QUERY)).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "no-payload",
      observedScope: RUNTIME,
    });
  });

  it("refuses a device status that is not an object", () => {
    expect(
      decodeDeviceStatus(changeOf({ device_status: "nope", runtime: RUNTIME }), QUERY),
    ).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "no-payload",
      observedScope: RUNTIME,
    });
  });

  it("survives a payload whose property access throws", () => {
    const hostile: Record<string, unknown> = { runtime: RUNTIME };

    Object.defineProperty(hostile, "device_status", {
      enumerable: true,
      get() {
        throw new Error("hostile getter");
      },
    });

    expect(decodeDeviceStatus(changeOf(hostile), QUERY)).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "unreadable",
      observedScope: null,
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

describe("permission rules", () => {
  it("reads a reported list in the engine's order", () => {
    const reading = decoded(changeOf(messageOf({ permission_rules: RULES })));

    expect(reading.view.rules).toEqual({ state: "listed", rules: RULES });
  });

  it("reads an explicit empty list as none and keeps how the engine said it", () => {
    const reading = decoded(changeOf(messageOf({ permission_rules: [] })));

    expect(reading.view.rules).toEqual({ state: "none", reported: "empty" });
  });

  it("never turns a malformed list into none", () => {
    const cases: readonly (readonly [unknown, string])[] = [
      ["allow", "shape"],
      [[null], "entry"],
      [[{ rule: "Read(./x)", type: "bogus", scope: "user" }], "unknown-type"],
      [[{ rule: "Read(./x)", type: "allow", scope: "elsewhere" }], "unknown-scope"],
      [[{ rule: "", type: "allow", scope: "user" }], "rule"],
      [
        [{ rule: "x".repeat(DEVICE_SETTINGS_MAX_RULE_CHARS + 1), type: "allow", scope: "user" }],
        "rule",
      ],
    ];

    for (const [value, reason] of cases) {
      const reading = decoded(changeOf(messageOf({ permission_rules: value })));
      expect(reading.view.rules).toEqual({ state: "invalid", reason });
      expect(reading.view.rules.state).not.toBe("none");
    }
  });

  it("refuses an over-limit list instead of trimming it", () => {
    const rules = Array.from({ length: DEVICE_SETTINGS_MAX_RULES + 1 }, (_, index) =>
      repeatRule(index, "Read(./f)"),
    );
    const reading = decoded(changeOf(messageOf({ permission_rules: rules })));

    expect(reading.view.rules).toEqual({
      state: "oversized",
      count: DEVICE_SETTINGS_MAX_RULES + 1,
      limit: DEVICE_SETTINGS_MAX_RULES,
    });
    expect(reading.view.rules.state).not.toBe("none");
  });
});

/* ------------------------------------------------------------------------- */
/* Toolsets                                                                  */
/* ------------------------------------------------------------------------- */

describe("the toolset catalogue", () => {
  it("keeps an id this build does not know instead of dropping it", () => {
    const reading = decoded(
      changeOf(
        messageOf({
          available_toolsets: [
            { id: "default", display_name: "Claude", label: "Claude", description: "Preset" },
            { id: "future-toolset" },
          ],
        }),
      ),
    );

    expect(reading.view.toolsets.state).toBe("listed");
    if (reading.view.toolsets.state !== "listed") {
      throw new Error("the catalogue did not decode");
    }

    expect(reading.view.toolsets.toolsets.map((option) => [option.id, option.known])).toEqual([
      ["default", true],
      ["future-toolset", false],
    ]);
  });

  it("keeps absence and an explicit empty list apart", () => {
    expect(decoded(changeOf(messageOf({}))).view.toolsets).toEqual({ state: "absent" });
    expect(decoded(changeOf(messageOf({ available_toolsets: [] }))).view.toolsets).toEqual({
      state: "empty",
    });
  });

  it("never turns a malformed catalogue into empty", () => {
    const cases: readonly (readonly [unknown, string])[] = [
      ["none", "shape"],
      [[42], "entry"],
      [[{ id: "" }], "entry"],
      [[{ id: "default" }, { id: "default" }], "duplicate-id"],
    ];

    for (const [value, reason] of cases) {
      const reading = decoded(changeOf(messageOf({ available_toolsets: value })));

      expect(reading.view.toolsets).toEqual({ state: "invalid", reason });
      expect(reading.view.toolsets.state).not.toBe("empty");
    }
  });

  it("refuses an over-limit catalogue instead of trimming it", () => {
    const toolsets = Array.from({ length: DEVICE_SETTINGS_MAX_TOOLSETS + 1 }, (_, index) => ({
      id: `toolset-${String(index)}`,
    }));
    const reading = decoded(changeOf(messageOf({ available_toolsets: toolsets })));

    expect(reading.view.toolsets).toEqual({
      state: "oversized",
      count: DEVICE_SETTINGS_MAX_TOOLSETS + 1,
      limit: DEVICE_SETTINGS_MAX_TOOLSETS,
    });
    expect(reading.view.toolsets.state).not.toBe("empty");
  });

  it("keeps an unknown preference visible and an invalid one refused", () => {
    expect(
      decoded(changeOf(messageOf({ current_toolset_preference: "future-toolset" }))).view
        .preference,
    ).toEqual({ state: "unknown", reported: "future-toolset" });
    expect(decoded(changeOf(messageOf({ current_toolset_preference: 7 }))).view.preference).toEqual(
      {
        state: "invalid",
      },
    );
    expect(decoded(changeOf(messageOf({}))).view.preference).toEqual({ state: "absent" });
  });

  it("reads a concrete preset and treats a wire null as none resolved", () => {
    expect(
      decoded(changeOf(messageOf({ current_toolset: "default" }))).view.currentToolset,
    ).toEqual({ state: "known", value: "default" });
    expect(
      decoded(changeOf(messageOf({ current_toolset: "future-toolset" }))).view.currentToolset,
    ).toEqual({ state: "unknown", reported: "future-toolset" });
    expect(decoded(changeOf(messageOf({ current_toolset: null }))).view.currentToolset).toEqual({
      state: "absent",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The composed view                                                         */
/* ------------------------------------------------------------------------- */

describe("the composed settings view", () => {
  it("keeps an unknown mode, a long path and a bad revision as null", () => {
    const reading = decoded(
      changeOf(
        messageOf({
          current_permission_mode: "bogus-mode",
          current_working_directory: "x".repeat(DEVICE_SETTINGS_MAX_PATH_CHARS + 1),
          cwd_revision: 1.5,
        }),
      ),
    );

    expect(reading.view.permissionMode).toBeNull();
    expect(reading.view.cwd).toBeNull();
    expect(reading.view.cwdRevision).toBeNull();
  });

  it("refuses a view over the byte budget rather than truncating a list", () => {
    // Each rule is within the text bound and the list is within the count bound;
    // together they exceed the view budget. The refusal must not degrade into an
    // authoritative reading with an empty rule list.
    const rules = Array.from({ length: DEVICE_SETTINGS_MAX_RULES }, (_, index) =>
      repeatRule(index, "x".repeat(DEVICE_SETTINGS_MAX_RULE_CHARS)),
    );
    const reading = decodeDeviceStatus(changeOf(messageOf({ permission_rules: rules })), QUERY);

    expect(reading).toEqual({
      outcome: "rejected",
      generation: 1,
      problem: "oversized",
      observedScope: RUNTIME,
    });
  });
});
