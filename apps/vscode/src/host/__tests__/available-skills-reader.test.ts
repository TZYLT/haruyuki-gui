/**
 * The panel's available-skill reading, from a recorded device frame to the state
 * a document draws.
 *
 * What these cases exist to catch:
 *   - a reading that keeps a list the previous binding, activation or child
 *     process stated, so a document draws a skill under a runtime that never
 *     offered it;
 *   - a frame for another instance, another target or an older epoch/revision
 *     applied as the current one;
 *   - a value that cannot be read treated as "the runtime states none";
 *   - a document that never hears the clear, because the reader only cleared its
 *     own copy.
 *
 * The chain is the shipped one: the frame below is read from
 * `fixtures/engine/recordings`, merged by the real event merger, folded by the
 * real session store and answered by the real `view.availableSkills` selector.
 * The reader is then handed the exact `session.view` text the core child emits.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createEventMerger, createSessionStore } from "@haruyuki/core";
import type { ConversationCommandTransport } from "@haruyuki/ui";

import {
  createAvailableSkillsReader,
  availableSkillsOf,
  EMPTY_AVAILABLE_SKILLS_READING,
  type AvailableSkillsIdentity,
  type AvailableSkillsReader,
  type SkillsStateMessage,
} from "../available-skills-reader.js";

/** The binding the host confirmed for the document under test. */
const IDENTITY: AvailableSkillsIdentity = {
  agentId: "agent-local-1",
  conversationId: "conversation-a",
  homeId: "home-a",
  connectionGeneration: "activation-1",
};

/** The same agent in the same home, on another conversation. */
const OTHER_CONVERSATION: AvailableSkillsIdentity = {
  ...IDENTITY,
  conversationId: "conversation-b",
};

/** The recording this suite reads its device frames from. */
const RECORDING = new URL(
  "../../../../../fixtures/engine/recordings/approval.jsonl",
  import.meta.url,
);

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
 * @param identity the pair the frame is filed under, and its home
 * @param message the recorded message
 * @returns the store holding the folded device state
 */
function foldedStore(
  identity: AvailableSkillsIdentity,
  message: Record<string, unknown> = RECORDED,
): ReturnType<typeof createSessionStore> {
  const store = createSessionStore();
  const merger = createEventMerger({ agentId: identity.agentId });
  const changes = merger.ingest({
    type: "update_device_status",
    raw: message,
    at: 1_700_000_000_000,
    envelope: {
      event_seq: 1,
      runtime: { agent_id: identity.agentId, conversation_id: identity.conversationId },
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
 * The `session.view` frame text the core child would emit for one subscription.
 *
 * @param identity the pair the subscription was scoped to
 * @param instanceId the reader's own subscription id
 * @param revisionOverride a revision to restate the answer with, for ordering cases
 * @param valueOverride a value to restate the answer with, for malformed cases
 * @returns the serialized frame
 */
function viewFrame(
  identity: AvailableSkillsIdentity = IDENTITY,
  instanceId: string,
  revisionOverride?: number,
  valueOverride?: unknown,
): string {
  const store = foldedStore(identity);
  const answers: SelectAnswer[] = [];

  const stop = store.subscribe(
    {
      instanceId,
      selector: "view.availableSkills",
      params: { agentId: identity.agentId, conversationId: identity.conversationId },
      active: true,
    },
    (result) => {
      answers.push(result as SelectAnswer);
    },
  );

  stop();

  const captured = answers[0];

  if (captured === undefined) throw new Error("the subscription sent no first answer");

  const body = {
    ...captured,
    ...(revisionOverride === undefined ? {} : { revision: revisionOverride }),
    ...(valueOverride === undefined ? {} : { value: valueOverride }),
    instanceId,
  };

  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body,
    reqId: "recorded-1",
  });
}

/** One request the reader sent. */
interface SentRequest {
  readonly payload: string;
  readonly body: {
    readonly instanceId?: unknown;
    readonly selector?: unknown;
    readonly params?: { readonly agentId?: unknown; readonly conversationId?: unknown };
  };
}

/** A reader harness: the handle, what it sent, what it posted and its identity. */
interface Harness {
  readonly reader: AvailableSkillsReader;
  readonly sent: SentRequest[];
  readonly posted: SkillsStateMessage[];
  identity(identity: AvailableSkillsIdentity | null): void;
}

/**
 * Build one reader and open its subscription.
 *
 * @param identity the binding the host confirms
 * @returns the harness
 */
function harness(identity: AvailableSkillsIdentity | null = IDENTITY): Harness {
  const sent: SentRequest[] = [];
  const posted: SkillsStateMessage[] = [];
  let current = identity;

  const reader = createAvailableSkillsReader({
    send: (payload) => {
      sent.push({ payload, body: (JSON.parse(payload) as { body: SentRequest["body"] }).body });

      return true;
    },
    identity: () => current,
    post: (message) => {
      posted.push(message);
    },
  });

  reader.bind();

  return {
    reader,
    sent,
    posted,
    identity(next) {
      current = next;
    },
  };
}

/** The subscription id the last subscribe frame named, failing a case when absent. */
function subscribedId(sent: readonly SentRequest[]): string {
  for (let index = sent.length - 1; index >= 0; index -= 1) {
    const frame = JSON.parse(sent[index]?.payload ?? "{}") as {
      t?: string;
      body?: { instanceId?: unknown };
    };
    const id = frame.body?.instanceId;

    if (frame.t === "session.subscribe" && typeof id === "string") return id;
  }

  throw new Error("the reader sent no subscription");
}

/** @param sent the frames one subscriber sent @returns the frame types, in order */
function frameTypes(sent: readonly SentRequest[]): string[] {
  return sent.map((frame) => String((JSON.parse(frame.payload) as { t?: string }).t));
}

describe("a recorded device frame reaches the document field by field", () => {
  it("subscribes the host's confirmed binding and nothing else", () => {
    // Red when: the reader opens a subscription for a target the page named, or
    // asks for more than the one selector it reads.
    const { sent } = harness();

    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.payload ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: {
        selector: "view.availableSkills",
        params: { agentId: IDENTITY.agentId, conversationId: IDENTITY.conversationId },
      },
    });
  });

  it("reads the runtime's own list, in its own order, under the confirmed binding", () => {
    // Red when: rows are sorted or rewritten, or a declared list is drawn without
    // the connection it came from.
    const { reader, sent, posted } = harness();
    const id = subscribedId(sent);

    reader.receive(viewFrame(IDENTITY, id));

    const reading = reader.reading();

    expect(reading?.phase).toBe("declared");
    expect(reading?.binding).toEqual(IDENTITY);
    expect(reading?.target).toEqual({
      agentId: IDENTITY.agentId,
      conversationId: IDENTITY.conversationId,
    });
    expect(reading?.connection).toBe(0);
    expect(reading?.skills.map((row) => row.id)).toEqual(
      RECORDED_SKILLS.map((row) => row["id"] as string),
    );

    const state = posted.at(-1);

    expect(state?.kind).toBe("skills.state");
    expect(state?.agentId).toBe(IDENTITY.agentId);
    expect(state?.conversationId).toBe(IDENTITY.conversationId);
    expect(state?.homeId).toBe(IDENTITY.homeId);
    expect(state?.connectionGeneration).toBe(IDENTITY.connectionGeneration);
    expect(state?.reading.phase).toBe("declared");
    expect(state?.reading.skills).toHaveLength(RECORDED_SKILLS.length);

    // The command surface takes this value directly: one target, the rows and the
    // repeated ids, with no envelope of this module's own around them.
    expect(state?.availableSkills).toEqual({
      target: { agentId: IDENTITY.agentId, conversationId: IDENTITY.conversationId },
      skills: state?.reading.skills,
      repeated: [],
    });
  });

  it("keeps every stated field of the recorded row, with no invented text", () => {
    // Red when: an id is trimmed, a source is dropped, a path is rewritten, or a
    // description is made up instead of being the runtime's own.
    const { reader, sent } = harness();
    const id = subscribedId(sent);

    reader.receive(viewFrame(IDENTITY, id));

    const [first] = reader.reading()?.skills ?? [];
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
    // Red when: an absence is handed on as a declaration.
    const { reader, sent } = harness();
    const id = subscribedId(sent);

    reader.receive(viewFrame(IDENTITY, id));

    const declared = availableSkillsOf(reader.reading() ?? EMPTY_AVAILABLE_SKILLS_READING);

    expect(declared).not.toBeNull();
    expect(declared?.skills).toHaveLength(RECORDED_SKILLS.length);
    expect(availableSkillsOf(EMPTY_AVAILABLE_SKILLS_READING)).toBeNull();
  });

  it("fills the shared command transport's own availableSkills field", () => {
    // Red when: the document needs a translation this module cannot give, which
    // is how a panel ends up drawing a second, differently spelled list.
    const { reader, sent, posted } = harness();
    const id = subscribedId(sent);

    reader.receive(viewFrame(IDENTITY, id));

    const value: ConversationCommandTransport["availableSkills"] =
      posted.at(-1)?.availableSkills ?? null;

    expect(value?.target).toEqual({
      agentId: IDENTITY.agentId,
      conversationId: IDENTITY.conversationId,
    });
    expect(value?.skills).toHaveLength(RECORDED_SKILLS.length);
    expect(value?.repeated).toEqual([]);
  });
});

describe("a reading is cleared the moment it stops being this document's", () => {
  it("releases the old subscription and posts the clear when the document rebinds", () => {
    // Red when: the old list stays on screen until the new target answers, or the
    // old subscription keeps asking for a conversation the document left.
    const harnessed = harness();
    const id = subscribedId(harnessed.sent);

    harnessed.reader.receive(viewFrame(IDENTITY, id));
    expect(harnessed.reader.reading()?.skills).toHaveLength(RECORDED_SKILLS.length);

    harnessed.identity(OTHER_CONVERSATION);
    harnessed.reader.bind();

    expect(frameTypes(harnessed.sent)).toContain("session.unsubscribe");
    expect(harnessed.reader.reading()?.skills).toEqual([]);
    expect(harnessed.reader.reading()?.phase).toBe("unstated");
    expect(harnessed.reader.reading()?.binding).toEqual(OTHER_CONVERSATION);
    expect(harnessed.posted.at(-1)?.reading.phase).toBe("unstated");
    expect(harnessed.posted.at(-1)?.availableSkills).toBeNull();
    expect(JSON.parse(harnessed.sent.at(-1)?.payload ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: {
        params: {
          agentId: OTHER_CONVERSATION.agentId,
          conversationId: OTHER_CONVERSATION.conversationId,
        },
      },
    });
  });

  it("adopts a restarted child by clearing and asking again", () => {
    // Red when: the document keeps the old process's list and never re-subscribes,
    // so a replaced child's empty store is never asked.
    const harnessed = harness();
    const first = subscribedId(harnessed.sent);

    harnessed.reader.receive(viewFrame(IDENTITY, first));
    harnessed.reader.replay();

    expect(harnessed.reader.reading()?.phase).toBe("unstated");
    expect(harnessed.reader.reading()?.skills).toEqual([]);

    const second = subscribedId(harnessed.sent);

    expect(second).not.toBe(first);
    expect(harnessed.posted.at(-1)?.reading.phase).toBe("unstated");
    expect(harnessed.posted.at(-1)?.availableSkills).toBeNull();
  });

  it("releases everything when the host has no confirmed binding", () => {
    // Red when: a document with no binding keeps reading for the binding it had,
    // or never hears that the reading was taken away.
    const harnessed = harness();
    const id = subscribedId(harnessed.sent);

    harnessed.reader.receive(viewFrame(IDENTITY, id));
    harnessed.identity(null);
    harnessed.reader.bind();

    expect(frameTypes(harnessed.sent)).toContain("session.unsubscribe");
    expect(harnessed.reader.reading()?.phase).toBe("unstated");
    expect(harnessed.reader.reading()?.binding).toBeNull();

    // The clear reaches the document on the binding it was last told about.
    const last = harnessed.posted.at(-1);

    expect(last?.agentId).toBe(IDENTITY.agentId);
    expect(last?.conversationId).toBe(IDENTITY.conversationId);
    expect(last?.reading.phase).toBe("unstated");
    expect(last?.availableSkills).toBeNull();

    // A frame that arrives after the release is not this document's.
    harnessed.reader.receive(viewFrame(IDENTITY, id));
    expect(harnessed.reader.reading()?.skills).toEqual([]);
  });

  it("stops reading after the document is disposed", () => {
    // Red when: a closed document's reader keeps a subscription alive.
    const harnessed = harness();
    const id = subscribedId(harnessed.sent);

    harnessed.reader.dispose();

    expect(frameTypes(harnessed.sent)).toContain("session.unsubscribe");

    harnessed.reader.receive(viewFrame(IDENTITY, id));

    expect(harnessed.reader.reading()?.phase).toBe("unstated");
  });
});

describe("an answer that is not the current statement is not drawn", () => {
  it("ignores a frame for another target", () => {
    // Red when: one conversation's list is drawn under another's pair.
    const harnessed = harness();
    const id = subscribedId(harnessed.sent);

    harnessed.reader.receive(viewFrame(OTHER_CONVERSATION, id));

    expect(harnessed.reader.reading()?.phase).toBe("unstated");
  });

  it("ignores a frame for another subscription", () => {
    // Red when: another document's answer is applied to this one.
    const harnessed = harness();

    harnessed.reader.receive(viewFrame(IDENTITY, "another-document"));

    expect(harnessed.reader.reading()?.phase).toBe("unstated");
  });

  it("ignores a reordered frame", () => {
    // Red when: an older epoch/revision arrives late and resurrects a list.
    const harnessed = harness();
    const id = subscribedId(harnessed.sent);

    harnessed.reader.receive(viewFrame(IDENTITY, id, 9));
    harnessed.reader.receive(viewFrame(IDENTITY, id, 3, null));

    expect(harnessed.reader.reading()?.phase).toBe("declared");
  });

  it("keeps the last good reading when a value cannot be read", () => {
    // Red when: a version skew clears declarations the runtime still holds.
    const { reader, sent } = harness();
    const id = subscribedId(sent);

    reader.receive(viewFrame(IDENTITY, id));
    reader.receive(viewFrame(IDENTITY, id, 99, { target: "not a record" }));

    expect(reader.reading()?.phase).toBe("declared");
    expect(reader.reading()?.skills).toHaveLength(RECORDED_SKILLS.length);
  });

  it("draws the core's withdrawal as a withdrawal, not as never stated", () => {
    // Red when: a `null` after a held list hides that the runtime's declaration
    // was taken away by a connection boundary.
    const { reader, sent } = harness();
    const id = subscribedId(sent);

    reader.receive(viewFrame(IDENTITY, id));
    reader.receive(viewFrame(IDENTITY, id, 2, null));

    expect(reader.reading()?.phase).toBe("withdrawn");
    expect(reader.reading()?.skills).toEqual([]);
  });

  it("draws a stated zero as declared and empty, which is not unstated", () => {
    // Red when: "stated none" and "not stated yet" collapse into one sentence.
    const { reader, sent } = harness();
    const id = subscribedId(sent);

    reader.receive(
      viewFrame(IDENTITY, id, 1, {
        target: { agentId: IDENTITY.agentId, conversationId: IDENTITY.conversationId },
        connection: 0,
        skills: [],
        repeated: [],
      }),
    );

    expect(reader.reading()?.phase).toBe("declared");
    expect(reader.reading()?.skills).toEqual([]);
    expect(availableSkillsOf(reader.reading() ?? EMPTY_AVAILABLE_SKILLS_READING)).not.toBeNull();
  });
});
