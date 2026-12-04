import type { ReloadCommandState } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import { createPanelReloadSync, reloadStateOf } from "../reload-sync.js";

const FIRST = { agentId: "agent-a", conversationId: "first" };
const SECOND = { agentId: "agent-a", conversationId: "second" };
const OTHER_AGENT = { agentId: "agent-b", conversationId: "first" };

/** One state message, as a document receives it. */
interface Posted {
  readonly kind: string;
  readonly agentId: unknown;
  readonly conversationId: unknown;
  readonly seq: unknown;
  readonly state: unknown;
}

/**
 * One panel document: it shows a conversation, and it records what reaches it.
 *
 * `target` is a function because a document rebinds: the same document can move
 * from one conversation to another, and the sync asks who it is showing at the
 * moment it publishes rather than remembering who it was.
 */
function createDocument(initial: typeof FIRST | null): {
  document: { target: () => typeof FIRST | null; post: (message: Posted) => void };
  received: Posted[];
  show: (target: typeof FIRST | null) => void;
} {
  let current = initial;
  const received: Posted[] = [];

  return {
    document: {
      target: () => current,
      post: (message) => {
        received.push(message);
      },
    },
    received,
    show: (target) => {
      current = target;
    },
  };
}

/** A document whose post throws, standing in for a webview that went away. */
function createBrokenDocument(initial: typeof FIRST): {
  document: { target: () => typeof FIRST; post: () => void };
  attempts: () => number;
} {
  let attempts = 0;

  return {
    document: {
      target: () => initial,
      post: () => {
        attempts += 1;
        throw new Error("the panel is gone");
      },
    },
    attempts: () => attempts,
  };
}

/** @param received every message one document saw @returns the states, in order */
function statesOf(received: Posted[]): Array<ReloadCommandState | null> {
  return received.map((message) => message.state as ReloadCommandState | null);
}

/** The two documents plus the host's one state holder, wired as production does. */
function createFixture(): {
  sync: ReturnType<typeof createPanelReloadSync>;
  log: ReturnType<typeof vi.fn>;
  first: ReturnType<typeof createDocument>;
  second: ReturnType<typeof createDocument>;
} {
  const log = vi.fn();
  const sync = createPanelReloadSync(log);
  const first = createDocument(FIRST);
  const second = createDocument(FIRST);

  sync.connect(first.document);
  sync.connect(second.document);

  // The connect replay is the subject of its own cases; here the two documents are
  // already attached, so the fixture starts from an empty transcript.
  first.received.length = 0;
  second.received.length = 0;

  return { sync, log, first, second };
}

describe("reload state across editor panels", () => {
  it("keeps the unknown outcome after a disconnected request returns", () => {
    const { sync, first, second } = createFixture();
    const started = sync.begin(FIRST);
    if (started.kind !== "started") throw new Error("the first press must start");

    sync.failAll();
    sync.settle(FIRST, started.token, { kind: "completed", output: "late reply" });

    expect(statesOf(first.received)).toEqual([{ kind: "pending" }, { kind: "unknown" }]);
    expect(statesOf(second.received)).toEqual(statesOf(first.received));
  });

  it("keeps two conversations from seeing each other's reload", () => {
    const { sync, first, second } = createFixture();

    second.show(SECOND);

    const started = sync.begin(FIRST);

    expect(started.kind).toBe("started");
    expect(statesOf(first.received)).toEqual([{ kind: "pending" }]);

    // The other conversation is a different binding: nothing about it moved.
    expect(second.received).toEqual([]);

    if (started.kind === "started") {
      sync.settle(FIRST, started.token, { kind: "completed", output: "done" });
    }

    expect(statesOf(first.received)).toEqual([
      { kind: "pending" },
      { kind: "completed", output: "done" },
    ]);
    expect(second.received).toEqual([]);
  });

  it("shows one state to both mirrors of the same conversation", () => {
    const { sync, first, second } = createFixture();

    const started = sync.begin(FIRST);

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "refused", reason: "no" });

    // Two documents, one conversation, one sequence of states: a mirror is a second
    // view of one binding, not a second binding.
    expect(statesOf(first.received)).toEqual([
      { kind: "pending" },
      { kind: "refused", reason: "no" },
    ]);
    expect(statesOf(second.received)).toEqual(statesOf(first.received));
  });

  it("reads a lost answer as unknown and a refusal as refused", () => {
    // The three codes that say "the command was written and its answer was
    // lost". A receipt drawn as a refusal would let a mirror tell the reader
    // nothing happened, when a reload may already have replaced the conversation.
    for (const code of ["TIMEOUT", "MALFORMED_RESPONSE", "NOT_CONNECTED"] as const) {
      expect(reloadStateOf({ ok: false, code, detail: "lost" })).toEqual({ kind: "unknown" });
    }

    // Accepted is not answered: the wire took the command and the engine has not
    // said what it did.
    expect(reloadStateOf({ ok: true, completion: "accepted" })).toEqual({ kind: "unknown" });

    // The engine's own refusal is a fact that nothing ran, and it keeps the words
    // the reader is meant to see.
    expect(reloadStateOf({ ok: false, code: "REJECTED", engineText: "not in this mode" })).toEqual({
      kind: "refused",
      reason: "not in this mode",
    });

    // The host's own pre-flight refusal is a fact too, with its own sentence.
    expect(
      reloadStateOf({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE", detail: "no pool" }),
    ).toEqual({ kind: "refused", reason: "no pool" });
  });

  it("starts one attempt only: a second press is busy and gets no token", () => {
    const { sync, first, second } = createFixture();

    const started = sync.begin(FIRST);
    const joined = sync.begin(FIRST);

    expect(started.kind).toBe("started");
    // Busy rather than the running attempt's token: a document that sent nothing
    // must not be able to settle a command.
    expect(joined).toEqual({ kind: "busy" });

    expect(statesOf(first.received)).toEqual([{ kind: "pending" }]);
    expect(statesOf(second.received)).toEqual([{ kind: "pending" }]);
  });

  it("replays the running state to a document that arrives during the attempt", () => {
    const { sync } = createFixture();
    const late = createDocument(FIRST);

    sync.begin(FIRST);
    late.received.length = 0;
    sync.connect(late.document);

    // A document opened mid-attempt must draw the attempt, not an idle command: it
    // is looking at a conversation that is being reloaded right now.
    expect(statesOf(late.received)).toEqual([{ kind: "pending" }]);
  });

  it("replays null for a conversation that never reloaded", () => {
    const sync = createPanelReloadSync(vi.fn());
    const document = createDocument(SECOND);

    sync.connect(document.document);

    // Absence is a message: "no receipt" is what an idle command is drawn from, and
    // a reader must be able to tell it from "not asked yet".
    expect(statesOf(document.received)).toEqual([null]);
  });

  it("gives each attempt its own token, so a late reply cannot overwrite a newer state", () => {
    const { sync, first } = createFixture();

    const old = sync.begin(FIRST);

    if (old.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, old.token, { kind: "completed", output: "old" });

    const next = sync.begin(FIRST);

    if (next.kind !== "started") throw new Error("a settled binding may be reloaded again");

    expect(next.token).not.toBe(old.token);

    // The old attempt's reply arrives after the new one started: it names an attempt
    // that has been superseded, so its result must not land on the new state.
    sync.settle(FIRST, old.token, { kind: "refused", reason: "late" });

    expect(statesOf(first.received).at(-1)).toEqual({ kind: "pending" });
  });

  it("marks a lost link unknown, and will not fail a later attempt", () => {
    const { sync, first } = createFixture();

    const old = sync.begin(FIRST);

    if (old.kind !== "started") throw new Error("the first press must start");

    sync.fail(FIRST, old.token);

    expect(statesOf(first.received).at(-1)).toEqual({ kind: "unknown" });

    const next = sync.begin(FIRST);

    if (next.kind !== "started") throw new Error("an unknown binding may be retried");

    // The old link's token cannot fail the attempt that replaced it.
    sync.fail(FIRST, old.token);

    expect(statesOf(first.received).at(-1)).toEqual({ kind: "pending" });
  });

  it("keeps a confirmed result readable for a mirror still on that conversation", () => {
    const { sync, first } = createFixture();

    const started = sync.begin(FIRST);

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "completed", output: "done" });

    // The engine went away afterwards. A result the engine already reported is a
    // fact about its own moment, not an in-flight request, so it is not rewritten.
    sync.failAll();

    expect(statesOf(first.received).at(-1)).toEqual({ kind: "completed", output: "done" });
    expect(sync.begin(FIRST).kind).toBe("started");
  });

  it("fails every in-flight attempt when the engine goes away", () => {
    const { sync, first } = createFixture();

    first.show(SECOND);
    sync.begin(FIRST);
    sync.begin(SECOND);

    sync.failAll();

    // One engine, one moment: every command waiting on it is in the same position.
    for (const received of [first.received]) {
      expect(statesOf(received).at(-1)).toEqual({ kind: "unknown" });
    }
  });

  it("leaves a running attempt alone when a mirror closes", () => {
    const { sync, first, second } = createFixture();

    const started = sync.begin(FIRST);

    // The mirror is closed, and the command it was watching is not its to cancel.
    const detach = sync.connect(second.document);

    detach();

    expect(statesOf(first.received).at(-1)).toEqual({ kind: "pending" });
    expect(sync.begin(FIRST)).toEqual({ kind: "busy" });

    if (started.kind === "started") {
      sync.settle(FIRST, started.token, { kind: "completed", output: "done" });
    }
  });

  it("keeps the attempt running when the initiating document closes", () => {
    const { sync, second } = createFixture();

    const started = sync.begin(FIRST);
    const detach = sync.connect(createDocument(FIRST).document);

    detach();

    // Closing the document that pressed the command does not settle it: the command
    // was already sent, and only its reply or its link going away may settle it.
    expect(sync.begin(FIRST)).toEqual({ kind: "busy" });

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "completed", output: "done" });

    expect(statesOf(second.received).at(-1)).toEqual({ kind: "completed", output: "done" });
  });

  it("stops updating a document that switches away, and replays on return", () => {
    const { sync, first } = createFixture();

    const started = sync.begin(FIRST);

    first.show(SECOND);
    first.received.length = 0;

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "completed", output: "done" });

    // The document shows another conversation now, so the result is not its state.
    expect(first.received).toEqual([]);

    first.show(FIRST);
    sync.connect(first.document);

    // Returning to the conversation replays what it currently has.
    expect(statesOf(first.received)).toEqual([{ kind: "completed", output: "done" }]);
  });

  it("names the binding from its own record, so a state cannot land on another id", () => {
    const { sync, first } = createFixture();

    const started = sync.begin(FIRST);

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "completed", output: "done" });

    // Every message carries the ids of the key the host filed the state under, never
    // a value a caller supplied for this one publish.
    for (const message of first.received) {
      expect(message.agentId).toBe(FIRST.agentId);
      expect(message.conversationId).toBe(FIRST.conversationId);
    }
  });

  it("does not confuse two agents' conversations that share an id", () => {
    const { sync } = createFixture();
    const other = createDocument(OTHER_AGENT);

    sync.connect(other.document);
    sync.begin(FIRST);

    // Same conversation id, different agent: a different binding, and its own state.
    expect(statesOf(other.received)).toEqual([null]);
  });

  it("counts its sequence up and replays the newest number", () => {
    const sync = createPanelReloadSync(vi.fn());
    const first = createDocument(FIRST);
    const late = createDocument(FIRST);

    sync.connect(first.document);

    const started = sync.begin(FIRST);

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "completed", output: "done" });

    const sequences = first.received.map((message) => message.seq as number);

    // Strictly increasing, so a document can drop anything older than what it drew.
    for (let index = 1; index < sequences.length; index += 1) {
      expect(sequences[index]).toBeGreaterThan(sequences[index - 1] as number);
    }

    sync.connect(late.document);

    // The replay carries the newest number, so the in-flight frame it overtook is
    // recognisably older.
    expect(late.received[0]?.seq).toBe(sequences.at(-1));
  });

  it("keeps publishing when one document throws", () => {
    const log = vi.fn();
    const sync = createPanelReloadSync(log);
    const broken = createBrokenDocument(FIRST);
    const healthy = createDocument(FIRST);

    sync.connect(broken.document);
    sync.connect(healthy.document);
    healthy.received.length = 0;

    const started = sync.begin(FIRST);

    expect(broken.attempts()).toBeGreaterThan(0);
    expect(statesOf(healthy.received)).toEqual([{ kind: "pending" }]);
    // One line per failed delivery, and the delivery failure is named.
    expect(log).toHaveBeenCalledWith("PANEL_RELOAD_POST_FAILED");

    if (started.kind === "started") {
      sync.settle(FIRST, started.token, { kind: "completed", output: "done" });
    }

    expect(statesOf(healthy.received).at(-1)).toEqual({ kind: "completed", output: "done" });
  });

  it("publishes only reload state, so ordinary commands and drafts stay separate", () => {
    const { sync, first } = createFixture();

    const started = sync.begin(FIRST);

    if (started.kind !== "started") throw new Error("the first press must start");

    sync.settle(FIRST, started.token, { kind: "completed", output: "done" });

    // The receipt is its own message kind with its own fields. A draft snapshot or a
    // command reply travelling through this channel would be two answers to one
    // question, so nothing here may look like one.
    for (const message of first.received) {
      expect(message.kind).toBe("reload.state");
      expect(message).not.toHaveProperty("text");
      expect(message).not.toHaveProperty("revision");
    }
  });

  it("is final: a disposed sync starts nothing and publishes nothing", () => {
    const { sync, first } = createFixture();

    sync.dispose();
    sync.dispose();

    expect(sync.begin(FIRST)).toEqual({ kind: "busy" });

    sync.settle(FIRST, "reload-1", { kind: "completed", output: "done" });
    sync.failAll();

    expect(first.received).toEqual([]);
  });

  it("drops settled bindings nobody watches, and never an in-flight one", () => {
    const sync = createPanelReloadSync(vi.fn());
    const running = { agentId: "agent-a", conversationId: "running" };

    // One attempt is in flight while a long session settles many others.
    expect(sync.begin(running).kind).toBe("started");

    for (let index = 0; index < 70; index += 1) {
      const target = { agentId: "agent-a", conversationId: `conv-${String(index)}` };
      const started = sync.begin(target);

      if (started.kind !== "started") throw new Error("a fresh binding must start");

      sync.settle(target, started.token, { kind: "unknown" });
    }

    // The in-flight attempt is not idle, so trimming keeps it: the conversation is
    // still being reloaded and a second press must still be told so.
    expect(sync.begin(running)).toEqual({ kind: "busy" });

    // The oldest settled state was dropped, so a document arriving on it now is told
    // there is nothing rather than shown a fact nobody was watching.
    const stale = createDocument({ agentId: "agent-a", conversationId: "conv-0" });

    sync.connect(stale.document);

    expect(statesOf(stale.received)).toEqual([null]);
  });

  it("runs one attempt end to end across the host and two documents", () => {
    const log = vi.fn();
    const sync = createPanelReloadSync(log);
    const pressing = createDocument(FIRST);
    const mirror = createDocument(FIRST);

    sync.connect(pressing.document);
    sync.connect(mirror.document);
    pressing.received.length = 0;
    mirror.received.length = 0;

    // The sending side asks once, and only that side is given a token to settle.
    const started = sync.begin(FIRST);

    if (started.kind !== "started") throw new Error("the first press must start");

    const second = sync.begin(FIRST);

    expect(second).toEqual({ kind: "busy" });

    // The command's own reply settles the sender's draft outside this module; the
    // receipt is what mirrors draw, and it is the same fact for both documents.
    sync.settle(FIRST, started.token, { kind: "completed", output: "reloaded" });

    for (const seen of [pressing.received, mirror.received]) {
      expect(statesOf(seen)).toEqual([
        { kind: "pending" },
        { kind: "completed", output: "reloaded" },
      ]);
    }
  });
});
