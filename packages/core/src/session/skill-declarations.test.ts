/**
 * Skill declarations: what the device snapshot states, for which target, and
 * when it stops being true.
 *
 * The failure this suite exists to catch is a reading path that treats the
 * available-skill list like the narrower `supported_commands` advertisement:
 * keeping the last answer when a whole snapshot omits the field, letting a late
 * frame from a dead connection revive what a boundary withdrew, or filing one
 * agent's or one conversation's list under another. Each of those draws a skill
 * the runtime never offered on the current target.
 *
 * The corpus is the engine's own: every device frame in
 * `fixtures/engine/recordings` already carries `current_available_skills` with
 * real entries, so the shape is pinned from recorded traffic rather than from a
 * hand-written status payload.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { createEventMerger } from "../merge/event-merger.js";
import type { MergerChange } from "../merge/types.js";
import { createDeviceProjector } from "./device.js";
import {
  createSkillCatalog,
  readAvailableSkillDeclarations,
  SKILL_SOURCES,
  type AvailableSkill,
  type SkillTarget,
} from "./skill-declarations.js";

/** One recorded s2c line. */
type Recorded = { readonly dir?: string; readonly msg?: Record<string, unknown> };

const RECORDINGS = new URL("../../../../fixtures/engine/recordings/", import.meta.url);

/** Every device frame in one recording, in file order. */
function deviceFrames(file: string): Recorded[] {
  const text = readFileSync(new URL(file, RECORDINGS), "utf8");

  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Recorded)
    .filter((frame) => frame.dir === "s2c" && frame.msg?.["type"] === "update_device_status");
}

/** The engine's state out of one recorded frame. */
function stateOf(frame: Recorded): Record<string, unknown> {
  return frame.msg?.["device_status"] as Record<string, unknown>;
}

/** The fields a real engine frame states for a skill. */
function realSkillsOf(frame: Recorded): readonly Record<string, unknown>[] {
  return (stateOf(frame)["current_available_skills"] ?? []) as Record<string, unknown>[];
}

const frames = deviceFrames("approval.jsonl");
const withSkills = frames.filter((frame) => realSkillsOf(frame).length > 0);
const recordedWithSkills = withSkills.reduce((best, frame) =>
  JSON.stringify(stateOf(frame)).length < JSON.stringify(stateOf(best)).length ? frame : best,
);
const BASE = stateOf(recordedWithSkills);

describe("the recorded corpus names the shape this reader is written against", () => {
  it("carries the five fields a declaration is read from", () => {
    const [first] = realSkillsOf(recordedWithSkills);

    expect(first).toBeDefined();
    expect(Object.keys(first ?? {}).sort()).toEqual(
      ["description", "id", "name", "path", "source"].sort(),
    );
    expect(SKILL_SOURCES).toContain(first?.["source"]);
  });
});

/** The recorded status wearing a skill list, as the runtime would send it. */
function messageWith(
  skills: unknown,
  state: Record<string, unknown> = BASE,
): Record<string, unknown> {
  return {
    type: "update_device_status",
    device_status: { ...state, current_available_skills: skills },
  };
}

/** The recorded status with the field absent, as a frame that states none sends it. */
function messageWithout(state: Record<string, unknown> = BASE): Record<string, unknown> {
  const payload = { ...state };
  delete payload["current_available_skills"];

  return { type: "update_device_status", device_status: payload };
}

/** One merger per connection, so consecutive frames keep their event sequence. */
function connection(
  agentId = "agent-local-1",
): (message: Record<string, unknown>, conversationId?: string) => MergerChange {
  const merger = createEventMerger({ agentId });
  let seq = 0;

  return (message, conversationId = "default") => {
    seq += 1;

    const [change] = merger.ingest({
      type: "update_device_status",
      raw: message,
      at: 1_700_000_000_000 + seq,
      envelope: { event_seq: seq, runtime: { agent_id: agentId, conversation_id: conversationId } },
    });

    if (change === undefined) {
      throw new Error("the merger produced no device change");
    }

    return change;
  };
}

const AGENT = "agent-local-1";
const OTHER = "agent-local-2";

/** The declarations one change states, failing the case when it states none. */
function declared(change: MergerChange): readonly AvailableSkill[] {
  const reading = readAvailableSkillDeclarations(change);

  if (reading === null || reading.state !== "declared") {
    throw new Error("expected a declared reading");
  }

  return reading.skills;
}

/** The target a change states, failing the case when it names none. */
function targetOf(change: MergerChange): SkillTarget {
  const reading = readAvailableSkillDeclarations(change);

  if (reading === null) {
    throw new Error("expected a reading");
  }

  return reading.target;
}

/** A change of another kind, to prove it neither clears nor replaces. */
function loopChange(agentId = AGENT, conversationId = "default"): MergerChange {
  return {
    kind: "state.loop",
    authorAgentId: agentId,
    runtimeAgentId: agentId,
    subagentId: null,
    conversationId,
    at: 1,
    value: { loop_status: "WAITING_ON_INPUT" },
  };
}

/** A declared skill with only the fields a case cares about overridden. */
function skill(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "review",
    name: "Review",
    description: "Review a change",
    path: "C:/skills/review/SKILL.md",
    source: "project",
    ...overrides,
  };
}

describe("a declaration is read from the whole device snapshot", () => {
  it("keeps the five stated fields and files them under the scoped target", () => {
    // Red when: the reader drops the source or the path, invents a field, or
    // loses the conversation the frame was scoped to.
    const next = connection();
    const change = next(messageWith([skill()]), "conv-a");

    expect(targetOf(change)).toEqual({ agentId: AGENT, conversationId: "conv-a" });
    expect(declared(change)).toEqual([
      {
        id: "review",
        name: "Review",
        description: "Review a change",
        source: "project",
        path: "C:/skills/review/SKILL.md",
      },
    ]);
  });

  it("reads the recorded list without rewriting it", () => {
    // Red when: the projector renames, reorders or truncates real declarations.
    const next = connection();
    const change = next(recordedWithSkills.msg as Record<string, unknown>);

    const stated = realSkillsOf(recordedWithSkills);
    const rows = declared(change);

    expect(rows).toHaveLength(stated.length);
    expect(rows.map((row) => row.id)).toEqual(stated.map((row) => row["id"]));
    expect(rows.map((row) => row.name)).toEqual(stated.map((row) => row["name"]));
  });

  it("treats optional display fields as absent rather than dropping the skill", () => {
    // Red when: a skill with no path, an unknown source or no description is
    // hidden. None of the three is what the skill is; the id and name are.
    const next = connection();
    const change = next(messageWith([{ id: "bare", name: "Bare", source: "remote", path: 7 }]));

    expect(declared(change)).toEqual([
      { id: "bare", name: "Bare", description: "", source: null, path: null },
    ]);
  });

  it("cuts a description longer than the display budget instead of inventing one", () => {
    const next = connection();
    const long = "x".repeat(900);
    const change = next(messageWith([skill({ description: long })]));

    expect(declared(change)[0]?.description).toHaveLength(500);
  });

  it("drops one unreadable element, never the whole list", () => {
    // Red when: one malformed entry costs the runtime's whole statement.
    const next = connection();
    const change = next(
      messageWith([
        skill({ id: "first" }),
        { name: "No id" },
        { id: "no-name", name: "" },
        "review",
        null,
        skill({ id: "last" }),
      ]),
    );

    expect(declared(change).map((row) => row.id)).toEqual(["first", "last"]);
  });

  it("refuses an id or name that is not displayable identity text", () => {
    const next = connection();
    const change = next(
      messageWith([
        skill({ id: " padded" }),
        skill({ id: "line\nbreak" }),
        skill({ id: "", name: "Empty id" }),
        skill({ id: "x".repeat(201) }),
        skill({ id: "ok", name: "ok" }),
      ]),
    );

    expect(declared(change).map((row) => row.id)).toEqual(["ok"]);
  });

  it("lets a later declaration win while keeping the first position", () => {
    // Red when: a repeated id is shown twice, or the earlier value wins. The
    // runtime's own discovery replaces the value in place.
    const next = connection();
    const change = next(
      messageWith([
        skill({ id: "shared", description: "First" }),
        skill({ id: "other" }),
        skill({ id: "shared", description: "Second" }),
      ]),
    );

    expect(declared(change).map((row) => [row.id, row.description])).toEqual([
      ["shared", "Second"],
      ["other", "Review a change"],
    ]);

    const reading = readAvailableSkillDeclarations(change);

    expect(reading !== null && reading.state === "declared" ? reading.repeated : []).toEqual([
      "shared",
    ]);
  });

  it("stops reading a list past its budget", () => {
    const next = connection();
    const change = next(
      messageWith(Array.from({ length: 201 }, (_, index) => skill({ id: `s-${index}` }))),
    );

    expect(declared(change)).toHaveLength(200);
  });

  it("states an omitted reading when a whole snapshot does not name the field", () => {
    // Red when: omission keeps the previous list. A device frame is complete; a
    // missing field is the runtime saying it has none.
    const next = connection();

    expect(readAvailableSkillDeclarations(next(messageWithout()))).toEqual({
      target: { agentId: AGENT, conversationId: "default" },
      state: "omitted",
    });
  });

  it("states a malformed reading, not an empty one, for a field that is not a list", () => {
    const next = connection();

    for (const broken of [null, "none", 7, { length: 1 }]) {
      expect(readAvailableSkillDeclarations(next(messageWith(broken)))).toEqual({
        target: { agentId: AGENT, conversationId: "default" },
        state: "malformed",
      });
    }
  });

  it("ignores another change kind", () => {
    expect(readAvailableSkillDeclarations(loopChange())).toBeNull();
  });

  it("names no target when the frame carries no identity", () => {
    const change: MergerChange = {
      kind: "state.device",
      authorAgentId: "",
      runtimeAgentId: "",
      subagentId: null,
      conversationId: "default",
      at: 1,
      value: { device_status: { current_available_skills: [] } },
    };

    expect(readAvailableSkillDeclarations(change)).toBeNull();
  });
});

describe("a broken skill field does not cost the device row", () => {
  it("keeps the row and refuses only the declaration", () => {
    // Red when: the reading is taken from the projected row. The two facts are
    // independent: a status field this reader cannot use is not a status frame
    // the projector must reject.
    const next = connection();
    const projector = createDeviceProjector();

    const applied = projector.apply(next(messageWith("not-a-list")));

    expect(applied.entity).not.toBeNull();
    expect(projector.latest).not.toBeNull();
    expect(readAvailableSkillDeclarations(next(messageWith("not-a-list")))?.state).toBe(
      "malformed",
    );
  });
});

describe("the catalog holds one reading per target", () => {
  it("is unknown before the connection has stated anything", () => {
    const catalog = createSkillCatalog({ connection: () => 0 }).catalog;

    expect(catalog.snapshotOf(AGENT, "default")).toBeNull();
  });

  it("states an empty list for a whole snapshot that omits the field", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWithout()));

    const snapshot = fold.catalog.snapshotOf(AGENT, "default");

    expect(snapshot).not.toBeNull();
    expect(snapshot?.skills).toEqual([]);
    expect(snapshot?.repeated).toEqual([]);
  });

  it("states an empty list for an explicitly empty one", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([])));

    expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toEqual([]);
  });

  it("publishes a declaration with its target and connection", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 4 });

    const moved = fold.observe(next(messageWith([skill()]), "conv-a"));

    expect(moved).toEqual({ agentId: AGENT, conversationId: "conv-a" });
    expect(fold.catalog.snapshotOf(AGENT, "conv-a")).toEqual({
      target: { agentId: AGENT, conversationId: "conv-a" },
      connection: 4,
      skills: [
        {
          id: "review",
          name: "Review",
          description: "Review a change",
          source: "project",
          path: "C:/skills/review/SKILL.md",
        },
      ],
      repeated: [],
    });
  });

  it("does not move when a repeated snapshot says the same thing", () => {
    // Red when: every status frame is a publication. The runtime repeats its
    // whole list on each frame, and most of those repeat the same list.
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });
    const listener = vi.fn();

    fold.catalog.subscribe({ agentId: AGENT, conversationId: "default" }, listener);
    listener.mockClear();

    fold.observe(next(messageWith([skill()])));
    expect(fold.observe(next(messageWith([skill()])))).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("moves when one skill's text changes", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });
    const listener = vi.fn();

    fold.observe(next(messageWith([skill()])));
    fold.catalog.subscribe({ agentId: AGENT, conversationId: "default" }, listener);
    listener.mockClear();

    fold.observe(next(messageWith([skill({ description: "Changed" })])));

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("clears the list when a later snapshot omits the field", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([skill()])));
    const moved = fold.observe(next(messageWithout()));

    expect(moved).toEqual({ agentId: AGENT, conversationId: "default" });
    expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toEqual([]);
  });

  it("keeps the last reading when the field is present but not a list", () => {
    // Red when: a broken frame is treated as a withdrawal. The runtime did not
    // say "none"; it said something this reader cannot use.
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([skill()])));

    for (const malformed of ["none", { id: "review" }, 7, null]) {
      expect(fold.observe(next(messageWith(malformed)))).toBeNull();
      expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toHaveLength(1);
    }
  });

  it("ignores another change kind", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([skill()])));
    fold.observe(loopChange());

    expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toHaveLength(1);
  });

  it("does not let one agent's snapshot clear another agent's list", () => {
    const first = connection(AGENT);
    const second = connection(OTHER);
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(first(messageWith([skill()])));
    fold.observe(second(messageWithout()));

    expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toHaveLength(1);
    expect(fold.catalog.snapshotOf(OTHER, "default")?.skills).toEqual([]);
  });

  it("does not let one conversation's snapshot clear another conversation's list", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([skill()]), "conv-a"));
    fold.observe(next(messageWithout(), "conv-b"));

    expect(fold.catalog.snapshotOf(AGENT, "conv-a")?.skills).toHaveLength(1);
    expect(fold.catalog.snapshotOf(AGENT, "conv-b")?.skills).toEqual([]);
  });

  it("refuses a frame stamped with an older connection generation", () => {
    // Red when: a late frame from a link that already ended revives declarations
    // the boundary withdrew.
    const next = connection();
    let generation = 3;
    const fold = createSkillCatalog({ connection: () => generation });

    expect(fold.observe(next(messageWith([skill()])), 2)).toBeNull();
    expect(fold.catalog.snapshotOf(AGENT, "default")).toBeNull();

    expect(fold.observe(next(messageWith([skill()])), 3)).not.toBeNull();
    expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toHaveLength(1);
  });

  it("folds a frame without a stamp as current", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 3 });

    expect(fold.observe(next(messageWith([skill()])))).not.toBeNull();
  });

  it("withdraws one agent's targets when its link ends", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });
    const listener = vi.fn();

    fold.observe(next(messageWith([skill()]), "conv-a"));
    fold.observe(next(messageWith([skill()]), "conv-b"));
    fold.catalog.subscribe({ agentId: AGENT, conversationId: "conv-a" }, listener);
    listener.mockClear();

    expect(fold.withdrawAgent(AGENT)).toBe(true);
    expect(fold.catalog.snapshotOf(AGENT, "conv-a")).toBeNull();
    expect(fold.catalog.snapshotOf(AGENT, "conv-b")).toBeNull();
    expect(listener).toHaveBeenCalledWith(null);
    expect(fold.withdrawAgent(AGENT)).toBe(false);
  });

  it("withdraws every target at a connection boundary and names the agents", () => {
    const next = connection();
    const other = connection(OTHER);
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([skill()]), "conv-a"));
    fold.observe(other(messageWith([skill()]), "conv-a"));

    expect([...fold.rebind()].sort()).toEqual([AGENT, OTHER].sort());
    expect(fold.catalog.snapshotOf(AGENT, "conv-a")).toBeNull();
    expect(fold.catalog.snapshotOf(OTHER, "conv-a")).toBeNull();
    expect(fold.rebind()).toEqual([]);
  });

  it("hands the current reading to a late subscriber and unsubscribes once", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.observe(next(messageWith([skill()])));

    const seen: (readonly AvailableSkill[] | null)[] = [];
    const stop = fold.catalog.subscribe(
      { agentId: AGENT, conversationId: "default" },
      (snapshot) => {
        seen.push(snapshot?.skills ?? null);
      },
    );

    expect(seen).toHaveLength(1);
    stop();
    stop();

    fold.observe(next(messageWith([skill({ id: "later" })])));

    expect(seen).toHaveLength(1);
  });

  it("survives a listener that throws", () => {
    const next = connection();
    const fold = createSkillCatalog({ connection: () => 0 });

    fold.catalog.subscribe({ agentId: AGENT, conversationId: "default" }, () => {
      throw new Error("a page bug");
    });

    expect(() => fold.observe(next(messageWith([skill()])))).not.toThrow();
    expect(fold.catalog.snapshotOf(AGENT, "default")?.skills).toHaveLength(1);
  });
});
