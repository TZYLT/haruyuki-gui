/**
 * The page's skill wiring, from a recorded device frame to the state a document
 * draws.
 *
 * What this file is about
 *   The reader beside the connector already proves how one frame is read. This
 *   file proves the link's half: that the tap on the child's frame stream feeds
 *   exactly the frames of one selector into the reader, that the binding the host
 *   confirmed is the one the subscription is filed under, and that a restarted
 *   child, a moved activation and a released document each end the reading that
 *   belonged to the previous moment.
 *
 * What a case may go red on
 *   - a state posted for a document that was never bound, which would draw one
 *     target's skills under another;
 *   - a frame for another subscription, another connection or an older revision
 *     applied as the current one;
 *   - a moved activation that keeps the old subscription and the old list;
 *   - a document that never hears the clear because the connector only emptied
 *     its own copy.
 *
 * The chain is the shipped one: the frame below is read from
 * `fixtures/engine/recordings`, merged by the real event merger, folded by the
 * real session store and answered by the real `view.availableSkills` selector.
 * The connector is handed the exact `session.view` text the core child emits.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createEventMerger, createSessionStore } from "@haruyuki/core";

import type { SkillsStateMessage } from "../available-skills-reader.js";
import {
  connectPageAvailableSkills,
  createPageFrameTap,
  type PageAvailableSkills,
  type PageAvailableSkillsDeps,
} from "../page-available-skills.js";
import type { ConversationIdentity } from "../conversation-feed.js";
import type { FrameListener, StatusListener } from "../core-host.js";
import type { CoreFrame, CoreStatusSnapshot } from "../../core/ipc.js";

/** The binding the host confirmed for the document under test. */
const TARGET: ConversationIdentity = { agentId: "agent-local-1", conversationId: "conversation-a" };

/** The activation the document was opened against. */
const ACTIVATION = { home: "home-a", generation: 1 };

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
 * Restate one recorded device message with a different skill list.
 *
 * @param message the recorded message
 * @param skills the list the device status should carry
 * @returns a message the merger accepts
 */
function withSkills(
  message: Record<string, unknown>,
  skills: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const status = message["device_status"] as Record<string, unknown>;

  return { ...message, device_status: { ...status, current_available_skills: skills } };
}

/**
 * Fold one device message through the real session store.
 *
 * @param identity the pair the frame is filed under, and its home
 * @param message the recorded message
 * @returns the store holding the folded device state
 */
function foldedStore(
  identity: ConversationIdentity,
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

/** One selector answer, as the store hands it to a subscription. */
interface SelectAnswer {
  readonly selector?: unknown;
  readonly revision?: unknown;
  readonly epoch?: unknown;
  readonly value?: unknown;
}

/**
 * The `session.view` frame the core child would emit for one subscription.
 *
 * @param identity the pair the subscription was scoped to
 * @param instanceId the reader's own subscription id
 * @param revisionOverride a revision to restate the answer with
 * @param valueOverride a value to restate the answer with
 * @param message the device message to fold first
 * @returns the serialized frame
 */
function viewFrame(
  identity: ConversationIdentity,
  instanceId: string,
  revisionOverride?: number,
  valueOverride?: unknown,
  message: Record<string, unknown> = RECORDED,
): string {
  const store = foldedStore(identity, message);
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

/** One request the connector sent to the child. */
interface SentRequest {
  readonly payload: string;
  readonly body: {
    readonly instanceId?: unknown;
    readonly selector?: unknown;
    readonly params?: { readonly agentId?: unknown; readonly conversationId?: unknown };
  };
}

/** A connector harness: the handle, the child it talks to and what it posted. */
interface Harness {
  readonly handle: PageAvailableSkills;
  readonly sent: SentRequest[];
  readonly posted: SkillsStateMessage[];
  readonly identity: { current: ConversationIdentity | null };
  readonly activation: { current: { home: string; generation: number } | null };
  deliver(frame: string): void;
  status(): void;
  settle(): void;
  subscribedId(): string;
}

/**
 * Build one connector over a child that records what it was asked and answers
 * nothing until a case delivers a frame.
 *
 * @returns the harness
 */
function harness(): Harness {
  const sent: SentRequest[] = [];
  const posted: SkillsStateMessage[] = [];
  const identity: Harness["identity"] = { current: TARGET };
  const activation: Harness["activation"] = { current: ACTIVATION };
  const listeners = {
    frame: new Set<FrameListener>(),
    status: new Set<StatusListener>(),
    settle: new Set<() => void>(),
  };

  const core: PageAvailableSkillsDeps["core"] = {
    onFrame(callback) {
      listeners.frame.add(callback);

      return () => {
        listeners.frame.delete(callback);
      };
    },
    onStatus(callback) {
      listeners.status.add(callback);

      return () => {
        listeners.status.delete(callback);
      };
    },
    sessionRequest(payload) {
      sent.push({ payload, body: (JSON.parse(payload) as { body: SentRequest["body"] }).body });

      return true;
    },
  };

  const conversation: PageAvailableSkillsDeps["conversation"] = {
    get identity() {
      return identity.current;
    },
    subscribe(listener) {
      listeners.settle.add(listener);

      return () => {
        listeners.settle.delete(listener);
      };
    },
  };

  const handle = connectPageAvailableSkills(
    { core, conversation, draftActivation: () => activation.current, log: () => undefined },
    (message) => {
      posted.push(message as SkillsStateMessage);
    },
  );

  return {
    handle,
    sent,
    posted,
    identity,
    activation,
    deliver(frame) {
      for (const listener of [...listeners.frame]) {
        listener({ kind: "frame", channel: "control", payload: frame });
      }
    },
    status() {
      for (const listener of [...listeners.status]) {
        listener({ phase: "ready" });
      }
    },
    settle() {
      for (const listener of [...listeners.settle]) listener();
    },
    subscribedId() {
      for (let index = sent.length - 1; index >= 0; index -= 1) {
        const frame = JSON.parse(sent[index]?.payload ?? "{}") as {
          t?: string;
          body?: { instanceId?: unknown };
        };
        const id = frame.body?.instanceId;

        if (frame.t === "session.subscribe" && typeof id === "string") return id;
      }

      throw new Error("the connector sent no subscription");
    },
  };
}

/** @param sent the frames one connector sent @returns the frame types, in order */
function frameTypes(sent: readonly SentRequest[]): string[] {
  return sent.map((frame) => String((JSON.parse(frame.payload) as { t?: unknown }).t));
}

describe("a recorded device frame becomes the document's own state", () => {
  it("subscribes this host's confirmed binding, only when the document asks", () => {
    // Red when: the connector opens a subscription before a page is listening,
    // or files it under a pair the page named.
    const harnessed = harness();

    expect(harnessed.sent).toHaveLength(0);

    harnessed.handle.bind();

    expect(harnessed.sent).toHaveLength(1);
    expect(JSON.parse(harnessed.sent[0]?.payload ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: {
        selector: "view.availableSkills",
        params: { agentId: TARGET.agentId, conversationId: TARGET.conversationId },
      },
    });
  });

  it("posts the runtime's own list, field by field, under the confirmed binding", () => {
    // Red when: a row is rewritten, a source dropped, or the target restated by
    // the frame is trusted over the binding this host confirmed.
    const harnessed = harness();

    harnessed.handle.bind();
    harnessed.deliver(viewFrame(TARGET, harnessed.subscribedId()));

    const state = harnessed.posted.at(-1);

    expect(state?.kind).toBe("skills.state");
    expect(state?.agentId).toBe(TARGET.agentId);
    expect(state?.conversationId).toBe(TARGET.conversationId);
    expect(state?.homeId).toBe(ACTIVATION.home);
    expect(state?.connectionGeneration).toBe(String(ACTIVATION.generation));
    expect(state?.reading.phase).toBe("declared");
    expect(state?.reading.skills).toHaveLength(RECORDED_SKILLS.length);

    // The command surface takes this value directly: one target, the rows and
    // the repeated ids, with no envelope of the connector's own around them.
    expect(state?.availableSkills).toEqual({
      target: { agentId: TARGET.agentId, conversationId: TARGET.conversationId },
      skills: state?.reading.skills,
      repeated: [],
    });

    const [first] = state?.reading.skills ?? [];
    const [recorded] = RECORDED_SKILLS;

    expect(first?.id).toBe(recorded?.["id"]);
    expect(first?.name).toBe(recorded?.["name"]);
    expect(first?.source).toBe(recorded?.["source"]);
    expect(first?.path).toBe(recorded?.["path"]);
  });

  it("tells 'stated none' apart from 'not stated yet'", () => {
    // Red when: an absence is handed on as an empty declaration, or an empty
    // declaration as an absence. The command surface words the two differently.
    const empty = harness();

    empty.deliver(viewFrame(TARGET, "no-subscription-yet"));

    expect(empty.posted).toHaveLength(0);

    empty.handle.bind();
    empty.deliver(
      viewFrame(TARGET, empty.subscribedId(), undefined, undefined, withSkills(RECORDED, [])),
    );

    const stated = empty.posted.at(-1);

    expect(stated?.reading.phase).toBe("declared");
    expect(stated?.reading.skills).toEqual([]);
    expect(stated?.availableSkills).toEqual({
      target: { agentId: TARGET.agentId, conversationId: TARGET.conversationId },
      skills: [],
      repeated: [],
    });

    // The core withdraws the catalog on a connection boundary; that is a held
    // list taken away, not a runtime that never stated one.
    empty.deliver(viewFrame(TARGET, empty.subscribedId(), 2, null));

    expect(empty.posted.at(-1)?.reading.phase).toBe("withdrawn");
    expect(empty.posted.at(-1)?.availableSkills).toBeNull();

    const absent = harness();

    absent.handle.bind();
    absent.deliver(viewFrame(TARGET, absent.subscribedId(), 2, null));

    expect(absent.posted.at(-1)?.reading.phase).toBe("unstated");
    expect(absent.posted.at(-1)?.availableSkills).toBeNull();
  });

  it("ignores a frame for another subscription, another selector or an older revision", () => {
    // Red when: a frame that is not this document's answer replaces what it draws.
    const harnessed = harness();

    harnessed.handle.bind();
    harnessed.deliver(viewFrame(TARGET, harnessed.subscribedId()));

    const declared = harnessed.posted.at(-1);
    const id = harnessed.subscribedId();

    harnessed.deliver(viewFrame(TARGET, `${id}-other`));
    expect(harnessed.posted.at(-1)).toBe(declared);

    const newer = harnessed.posted.length;

    harnessed.deliver(viewFrame(TARGET, id, 9));
    // A newer answer for this subscription is applied.
    expect(harnessed.posted.length).toBe(newer + 1);

    harnessed.deliver(viewFrame(TARGET, id, 8));
    // An older one is a reordering, not news.
    expect(harnessed.posted.length).toBe(newer + 1);

    harnessed.deliver(viewFrame(TARGET, id, 9, { skills: "nope" }));
    // A value that cannot be read is not a withdrawal: the last good list stands.
    expect(harnessed.posted.at(-1)?.reading.skills).toHaveLength(RECORDED_SKILLS.length);
  });

  it("empties the document before a moved activation is asked again", () => {
    // Red when: the previous connection's list stays on screen until the new
    // subscription answers, or the old subscription keeps asking for it.
    const harnessed = harness();

    harnessed.handle.bind();
    harnessed.deliver(viewFrame(TARGET, harnessed.subscribedId()));
    expect(harnessed.posted.at(-1)?.availableSkills).not.toBeNull();

    const previousId = harnessed.subscribedId();

    harnessed.activation.current = { home: ACTIVATION.home, generation: 2 };
    harnessed.status();

    expect(frameTypes(harnessed.sent)).toContain("session.unsubscribe");
    expect(harnessed.posted.at(-1)?.reading.phase).toBe("unstated");
    expect(harnessed.posted.at(-1)?.availableSkills).toBeNull();

    const nextId = harnessed.subscribedId();

    expect(nextId).not.toBe(previousId);

    // The old connection's answer is not this connection's answer.
    harnessed.deliver(viewFrame(TARGET, previousId));
    expect(harnessed.posted.at(-1)?.availableSkills).toBeNull();

    harnessed.deliver(viewFrame(TARGET, nextId));
    expect(harnessed.posted.at(-1)?.availableSkills).not.toBeNull();
  });

  it("follows a pair the feed settles on, and clears when it is withdrawn", () => {
    // Red when: the connector keeps reading for a conversation the window left,
    // or a document mounted before the pair resolved never hears about it.
    const harnessed = harness();

    harnessed.identity.current = null;
    harnessed.handle.bind();

    expect(harnessed.sent).toHaveLength(0);
    expect(harnessed.posted).toHaveLength(0);

    harnessed.identity.current = TARGET;
    harnessed.settle();
    harnessed.status();

    expect(JSON.parse(harnessed.sent.at(-1)?.payload ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: { params: { agentId: TARGET.agentId, conversationId: TARGET.conversationId } },
    });

    harnessed.identity.current = null;
    harnessed.status();

    expect(frameTypes(harnessed.sent)).toContain("session.unsubscribe");
    expect(harnessed.posted.at(-1)?.reading.phase).toBe("unstated");
  });

  it("stops posting the moment the document is released", () => {
    // Red when: a frame after the link's disposal still posts into a document
    // that is gone.
    const harnessed = harness();

    harnessed.handle.bind();
    harnessed.deliver(viewFrame(TARGET, harnessed.subscribedId()));

    const posted = harnessed.posted.length;

    harnessed.handle.dispose();
    harnessed.deliver(viewFrame(TARGET, harnessed.subscribedId()));
    harnessed.handle.bind();

    expect(harnessed.posted.length).toBe(posted);
  });
});

describe("the link's one frame subscription", () => {
  it("adds the reading behind the forwarder's subscription instead of a second one", () => {
    // Red when: the reading opens its own subscription on the child's stream.
    // The link's start contract is that the frame subscription exists before the
    // child is forked; a second listener makes the order between them an accident,
    // and the first batch reaches whichever was installed first.
    const subscribers = new Set<FrameListener>();
    let subscriptions = 0;
    const core: PageAvailableSkillsDeps["core"] = {
      onFrame(callback) {
        subscriptions += 1;
        subscribers.add(callback);

        return () => {
          subscribers.delete(callback);
        };
      },
      onStatus: () => () => undefined,
      sessionRequest: () => true,
    };
    const conversation: PageAvailableSkillsDeps["conversation"] = {
      identity: TARGET,
      subscribe: () => () => undefined,
    };
    const frames = createPageFrameTap(core);
    const forwarded: CoreFrame[] = [];
    const handle = connectPageAvailableSkills(
      { core, conversation, frames, draftActivation: () => ACTIVATION },
      () => undefined,
    );

    // The link's forwarder is the other reader behind the same subscription.
    const stopForwarding = frames.port.onFrame((frame) => {
      forwarded.push(frame);
    });

    expect(subscriptions).toBe(1);

    const frame: CoreFrame = { kind: "frame", channel: "control", payload: "{}" };

    for (const subscriber of [...subscribers]) subscriber(frame);

    expect(forwarded).toEqual([frame]);

    stopForwarding();
    handle.dispose();

    // A released link leaves the child with nothing to call, and takes no new
    // subscription on the way out.
    expect(subscribers.size).toBe(0);
    expect(subscriptions).toBe(1);
  });
});
