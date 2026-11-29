/**
 * The device projection: eight fields out of a thirteen-kilobyte settings dump.
 *
 * The failure this suite exists to catch is a projection that keeps "a bit more,
 * it cannot hurt" - the payload is 11306 bytes at the median and the channel
 * frame is 16 KB, so a projection that forwards the payload whole is not slower,
 * it is undeliverable. The first assertion below is therefore a byte ceiling on
 * a recording, and it goes red the moment someone returns the payload untouched.
 *
 * The rest pins the two semantics that make the row trustworthy:
 *
 * - **an unreported field is not a zero** (a count of `0` background processes
 *   and "the engine did not say" draw differently), so an absent field stays
 *   `null` and a missing required field refuses the row instead of guessing;
 * - **a bad payload is a row, not an exception**, so the three shapes of
 *   malformed input each come back as a code.
 *
 * The last full-frame / last-frame-only case is the "any state to any state"
 * requirement stated for a snapshot: the payload is a full snapshot, so a
 * consumer that joins late must land on the same row.
 *
 * The advertisement cases at the end use the same recorded frames, not a
 * hand-written outcome: the list is read from `supported_commands` the way the
 * merger delivers it, and projected to one of three answers.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createEventMerger } from "../merge/event-merger.js";
import type { MergerChange } from "../merge/types.js";
import {
  DEVICE_VIEW_BYTES,
  createDeviceProjector,
  projectDevice,
  readLoop,
  readReloadAdvert,
} from "./device.js";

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

/** A change the merger would have produced for one recorded frame. */
function deviceChange(value: unknown, agentId = "agent-local-1"): MergerChange {
  return {
    kind: "state.device",
    authorAgentId: agentId,
    runtimeAgentId: agentId,
    subagentId: null,
    conversationId: "default",
    at: 1,
    value,
  };
}

/** The change for one recorded frame. */
function changeOf(frame: Recorded): MergerChange {
  return deviceChange(frame.msg);
}

/** The largest recorded device frame, and the smallest, for the volume check. */
const frames = deviceFrames("approval.jsonl");
const largest = frames.reduce((best, frame) =>
  JSON.stringify(stateOf(frame)).length > JSON.stringify(stateOf(best)).length ? frame : best,
);
const smallest = frames.reduce((best, frame) =>
  JSON.stringify(stateOf(frame)).length < JSON.stringify(stateOf(best)).length ? frame : best,
);

describe("a real device frame fits one frame of the channel", () => {
  it.each([
    ["largest", () => largest],
    ["smallest", () => smallest],
  ])("projects the %s recorded payload under the byte ceiling", (_label, pick) => {
    const frame = pick();
    const payload = stateOf(frame);
    const reading = projectDevice(changeOf(frame));

    expect(reading.entity).not.toBeNull();

    const raw = JSON.stringify(payload).length;
    const projected = JSON.stringify(reading.entity).length;

    // Printed rather than asserted on: the numbers are the evidence, and a
    // hard-coded expectation would fail on a fixture refresh for no reason.
    console.log(`device payload ${_label}: raw ${raw} B -> projected ${projected} B`);

    expect(projected).toBeLessThanOrEqual(DEVICE_VIEW_BYTES);
    // The whole point of the projection: the raw payload does not fit.
    expect(raw).toBeGreaterThan(DEVICE_VIEW_BYTES);
  });

  it("keeps the eight contract fields and nothing else", () => {
    const view = projectDevice(changeOf(largest)).entity?.view;

    expect(view).toBeDefined();
    expect(Object.keys(view ?? {}).sort()).toEqual([
      "backgroundProcesses",
      "cwd",
      "isOnline",
      "isProcessing",
      "loop",
      "pendingApprovals",
      "permissionMode",
      "toolsetPreference",
    ]);
    expect(typeof view?.isOnline).toBe("boolean");
    expect(typeof view?.isProcessing).toBe("boolean");
    expect(typeof view?.pendingApprovals).toBe("number");
    expect(typeof view?.backgroundProcesses).toBe("number");
    // This frame carries no loop state; the slot is fed by the assembly layer
    // through `setLoop`, and until then it holds "not reported".
    expect(view?.loop).toBeNull();
  });

  it("reads the permission mode and working directory the page needs", () => {
    const state = stateOf(smallest);

    expect(projectDevice(changeOf(smallest)).entity?.view).toMatchObject({
      permissionMode: state["current_permission_mode"],
      cwd: state["current_working_directory"],
      toolsetPreference: state["current_toolset_preference"],
    });
  });
});

describe("the last frame alone is enough", () => {
  it("lands on the same row whether it folds every frame or only the last one", () => {
    const all = createDeviceProjector();
    const lastOnly = createDeviceProjector();

    for (const frame of frames) {
      all.apply(changeOf(frame));
    }

    const final = frames[frames.length - 1];
    expect(final).toBeDefined();
    lastOnly.apply(changeOf(final as Recorded));

    expect(all.latest).toEqual(lastOnly.latest);
    expect(all.stats.readable).toBe(frames.length);
    expect(lastOnly.stats.readable).toBe(1);
  });

  it("never clears the last good row because a later one is bad", () => {
    const projector = createDeviceProjector();

    projector.apply(changeOf(largest));
    const good = projector.latest;

    projector.apply(deviceChange({ device_status: {} }));
    projector.apply(deviceChange("not an object"));

    expect(projector.latest).toEqual(good);
    expect(projector.stats.missingFields).toBe(1);
    expect(projector.stats.unreadable).toBe(1);
    expect(projector.stats.readable).toBe(1);
  });
});

describe("an unreported field is not a zero", () => {
  it("reports null rather than a made-up value for a field the engine omitted", () => {
    const payload = stateOf(smallest);
    const reading = projectDevice(
      deviceChange({ device_status: { ...payload, current_toolset_preference: undefined } }),
    );

    expect(reading.entity?.view.toolsetPreference).toBeNull();
    expect(reading.entity?.view.cwd).toBe(payload["current_working_directory"]);
  });

  it("refuses the row rather than defaulting a count the contract cannot express as null", () => {
    const payload = stateOf(smallest);
    const reading = projectDevice(
      deviceChange({ device_status: { ...payload, background_processes: undefined } }),
    );

    expect(reading.entity).toBeNull();
    expect(reading.problem).toBe("missing-fields");
  });
});

describe("a row that cannot be read is a code, not a throw", () => {
  const payload = stateOf(smallest);

  it("refuses a payload with a missing required field", () => {
    const reading = projectDevice(
      deviceChange({ device_status: { ...payload, is_online: undefined } }),
    );

    expect(reading).toEqual({ entity: null, problem: "missing-fields" });
  });

  it("refuses a payload whose field has the wrong type", () => {
    const reading = projectDevice(
      deviceChange({ device_status: { ...payload, background_processes: "three" } }),
    );

    expect(reading).toEqual({ entity: null, problem: "wrong-type" });
  });

  it("refuses an oversized payload instead of emitting a row the frame would cut", () => {
    const reading = projectDevice(
      deviceChange({
        device_status: { ...payload, current_working_directory: "x".repeat(4096) },
      }),
    );

    // The over-long string is dropped, not truncated, so the row still fits.
    expect(reading.entity?.view.cwd).toBeNull();
    expect(JSON.stringify(reading.entity).length).toBeLessThanOrEqual(DEVICE_VIEW_BYTES);

    // An identity the envelope lets through, but the frame cannot: refused,
    // because there is nothing to drop without inventing a different agent.
    const swamped = projectDevice(deviceChange(stateOf(smallest), "a".repeat(4096)));

    expect(swamped).toEqual({ entity: null, problem: "oversized" });
  });

  it("refuses a hostile payload without throwing", () => {
    const hostile = {
      get device_status(): unknown {
        throw new Error("a getter is not data");
      },
    };

    expect(() => projectDevice(deviceChange(hostile))).not.toThrow();
    expect(projectDevice(deviceChange(hostile)).problem).toBe("unreadable");
  });

  it("refuses a change of another kind by code", () => {
    const reading = projectDevice({
      kind: "state.loop",
      authorAgentId: "agent-local-1",
      runtimeAgentId: "agent-local-1",
      subagentId: null,
      conversationId: "default",
      at: 1,
      value: {},
    });

    expect(reading).toEqual({ entity: null, problem: "not-a-device-change" });
  });
});

describe("the payload carries nothing to remove", () => {
  it("has no removal list, so every row is a whole snapshot", () => {
    // The queue frame carries a `removed` delta; the device frame does not, and
    // the contract's row has no slot for one. Stated as an assertion so that a
    // future removal delta shows up here first, before it silently strands a
    // row that the projection never re-reads.
    for (const frame of frames) {
      expect(stateOf(frame)).not.toHaveProperty("removed");
    }

    expect(Object.keys(projectDevice(changeOf(smallest)).entity ?? {})).toEqual([
      "agentId",
      "view",
    ]);
  });
});

describe("the loop state is fed in, not taken from another change", () => {
  it("puts the recorded loop state on the next row", () => {
    const projector = createDeviceProjector();

    projector.setLoop("EXECUTING_CLIENT_SIDE_TOOL");
    const reading = projector.apply(changeOf(smallest));

    expect(reading.entity?.view.loop).toBe("EXECUTING_CLIENT_SIDE_TOOL");
    expect(projector.latest?.view.loop).toBe("EXECUTING_CLIENT_SIDE_TOOL");
  });

  it("returns the slot to null when the caller has no loop state", () => {
    const projector = createDeviceProjector();

    projector.setLoop("WAITING_ON_APPROVAL");
    projector.apply(changeOf(smallest));
    expect(projector.latest?.view.loop).toBe("WAITING_ON_APPROVAL");

    projector.setLoop(null);
    projector.apply(changeOf(smallest));

    expect(projector.latest?.view.loop).toBeNull();
  });

  it("keeps the loop state across a device frame that does not mention it", () => {
    const projector = createDeviceProjector();

    projector.setLoop("SENDING_API_REQUEST");

    // Two device frames, neither of which names a loop state: the projection
    // must not drop it between frames.
    projector.apply(changeOf(smallest));
    projector.apply(changeOf(largest));

    expect(projector.latest?.view.loop).toBe("SENDING_API_REQUEST");
  });

  it("treats an empty or non-string loop state as absent", () => {
    expect(readLoop("")).toBeNull();
    expect(readLoop(undefined)).toBeNull();
    expect(readLoop(7)).toBeNull();
    expect(readLoop("WAITING_ON_INPUT")).toBe("WAITING_ON_INPUT");

    const projector = createDeviceProjector();
    projector.setLoop("WAITING_ON_INPUT");
    projector.setLoop("");
    projector.apply(changeOf(smallest));

    expect(projector.latest?.view.loop).toBeNull();
  });
});

describe("the byte ceiling holds for multi-byte text too", () => {
  it("stays under 512 both as characters and as UTF-8 bytes", () => {
    const payload = stateOf(smallest);
    const cwd = "J:/项目/会话/一组很长的目录名";

    const reading = projectDevice(
      deviceChange({ device_status: { ...payload, current_working_directory: cwd } }),
    );
    const serialized = JSON.stringify(reading.entity);

    // The primary ruler is character count, matching the probe that measures
    // frame sizes; byte length is the extra check, because a multi-byte path
    // makes the two disagree in the unsafe direction.
    console.log(
      `device cwd projection: chars ${serialized.length} B, utf8 ${Buffer.byteLength(serialized)} B`,
    );

    expect(reading.entity?.view.cwd).toBe(cwd);
    expect(serialized.length).toBeLessThanOrEqual(DEVICE_VIEW_BYTES);
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(DEVICE_VIEW_BYTES);
  });
});

describe("the diagnostic counts say why a row was refused", () => {
  it("counts a missing field and a mistyped field apart", () => {
    const projector = createDeviceProjector();
    const payload = stateOf(smallest);

    projector.apply(deviceChange({ device_status: { ...payload, is_online: undefined } }));
    projector.apply(deviceChange({ device_status: { ...payload, is_processing: "yes" } }));
    projector.apply(deviceChange({ device_status: { ...payload, background_processes: 3 } }));
    projector.apply(deviceChange(stateOf(smallest), "a".repeat(4096)));
    projector.apply(deviceChange({ device_status: {} }));

    expect(projector.stats).toEqual({
      readable: 0,
      missingFields: 2,
      wrongType: 2,
      oversized: 1,
      unreadable: 0,
    });
  });
});

/**
 * The command advertisement, projected from the same frames.
 *
 * The engine repeats its whole device snapshot on every status frame, so the
 * advertisement has to survive without becoming a second source of truth: three
 * normalized answers, one per agent, withdrawn at a connection boundary. These
 * cases feed a real recorded frame through the real merger, so the change under
 * test is the one production delivers rather than a hand-built outcome.
 */
describe("the command advertisement is projected to one normalized answer", () => {
  const AGENT = "runtime-main";

  /** The recorded device message, with its command list untouched. */
  function recordedMessage(): Record<string, unknown> {
    return { type: "update_device_status", device_status: stateOf(smallest) };
  }

  /** The recorded message, with the command list replaced. */
  function messageWith(commands: unknown): Record<string, unknown> {
    const payload = { ...stateOf(smallest), supported_commands: commands };

    return { type: "update_device_status", device_status: payload };
  }

  /** The recorded message, with the command list removed. */
  function messageWithoutCommands(): Record<string, unknown> {
    const payload = { ...stateOf(smallest) };
    delete payload["supported_commands"];

    return { type: "update_device_status", device_status: payload };
  }

  /** One merger per scenario, so consecutive frames keep their event sequence. */
  function feed(): (message: Record<string, unknown>) => MergerChange {
    const merger = createEventMerger({ agentId: AGENT });
    let seq = 0;

    return (message) => {
      seq += 1;

      const [change] = merger.ingest({
        type: "update_device_status",
        raw: message,
        at: 1_700_000_000_000 + seq,
        envelope: { event_seq: seq, runtime: { agent_id: AGENT, conversation_id: "default" } },
      });

      if (change === undefined) {
        throw new Error("the merger produced no device change");
      }

      return change;
    };
  }

  /** A projector that has already folded one recorded frame, and its feed. */
  function projectorAfter(
    message: Record<string, unknown>,
  ): [
    ReturnType<typeof createDeviceProjector>,
    (message: Record<string, unknown>) => MergerChange,
  ] {
    const next = feed();
    const projector = createDeviceProjector();

    projector.apply(next(message));

    return [projector, next];
  }

  it("is unknown before any readable frame", () => {
    // Red when: the default is guessed as supported or unsupported. A page that
    // hides reload before the engine has spoken draws the only honest menu.
    const projector = createDeviceProjector();

    expect(projector.reload.availabilityOf(AGENT)).toBe("unknown");
    expect(projector.reload.availabilityOf("")).toBe("unknown");
    expect(projector.reload.generation).toBe(0);
  });

  it("is supported when the recorded frame lists reload", () => {
    // The corpus is the evidence that the field is `supported_commands` and the
    // id is `reload`; a rename on either side shows up as `unsupported` here.
    const [projector] = projectorAfter(recordedMessage());

    expect(stateOf(smallest)["supported_commands"]).toContain("reload");
    expect(projector.reload.availabilityOf(AGENT)).toBe("supported");
  });

  it("is unsupported for an explicitly empty list", () => {
    // Red when: an empty list is read as "not stated yet". The engine did state
    // it, and the answer is no.
    expect(projectorAfter(messageWith([]))[0].reload.availabilityOf(AGENT)).toBe("unsupported");
  });

  it("is unsupported when the list names other commands only", () => {
    // A non-empty list is still an explicit statement of what the runtime
    // offers; picking reload out of it by presence is the whole rule.
    const [projector] = projectorAfter(messageWith(["clear", "compact", "doctor"]));

    expect(projector.reload.availabilityOf(AGENT)).toBe("unsupported");
  });

  it("matches the command id exactly", () => {
    // Red when: the match is case-insensitive or trims. The engine advertises
    // ids, and neither `Reload` nor `reload ` is one it listed.
    expect(projectorAfter(messageWith(["Reload"]))[0].reload.availabilityOf(AGENT)).toBe(
      "unsupported",
    );
    expect(projectorAfter(messageWith(["reload "]))[0].reload.availabilityOf(AGENT)).toBe(
      "unsupported",
    );
  });

  it("keeps the last answer when a later frame omits the list", () => {
    // Red when: a missing field is read as an empty list. "Did not say this
    // time" must not withdraw a conclusion the engine already stated.
    const [projector, next] = projectorAfter(recordedMessage());

    projector.apply(next(messageWithoutCommands()));

    expect(projector.reload.availabilityOf(AGENT)).toBe("supported");
  });

  it("keeps the last answer when the list is not a list of strings", () => {
    // Red when: a malformed list is filtered into a conclusion. A mixed or
    // wrong-typed list is not the shape the recorder has shown, so it is
    // ignored whole.
    const [projector, next] = projectorAfter(recordedMessage());

    for (const [index, malformed] of ["reload", ["reload", 7], { reload: true }, null].entries()) {
      projector.apply(next(messageWith(malformed)));

      expect(projector.reload.availabilityOf(AGENT), `malformed list ${index}`).toBe("supported");
    }
  });

  it("ignores a frame that is not a device change at all", () => {
    const [projector] = projectorAfter(recordedMessage());

    expect(
      readReloadAdvert({
        kind: "state.loop",
        authorAgentId: AGENT,
        runtimeAgentId: AGENT,
        subagentId: null,
        conversationId: "default",
        at: 1,
        value: { supported_commands: ["reload"] },
      }),
    ).toBeNull();
    expect(projector.reload.availabilityOf(AGENT)).toBe("supported");
  });

  it("tells a subscriber the current value immediately, then only real changes", () => {
    // Red when: a page that mounts after the frame starts blank, or a repeated
    // snapshot re-renders the menu at frame rate.
    const [projector, next] = projectorAfter(recordedMessage());
    const seen: string[] = [];

    const release = projector.reload.subscribe(AGENT, (update) => seen.push(update.availability));

    expect(seen).toEqual(["supported"]);

    projector.apply(next(messageWith([])));
    projector.apply(next(messageWith([])));

    expect(seen).toEqual(["supported", "unsupported"]);

    release();
    projector.apply(next(recordedMessage()));

    expect(seen).toEqual(["supported", "unsupported"]);
  });

  it("withdraws the answer on a connection boundary and re-confirms on the next frame", () => {
    // Red when: the old connection's list keeps a command visible after the
    // engine that advertised it is gone.
    const [projector, next] = projectorAfter(recordedMessage());
    const seen: { availability: string; generation: number; agentId: string }[] = [];

    projector.reload.subscribe(AGENT, (update) => seen.push(update));

    projector.reload.rebind();

    expect(projector.reload.availabilityOf(AGENT)).toBe("unknown");
    expect(projector.reload.generation).toBe(1);
    expect(seen.at(-1)).toEqual({ availability: "unknown", generation: 1, agentId: AGENT });

    // The re-confirmation path: a frame on the new connection is the only thing
    // that may answer again.
    projector.apply(next(recordedMessage()));

    expect(projector.reload.availabilityOf(AGENT)).toBe("supported");
    expect(seen.at(-1)).toEqual({ availability: "supported", generation: 1, agentId: AGENT });
  });

  it("keeps one agent's answer out of another's", () => {
    // Red when: the projection keeps one global answer. Two runtimes in the
    // session advertise independently, and a page asking about the binding it
    // shows must not read the other's list.
    const projector = createDeviceProjector();
    const payload = stateOf(smallest);

    projector.apply(deviceChange({ device_status: payload }, "agent-a"));
    projector.apply(
      deviceChange({ device_status: { ...payload, supported_commands: [] } }, "agent-b"),
    );

    expect(projector.reload.availabilityOf("agent-a")).toBe("supported");
    expect(projector.reload.availabilityOf("agent-b")).toBe("unsupported");
    expect(projector.reload.availabilityOf("agent-c")).toBe("unknown");
  });

  it("withdraws one agent's answer without touching the others or the generation", () => {
    // Red when: a single socket closing is answered by clearing every runtime.
    // One agent's link ending says nothing about the engine or its siblings.
    const projector = createDeviceProjector();
    const payload = stateOf(smallest);
    const seen: string[] = [];

    projector.apply(deviceChange({ device_status: payload }, "agent-a"));
    projector.apply(deviceChange({ device_status: payload }, "agent-b"));
    projector.reload.subscribe("agent-a", (update) => seen.push(update.availability));

    projector.reload.withdraw("agent-a");

    expect(projector.reload.availabilityOf("agent-a")).toBe("unknown");
    expect(projector.reload.availabilityOf("agent-b")).toBe("supported");
    // A single link ending is not a generation boundary: the generation counts
    // whole-engine connections, and the other agents are still on theirs.
    expect(projector.reload.generation).toBe(0);
    expect(seen.at(-1)).toBe("unknown");
  });

  it("names the agent whose answer moved, and nobody when it did not", () => {
    // Red when: the store cannot tell which agent's answer moved, so it would
    // have to publish the whole device kind or nothing at all.
    const projector = createDeviceProjector();
    const payload = stateOf(smallest);

    expect(projector.apply(deviceChange({ device_status: payload }, "agent-a")).advertAgentId).toBe(
      "agent-a",
    );

    // The same list again is a repeated frame, not a second reading.
    expect(projector.apply(deviceChange({ device_status: payload }, "agent-a")).advertAgentId).toBe(
      null,
    );

    // A list the projector refuses leaves the answer where it was.
    expect(
      projector.apply(
        deviceChange({ device_status: { ...payload, supported_commands: 3 } }, "agent-b"),
      ).advertAgentId,
    ).toBeNull();
  });

  it("reports a withdrawal to its owner once, and a whole batch in one call", () => {
    // Red when: the owner has to poll for withdrawals, or a repeated close is
    // reported as a second movement. The owner publishes from this callback, so
    // a duplicate here is a duplicate revision and a duplicate frame.
    const reported: (readonly string[])[] = [];
    const projector = createDeviceProjector({ onWithdrawn: (agentIds) => reported.push(agentIds) });
    const payload = stateOf(smallest);

    projector.apply(deviceChange({ device_status: payload }, "agent-a"));
    projector.apply(
      deviceChange({ device_status: { ...payload, supported_commands: [] } }, "agent-b"),
    );

    projector.reload.withdraw("agent-a");
    // Already unknown: nothing moved, so nothing is reported.
    projector.reload.withdraw("agent-a");
    // Never held: nothing is reported either.
    projector.reload.withdraw("agent-c");

    expect(reported).toEqual([["agent-a"]]);

    projector.reload.rebind();

    expect(reported).toEqual([["agent-a"], ["agent-b"]]);

    // A repeated whole-engine withdrawal has nothing left to report.
    projector.reload.rebind();

    expect(reported).toHaveLength(2);
  });
});
