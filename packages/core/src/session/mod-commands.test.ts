/**
 * Mod command discovery: what the device snapshot states, for which target, and
 * when it stops being true.
 *
 * The failure this suite exists to catch is a discovery path that treats the
 * declaration list like the narrower `supported_commands` advertisement: keeps
 * the last answer when a whole snapshot omits the field, lets a late frame from
 * a dead connection revive what a boundary withdrew, or files one agent's or one
 * conversation's declarations under another. Each of those draws a command the
 * runtime never offered on the current target.
 *
 * The corpus is used where it can be: every device frame in
 * `fixtures/engine/recordings` is fed through the real merger, with
 * `mod_commands` added to the payload the way the pinned runtime adds it. The
 * recordings predate that field, so the shape itself is pinned from the runtime
 * source and the cases below build the list on a real recorded frame rather than
 * on a hand-written status payload.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { createEventMerger } from "../merge/event-merger.js";
import type { MergerChange } from "../merge/types.js";
import { createDeviceProjector } from "./device.js";
import { createSessionStore } from "./store.js";
import { createSessionWiring } from "./wiring.js";
import {
  createModCatalog,
  readModDeclarations,
  type ModCommand,
  type ModTarget,
} from "./mod-commands.js";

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

/** The smallest recorded device payload: enough to be real, cheap to carry. */
const frames = deviceFrames("approval.jsonl");
const smallest = frames.reduce((best, frame) =>
  JSON.stringify(stateOf(frame)).length < JSON.stringify(stateOf(best)).length ? frame : best,
);
const BASE = stateOf(smallest);

const AGENT = "agent-local-1";
const OTHER = "agent-local-2";

describe("mod declarations through the session selector", () => {
  it("publishes authoritative replacements and withdraws on connection reset", () => {
    const store = createSessionStore({ isReservedCommandName: (id) => id === "new" });
    const push = vi.fn();
    const wiring = createSessionWiring({ store, send: push });
    const feed = connection();
    const params = { agentId: AGENT, conversationId: "conv-a" };
    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: { instanceId: "view-a", selector: "view.modCommands", params, active: true },
        reqId: "sub-a",
      }),
    );
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({
        t: "session.view",
        body: expect.objectContaining({ value: null }),
      }),
    );

    wiring.onMergerChange(
      feed(
        messageWith([
          { id: "demo", description: "Demo", args: "[text]" },
          { id: "new", description: "Reserved name" },
        ]),
        "conv-a",
      ),
    );
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({
        t: "session.view",
        body: expect.objectContaining({
          value: expect.objectContaining({
            target: params,
            commands: [{ id: "demo", description: "Demo", usage: "[text]" }],
            blocked: [expect.objectContaining({ id: "new", reason: "reserved-name" })],
          }),
        }),
      }),
    );
    wiring.onMergerChange(feed(messageWithout(), "conv-a"));
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ value: expect.objectContaining({ commands: [] }) }),
      }),
    );
    store.rebase();
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({
        t: "session.view",
        body: expect.objectContaining({ value: null }),
      }),
    );
  });
});

/** The recorded status wearing a mod list, as the runtime would send it. */
function messageWith(
  mods: unknown,
  state: Record<string, unknown> = BASE,
): Record<string, unknown> {
  return { type: "update_device_status", device_status: { ...state, mod_commands: mods } };
}

/** The recorded status with the field absent, as a runtime with no mods sends it. */
function messageWithout(state: Record<string, unknown> = BASE): Record<string, unknown> {
  const payload = { ...state };
  delete payload["mod_commands"];

  return { type: "update_device_status", device_status: payload };
}

/** One merger per connection, so consecutive frames keep their event sequence. */
function connection(
  agentId = AGENT,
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

/** The declarations one change states, failing the case when it states none. */
function declared(change: MergerChange): readonly ModCommand[] {
  const reading = readModDeclarations(change);

  if (reading === null || reading.state !== "declared") {
    throw new Error("expected a declared reading");
  }

  return reading.commands;
}

/** The target a change states, failing the case when it names none. */
function targetOf(change: MergerChange): ModTarget {
  const reading = readModDeclarations(change);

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

describe("a declaration is read from the whole device snapshot", () => {
  it("keeps the id, description and usage hint, and files them under the target", () => {
    // Red when: the reader drops the usage hint, invents one, or loses the
    // conversation the frame was scoped to.
    const next = connection();
    const change = next(
      messageWith([{ id: "greet", description: "Greet someone", args: "<name>" }]),
    );

    expect(targetOf(change)).toEqual({ agentId: AGENT, conversationId: "default" });
    expect(declared(change)).toEqual([
      { id: "greet", description: "Greet someone", usage: "<name>" },
    ]);
  });

  it("treats a missing usage hint as absent rather than as an empty one", () => {
    const next = connection();
    const change = next(messageWith([{ id: "greet", description: "Greet someone" }]));

    expect(declared(change)).toEqual([{ id: "greet", description: "Greet someone", usage: null }]);
  });

  it("carries no claim beyond the declaration", () => {
    // Red when: discovery marks a command runnable. Availability depends on
    // permissions, busy state and the mod's handler, none of which this reader
    // sees; the entry may only repeat what the runtime stated.
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));

    const entry = projector.mods.snapshotOf(AGENT, "default")?.commands[0];

    expect(entry).toBeDefined();
    expect(Object.keys(entry ?? {}).sort()).toEqual(["description", "id", "usage"]);
  });

  it("is unknown before the connection has stated anything", () => {
    // Red when: `null` and an empty catalog are conflated. Before the first
    // frame there is nothing to say; a surface that draws an empty list claims
    // the runtime loaded no mods, which is a different fact.
    const projector = createDeviceProjector();

    expect(projector.mods.snapshotOf(AGENT, "default")).toBeNull();
  });

  it("states an empty catalog when a whole snapshot omits the field", () => {
    // Red when: omission is read as "not stated this time", which is the
    // narrower advertisement's rule and must not be reused here. A snapshot is
    // complete: no field means no mod commands.
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWithout()));

    const snapshot = projector.mods.snapshotOf(AGENT, "default");

    expect(snapshot).not.toBeNull();
    expect(snapshot?.commands).toEqual([]);
    expect(snapshot?.repeated).toEqual([]);
  });

  it("states an empty catalog for an explicitly empty list", () => {
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([])));

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toEqual([]);
  });
});

describe("withdrawal is the same target's whole snapshot, never another frame", () => {
  it("clears the list when a later snapshot omits the field", () => {
    // Red when: the list survives the frame that says the runtime has none -
    // the common case after a reload unloaded the mod.
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));
    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);

    const applied = projector.apply(next(messageWithout()));

    expect(applied.modTarget).toEqual({ agentId: AGENT, conversationId: "default" });
    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toEqual([]);
  });

  it("clears the list when a later snapshot states an empty one", () => {
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));
    projector.apply(next(messageWith([])));

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toEqual([]);
  });

  it("keeps the last reading when the field is present but not a list", () => {
    // Red when: a broken frame is treated as a withdrawal. The runtime did not
    // say "none"; it said something this reader cannot use.
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));

    for (const [index, malformed] of ["none", { id: "greet" }, 7, null].entries()) {
      const applied = projector.apply(next(messageWith(malformed)));

      expect(applied.modTarget, `malformed field ${index}`).toBeNull();
      expect(
        projector.mods.snapshotOf(AGENT, "default")?.commands,
        `malformed field ${index}`,
      ).toHaveLength(1);
    }
  });

  it("ignores another change kind", () => {
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));
    projector.apply(loopChange());

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);
  });

  it("does not let one agent's snapshot clear another agent's list", () => {
    // Red when: the catalog keeps one global list. Two runtimes are two
    // statements, and the frame that scopes to one must not touch the other.
    const first = connection(AGENT);
    const second = connection(OTHER);
    const projector = createDeviceProjector();

    projector.apply(first(messageWith([{ id: "greet", description: "Agent one" }])));
    projector.apply(second(messageWithout()));

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);
    expect(projector.mods.snapshotOf(OTHER, "default")?.commands).toEqual([]);
  });

  it("does not let one conversation's snapshot clear another conversation's list", () => {
    // Red when: the catalog is keyed by the agent alone. The device snapshot is
    // scoped by both, so a target that has not stated anything stays unknown.
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Default" }]), "default"));
    projector.apply(next(messageWithout(), "other"));

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);
    expect(projector.mods.snapshotOf(AGENT, "other")?.commands).toEqual([]);
    expect(projector.mods.snapshotOf(AGENT, "unseen")).toBeNull();
  });
});

describe("a broken element is dropped, not the snapshot", () => {
  it("ignores every item that is not a displayable declaration", () => {
    // Red when: one bad item refuses the whole list, or a bad item is shown as
    // a row with a made-up name. The id grammar is the runtime's own: a
    // lowercase slug without a slash.
    const next = connection();
    const change = next(
      messageWith([
        { id: "greet", description: "Kept" },
        { id: "/greet", description: "Slash prefix" },
        { id: "Greet", description: "Uppercase" },
        { id: "two words", description: "Space" },
        { id: "", description: "Empty id" },
        { id: "no-description" },
        { id: "blank", description: "   " },
        { description: "No id" },
        { id: 7, description: "Wrong id type" },
        "not an object",
        null,
      ]),
    );

    expect(declared(change)).toEqual([{ id: "greet", description: "Kept", usage: null }]);
  });

  it("drops a usage hint of the wrong type but keeps the command", () => {
    // The hint is optional: a malformed one is not a reason to hide a command
    // the runtime still offers.
    const next = connection();
    const change = next(
      messageWith([
        { id: "greet", description: "Greet someone", args: 7 },
        { id: "bye", description: "Say bye", args: "" },
      ]),
    );

    expect(declared(change)).toEqual([
      { id: "greet", description: "Greet someone", usage: null },
      { id: "bye", description: "Say bye", usage: null },
    ]);
  });

  it("keeps the later declaration of a repeated id and explains the overwrite", () => {
    // Red when: the first declaration wins or the overwrite is silent. The
    // engine's registry is a map, so a later declaration wins the value while
    // the id keeps its first position.
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(
      next(
        messageWith([
          { id: "greet", description: "First" },
          { id: "other", description: "Other" },
          { id: "greet", description: "Second", args: "<name>" },
        ]),
      ),
    );

    const snapshot = projector.mods.snapshotOf(AGENT, "default");

    expect(snapshot?.commands.map((command) => command.id)).toEqual(["greet", "other"]);
    expect(snapshot?.commands[0]).toMatchObject({ description: "Second", usage: "<name>" });
    expect(snapshot?.repeated).toEqual(["greet"]);
  });

  it("survives a hostile payload without throwing", () => {
    const hostile: MergerChange = {
      kind: "state.device",
      authorAgentId: AGENT,
      runtimeAgentId: AGENT,
      subagentId: null,
      conversationId: "default",
      at: 1,
      value: {
        get device_status(): unknown {
          throw new Error("a getter is not data");
        },
      },
    };

    expect(() => readModDeclarations(hostile)).not.toThrow();
    expect(readModDeclarations(hostile)).toBeNull();
  });
});

describe("a declared name the application owns is marked, never offered", () => {
  const reserved = (id: string): boolean => id === "help" || id === "reload";

  it("keeps a reserved name out of the candidates and explains it separately", () => {
    // Red when: a mod can take a built-in word by declaring it, or the collision
    // is hidden entirely. The candidate list must not carry the name, while the
    // surface still receives the declaration it needs to explain the collision.
    const next = connection();
    const projector = createDeviceProjector({ isReservedCommandName: reserved });

    projector.apply(
      next(
        messageWith([
          { id: "help", description: "A mod that wants the help word" },
          { id: "greet", description: "Greet someone" },
        ]),
      ),
    );

    const snapshot = projector.mods.snapshotOf(AGENT, "default");

    expect(snapshot?.commands).toEqual([
      { id: "greet", description: "Greet someone", usage: null },
    ]);
    expect(snapshot?.blocked).toEqual([
      {
        id: "help",
        description: "A mod that wants the help word",
        usage: null,
        reason: "reserved-name",
      },
    ]);
  });

  it("treats a predicate that throws as owning nothing", () => {
    // Red when: a surface predicate's exception costs the socket callback its
    // reading. The surface's own merge still has the final word about names.
    const next = connection();
    const projector = createDeviceProjector({
      isReservedCommandName: () => {
        throw new Error("this table is broken");
      },
    });

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));

    const snapshot = projector.mods.snapshotOf(AGENT, "default");

    expect(snapshot?.commands.map((command) => command.id)).toEqual(["greet"]);
    expect(snapshot?.blocked).toEqual([]);
  });
});

describe("a reading ends with the link that stated it", () => {
  it("withdraws one agent's reading without touching another's", () => {
    const first = connection(AGENT);
    const second = connection(OTHER);
    const projector = createDeviceProjector();

    projector.apply(first(messageWith([{ id: "greet", description: "First" }])));
    projector.apply(second(messageWith([{ id: "bye", description: "Second" }])));

    expect(projector.reload.withdraw(AGENT)).toBeUndefined();
    expect(projector.mods.snapshotOf(AGENT, "default")).toBeNull();
    expect(projector.mods.snapshotOf(OTHER, "default")?.commands).toHaveLength(1);
  });

  it("publishes a mod-only withdrawal through the one withdrawal callback", () => {
    // Red when: a link ending with no reload answer hides the mod list without
    // telling the owner. The shell reaches the reload contact for a close; the
    // catalog has to move with it, and the movement has to be published.
    const next = connection();
    const reported: (readonly string[])[] = [];
    const projector = createDeviceProjector({ onWithdrawn: (agentIds) => reported.push(agentIds) });
    const noAdvert = { ...BASE, supported_commands: "not a list" };

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }], noAdvert)));
    expect(projector.reload.availabilityOf(AGENT)).toBe("unknown");

    projector.reload.withdraw(AGENT);

    expect(projector.mods.snapshotOf(AGENT, "default")).toBeNull();
    expect(reported).toEqual([[AGENT]]);
  });

  it("withdraws every reading on a connection boundary, once", () => {
    const first = connection(AGENT);
    const second = connection(OTHER);
    const reported: (readonly string[])[] = [];
    const projector = createDeviceProjector({ onWithdrawn: (agentIds) => reported.push(agentIds) });

    projector.apply(first(messageWith([{ id: "greet", description: "First" }])));
    projector.apply(second(messageWith([{ id: "bye", description: "Second" }])));

    projector.reload.rebind();

    expect(projector.mods.snapshotOf(AGENT, "default")).toBeNull();
    expect(projector.mods.snapshotOf(OTHER, "default")).toBeNull();
    expect(projector.mods.connection).toBe(1);
    expect(reported).toHaveLength(1);
    expect([...(reported[0] ?? [])].sort()).toEqual([AGENT, OTHER]);

    // A repeated boundary has nothing left to report.
    projector.reload.rebind();
    expect(reported).toHaveLength(1);
    expect(projector.mods.connection).toBe(2);
  });

  it("refuses a late frame stamped with the generation the boundary ended", () => {
    // Red when: a frame held across a reconnect revives the declarations the
    // boundary withdrew. The connection generation is the only fact that tells
    // the two apart; the caller supplies the stamp it saw the frame on.
    const next = connection();
    const projector = createDeviceProjector();
    const frame = next(messageWith([{ id: "greet", description: "Greet someone" }]));

    projector.apply(frame, 0);
    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);

    projector.reload.rebind();
    expect(projector.mods.snapshotOf(AGENT, "default")).toBeNull();

    expect(projector.apply(frame, 0).modTarget).toBeNull();
    expect(projector.mods.snapshotOf(AGENT, "default")).toBeNull();

    // The same frame on the new connection is a statement about the new link.
    projector.apply(frame, 1);
    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);
  });

  it("refuses a stale stamp's clearing frame too", () => {
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])), 0);
    projector.reload.rebind();
    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])), 1);

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);

    // The old connection's snapshot must not clear the new connection's state.
    projector.apply(next(messageWithout()), 0);

    expect(projector.mods.snapshotOf(AGENT, "default")?.commands).toHaveLength(1);
  });
});

describe("a subscriber hears the current reading and then real changes", () => {
  it("replays immediately, then reports a state change and a withdrawal", () => {
    // Red when: a surface that mounts after the frame starts blank, or a
    // repeated identical snapshot re-renders it at frame rate.
    const next = connection();
    const projector = createDeviceProjector();
    const target = { agentId: AGENT, conversationId: "default" };
    const seen: (readonly ModCommand[] | null)[] = [];

    const release = projector.mods.subscribe(target, (snapshot) =>
      seen.push(snapshot === null ? null : snapshot.commands),
    );

    expect(seen).toEqual([null]);

    const declaredFrame = next(messageWith([{ id: "greet", description: "Greet someone" }]));

    projector.apply(declaredFrame);
    projector.apply(declaredFrame);

    expect(seen).toHaveLength(2);
    expect(seen[1]?.map((command) => command.id)).toEqual(["greet"]);

    projector.apply(next(messageWithout()));

    expect(seen).toHaveLength(3);
    expect(seen[2]).toEqual([]);

    release();
    projector.apply(next(messageWith([{ id: "bye", description: "Say bye" }])));

    expect(seen).toHaveLength(3);
  });

  it("tells a watcher when the link withdraws the reading", () => {
    const next = connection();
    const projector = createDeviceProjector();
    const seen: (readonly string[] | null)[] = [];
    let latest: readonly ModCommand[] | null = [];

    const release = projector.mods.subscribe(
      { agentId: AGENT, conversationId: "default" },
      (snapshot) => {
        latest = snapshot === null ? null : snapshot.commands;
        seen.push(snapshot === null ? null : snapshot.commands.map((command) => command.id));
      },
    );

    projector.apply(next(messageWith([{ id: "greet", description: "Greet someone" }])));
    projector.reload.withdraw(AGENT);

    expect(latest).toBeNull();
    expect(seen).toEqual([null, ["greet"], null]);

    release();
  });
});

describe("a target is the identity key, not the agent alone", () => {
  it("keeps two conversations of one agent apart when reading", () => {
    const next = connection();
    const projector = createDeviceProjector();

    projector.apply(next(messageWith([{ id: "first", description: "Default" }]), "default"));
    projector.apply(next(messageWith([{ id: "second", description: "Other" }]), "other"));

    expect(
      projector.mods.snapshotOf(AGENT, "default")?.commands.map((command) => command.id),
    ).toEqual(["first"]);
    expect(
      projector.mods.snapshotOf(AGENT, "other")?.commands.map((command) => command.id),
    ).toEqual(["second"]);
  });

  it("files a reading under the envelope's conversation, not the merger's default", () => {
    // The recorded frame names its conversation; a reader that substituted the
    // merger's default would hide a declaration from the pane that is showing
    // the named conversation.
    const next = connection();
    const change = next(messageWith([{ id: "greet", description: "Greet someone" }]), "thread-7");

    expect(targetOf(change).conversationId).toBe("thread-7");
    expect(declared(change)).toHaveLength(1);
  });
});

describe("the fold also answers without a projector", () => {
  it("reads one change through a standalone catalog", () => {
    const next = connection();
    const fold = createModCatalog({ connection: () => 3 });
    const change = next(messageWith([{ id: "greet", description: "Greet someone" }]));

    expect(fold.observe(change)).toEqual({ agentId: AGENT, conversationId: "default" });
    expect(fold.catalog.snapshotOf(AGENT, "default")?.connection).toBe(3);

    // The same statement again is not a movement.
    expect(fold.observe(change)).toBeNull();

    expect(fold.rebind()).toEqual([AGENT]);
    expect(fold.catalog.snapshotOf(AGENT, "default")).toBeNull();
  });
});
