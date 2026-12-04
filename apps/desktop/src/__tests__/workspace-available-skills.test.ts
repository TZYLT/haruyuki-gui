/**
 * The window's available-skill reading, from a recorded device frame to the value
 * a page draws.
 *
 * What these cases exist to catch:
 *   - a reading that goes on showing the previous target's skills after the
 *     window binds another conversation or reloads;
 *   - a late or reordered frame that puts a withdrawn list back, or a frame for
 *     another agent's or another conversation's declaration drawn as this one's;
 *   - a broken value treated as "the runtime states none", which claims a fact
 *     about an agent nobody read;
 *   - a list that is invented, reordered or rewritten instead of being the
 *     runtime's own statement.
 *
 * The corpus is the engine's own: the frames come from
 * `fixtures/engine/recordings`, they are merged by the real event merger, folded
 * by the real session store and answered by the real `view.availableSkills`
 * selector. Nothing in the chain below is a hand-written selector answer, so
 * every field the surface reads can be traced back to the recorded frame.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createEventMerger, createSessionStore } from "@haruyuki/core";
import type { ConversationCommandTransport } from "@haruyuki/ui";

import {
  createWorkspaceAvailableSkills,
  availableSkillsOf,
  EMPTY_AVAILABLE_SKILLS_VIEW,
  type AvailableSkillsBinding,
  type AvailableSkillsView,
} from "../renderer/workspace-available-skills.js";

/** The binding the window confirmed for the pane under test. */
const BINDING: AvailableSkillsBinding = {
  agentId: "agent-local-1",
  conversationId: "conversation-a",
  homeId: "home-a",
  connectionGeneration: "activation-1",
};

/** A second binding: another conversation of the same agent in the same home. */
const OTHER_CONVERSATION: AvailableSkillsBinding = {
  ...BINDING,
  conversationId: "conversation-b",
};

/** The recording this suite reads its device frames from. */
const RECORDING = new URL("../../../../fixtures/engine/recordings/approval.jsonl", import.meta.url);

/** One recorded s2c line. */
interface Recorded {
  readonly dir?: string;
  readonly msg?: Record<string, unknown>;
}

/** Every `update_device_status` message in the recording, in file order. */
function deviceMessages(): Record<string, unknown>[] {
  return readFileSync(RECORDING, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Recorded)
    .filter((line) => line.dir === "s2c" && line.msg?.["type"] === "update_device_status")
    .map((line) => line.msg as Record<string, unknown>);
}

/** The skill list one recorded message states, as the wire spells it. */
function statedSkills(message: Record<string, unknown>): Record<string, unknown>[] {
  const state = message["device_status"] as Record<string, unknown>;
  const skills = state["current_available_skills"];

  return Array.isArray(skills) ? (skills as Record<string, unknown>[]) : [];
}

/** The smallest recorded message that states at least one skill. */
const RECORDED = deviceMessages()
  .filter((message) => statedSkills(message).length > 0)
  .reduce((best, message) =>
    JSON.stringify(message).length < JSON.stringify(best).length ? message : best,
  );

/** The declarations that recorded frame states. */
const RECORDED_SKILLS = statedSkills(RECORDED);

/**
 * Fold one recorded device message through the real session store.
 *
 * @param binding the agent the frame is filed under, and its conversation
 * @param message the recorded message
 * @returns the store holding the folded device state
 */
function foldedStore(
  binding: AvailableSkillsBinding,
  message: Record<string, unknown> = RECORDED,
): ReturnType<typeof createSessionStore> {
  const store = createSessionStore();
  const merger = createEventMerger({ agentId: binding.agentId });
  const changes = merger.ingest({
    type: "update_device_status",
    raw: message,
    at: 1_700_000_000_000,
    envelope: {
      event_seq: 1,
      runtime: { agent_id: binding.agentId, conversation_id: binding.conversationId },
    },
  });

  for (const change of changes) store.ingest(change);

  return store;
}

/** A selector answer, as the store hands it to a subscription. */
interface SelectAnswer {
  readonly selector?: unknown;
  readonly revision?: unknown;
  readonly epoch?: unknown;
  readonly value?: unknown;
}

/**
 * What the selector answers for one binding, through a real subscription.
 *
 * @param store the folded store
 * @param instanceId the reader's own subscription id
 * @param binding the pair the reader asked about
 * @returns the first answer, which the subscription sends during `subscribe`
 */
function answered(
  store: ReturnType<typeof createSessionStore>,
  instanceId: string,
  binding: AvailableSkillsBinding,
): SelectAnswer {
  let captured: SelectAnswer | null = null;

  const stop = store.subscribe(
    {
      instanceId,
      selector: "view.availableSkills",
      params: { agentId: binding.agentId, conversationId: binding.conversationId },
      active: true,
    },
    (result) => {
      captured = result as SelectAnswer;
    },
  );

  stop();

  if (captured === null) throw new Error("the subscription sent no first answer");

  return captured;
}

/**
 * The `session.view` frame text the core would send for one answer.
 *
 * This is the envelope `packages/core/src/session/wiring.ts` emits: the store's
 * result plus the instance it belongs to.
 *
 * @param answer the selector's answer
 * @param instanceId the subscription the answer belongs to
 * @returns the serialized frame
 */
function viewFrame(answer: SelectAnswer, instanceId: string): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: { ...answer, instanceId },
    reqId: "recorded-1",
  });
}

/** One invoke call the reader made. */
interface Submitted {
  readonly channel: string;
  readonly payload: string;
}

/** A bridge stand-in that records what the reader sends. */
function recordingBridge(): {
  readonly sent: Submitted[];
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
} {
  const sent: Submitted[] = [];

  return {
    sent,
    invoke: (channel, payload) => {
      sent.push({
        channel,
        payload: typeof payload === "string" ? payload : JSON.stringify(payload),
      });

      return Promise.resolve(undefined);
    },
  };
}

/** The parsed body of the last frame the reader sent, failing a case when absent. */
function lastBody(sent: readonly Submitted[]): Record<string, unknown> {
  const frame = sent.at(-1);

  if (frame === undefined) throw new Error("the reader sent no frame");

  return (JSON.parse(frame.payload) as { body: Record<string, unknown> }).body;
}

/** A reader watching {@link BINDING}, with the frames it sent collected. */
function watching(): {
  readonly reader: ReturnType<typeof createWorkspaceAvailableSkills>;
  readonly sent: Submitted[];
} {
  const bridge = recordingBridge();
  const reader = createWorkspaceAvailableSkills({
    invoke: bridge.invoke,
    instanceId: "skills-instance-1",
  });

  reader.watch(BINDING);

  return { reader, sent: bridge.sent };
}

/** The real selector answer for one binding, as its `session.view` frame. */
function realFrame(binding: AvailableSkillsBinding = BINDING): SelectAnswer {
  const store = foldedStore(binding);
  const instanceId = "skills-instance-1";

  return answered(store, instanceId, binding);
}

describe("a recorded device frame reaches the surface field by field", () => {
  it("reads the runtime's own list, in its own order, under the watched binding", () => {
    // Red when: the frame is folded for another target, the rows are sorted or
    // rewritten, or a declared list is drawn without the connection it came from.
    const { reader } = watching();
    const answer = realFrame();

    reader.receive(viewFrame(answer, "skills-instance-1"));

    const view = reader.view();

    expect(view.phase).toBe("declared");
    expect(view.binding).toEqual(BINDING);
    expect(view.target).toEqual({
      agentId: BINDING.agentId,
      conversationId: BINDING.conversationId,
    });
    expect(view.connection).toBe(0);
    expect(view.skills).toHaveLength(RECORDED_SKILLS.length);
    expect(view.skills.map((row) => row.id)).toEqual(
      RECORDED_SKILLS.map((row) => row["id"] as string),
    );
  });

  it("keeps every stated field of the recorded row, with no invented text", () => {
    // Red when: an id is trimmed, a source is dropped, a path is rewritten, or a
    // description is made up instead of being the runtime's own (cut, never
    // extended, by the store at its display budget).
    const { reader } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));

    const [first] = reader.view().skills;
    const [recorded] = RECORDED_SKILLS;

    expect(first).toBeDefined();
    expect(recorded).toBeDefined();
    expect(first?.id).toBe(recorded?.["id"]);
    expect(first?.name).toBe(recorded?.["name"]);
    expect(first?.source).toBe(recorded?.["source"]);
    expect(first?.path).toBe(recorded?.["path"]);

    const recordedDescription = String(recorded?.["description"]);

    expect(recordedDescription.startsWith(String(first?.description))).toBe(true);
    expect(String(first?.description).length).toBeLessThanOrEqual(recordedDescription.length);
  });

  it("hands the shared listing only a declared reading", () => {
    // Red when: an absence is handed on as a declaration, which would let a page
    // draw "the runtime states none" for a target nobody read.
    const { reader } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));

    const declared = availableSkillsOf(reader.view());

    expect(declared).not.toBeNull();
    expect(declared?.target).toEqual({
      agentId: BINDING.agentId,
      conversationId: BINDING.conversationId,
    });
    expect(declared?.skills).toHaveLength(RECORDED_SKILLS.length);
    expect(availableSkillsOf(EMPTY_AVAILABLE_SKILLS_VIEW)).toBeNull();
  });

  it("fills the shared command transport's own availableSkills field", () => {
    // Red when: the shell's transport needs a translation this module cannot give,
    // which is how a page ends up drawing a second, differently spelled list.
    const { reader } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));

    const value: ConversationCommandTransport["availableSkills"] = availableSkillsOf(reader.view());

    expect(value?.target).toEqual({
      agentId: BINDING.agentId,
      conversationId: BINDING.conversationId,
    });
    expect(value?.skills).toHaveLength(RECORDED_SKILLS.length);
    expect(value?.repeated).toEqual([]);
  });

  it("asks the selector exactly once, for the binding it was handed", () => {
    // Red when: the reader invents a catalog of its own, polls, or subscribes a
    // target nobody confirmed.
    const { reader, sent } = watching();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.channel).toBeDefined();
    expect(JSON.parse(sent[0]?.payload ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: {
        instanceId: "skills-instance-1",
        selector: "view.availableSkills",
        params: { agentId: BINDING.agentId, conversationId: BINDING.conversationId },
      },
    });
    expect(reader.view().phase).toBe("unstated");

    reader.watch(BINDING);
    expect(sent).toHaveLength(1);
  });
});

describe("a reading is cleared the moment it stops being this window's", () => {
  it("drops the previous target's list when the window binds another conversation", () => {
    // Red when: the old list is drawn until the first answer of the new target
    // arrives, which is the window in which a reader can act on it.
    const { reader, sent } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));
    expect(reader.view().skills).toHaveLength(RECORDED_SKILLS.length);

    reader.watch(OTHER_CONVERSATION);

    expect(reader.view().skills).toEqual([]);
    expect(reader.view().phase).toBe("unstated");
    expect(reader.view().binding).toEqual(OTHER_CONVERSATION);
    expect(lastBody(sent)).toMatchObject({
      selector: "view.availableSkills",
      params: {
        agentId: OTHER_CONVERSATION.agentId,
        conversationId: OTHER_CONVERSATION.conversationId,
      },
    });
  });

  it("empties the list when the window says the moment ended, keeping the binding", () => {
    // Red when: a reload or a rebuilt document leaves the old skill in front of
    // the reader until a frame that may never come.
    const { reader } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));

    reader.clear();

    expect(reader.view().skills).toEqual([]);
    expect(reader.view().phase).toBe("unstated");
    expect(reader.view().binding).toEqual(BINDING);

    // The subscription is still the reader's: a later answer refills it.
    reader.receive(viewFrame(realFrame(), "skills-instance-1"));
    expect(reader.view().phase).toBe("declared");
  });

  it("reads the core's withdrawal as a withdrawal, not as never stated", () => {
    // Red when: a `null` answer after a held list is drawn as "nothing stated
    // yet", which hides that the runtime's declaration was taken away.
    const { reader } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));
    reader.receive(
      viewFrame(
        { selector: "view.availableSkills", revision: 2, epoch: 0, value: null },
        "skills-instance-1",
      ),
    );

    expect(reader.view().phase).toBe("withdrawn");
    expect(reader.view().skills).toEqual([]);
  });

  it("releases the subscription when the window stops watching", () => {
    // Red when: an unwatched reader keeps asking for an agent the window left.
    const { reader, sent } = watching();

    reader.unwatch();

    expect(JSON.parse(sent.at(-1)?.payload ?? "{}")).toMatchObject({
      t: "session.unsubscribe",
      body: { instanceId: "skills-instance-1" },
    });
  });
});

describe("an answer that is not the current statement is not drawn", () => {
  it("ignores a frame for another target", () => {
    // Red when: one conversation's declaration is filed under another's pair.
    const { reader } = watching();
    const other = foldedStore(OTHER_CONVERSATION);
    const answer = answered(other, "skills-instance-1", OTHER_CONVERSATION);

    reader.receive(viewFrame(answer, "skills-instance-1"));

    expect(reader.view().phase).toBe("unstated");
    expect(reader.view().skills).toEqual([]);
  });

  it("ignores a reordered frame", () => {
    // Red when: a late frame puts a list back after a newer answer withdrew it.
    const { reader } = watching();
    const answer = realFrame();

    reader.receive(viewFrame({ ...answer, revision: 5 }, "skills-instance-1"));
    reader.receive(
      viewFrame(
        { selector: "view.availableSkills", revision: 6, epoch: 0, value: null },
        "skills-instance-1",
      ),
    );

    expect(reader.view().phase).toBe("withdrawn");

    reader.receive(viewFrame({ ...answer, revision: 4 }, "skills-instance-1"));

    expect(reader.view().phase).toBe("withdrawn");
  });

  it("keeps the last good reading when a value cannot be read", () => {
    // Red when: a version skew clears declarations the runtime still holds.
    const { reader } = watching();

    reader.receive(viewFrame(realFrame(), "skills-instance-1"));
    reader.receive(
      viewFrame(
        { selector: "view.availableSkills", revision: 99, epoch: 0, value: { skills: "nope" } },
        "skills-instance-1",
      ),
    );

    expect(reader.view().phase).toBe("declared");
    expect(reader.view().skills).toHaveLength(RECORDED_SKILLS.length);
  });

  it("says unreadable only when nothing was ever read", () => {
    // Red when: the first broken answer is drawn as an empty declaration.
    const { reader } = watching();

    reader.receive(
      viewFrame(
        { selector: "view.availableSkills", revision: 4, epoch: 0, value: { target: null } },
        "skills-instance-1",
      ),
    );

    expect(reader.view().phase).toBe("unreadable");
    expect(reader.view().skills).toEqual([]);
  });

  it("draws a stated zero as declared and empty, which is not unstated", () => {
    // Red when: "this runtime stated none" and "nothing has been stated" collapse,
    // which lets a page claim a fact about an agent it never read.
    const { reader } = watching();
    const answer = {
      selector: "view.availableSkills",
      revision: 5,
      epoch: 0,
      value: {
        target: { agentId: BINDING.agentId, conversationId: BINDING.conversationId },
        connection: 0,
        skills: [],
        repeated: [],
      },
    };

    reader.receive(viewFrame(answer, "skills-instance-1"));

    const view: AvailableSkillsView = reader.view();

    expect(view.phase).toBe("declared");
    expect(view.skills).toEqual([]);
    expect(availableSkillsOf(view)).not.toBeNull();
  });
});
