/**
 * The command runner's activation fence: which asks a document may run, and which
 * answers it may hear.
 *
 * Three moments are pinned here. An ask is refused when the link no longer
 * belongs to the home it was opened in, or when the child is not serving. An
 * answer that outlives the activation it was admitted under is settled as "not
 * connected" instead of reported as this page's result. And a build with no
 * activation reading -- the legacy single-home shape -- keeps the behaviour every
 * panel had before the home dimension existed.
 */

import type { CommandReply, ConversationTarget } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import { createPanelCommandRunner } from "../panel-command-runner.js";
import type { DraftActivation } from "../draft-sync.js";

const PAIR: ConversationTarget = { agentId: "agent-ada", conversationId: "conv-1" };

const HOME_A: DraftActivation = { home: "C:/home-a", generation: 3 };
const HOME_B: DraftActivation = { home: "C:/home-b", generation: 4 };

const OK: CommandReply = { ok: true, completion: "answered", data: { output: "renamed" } };

/** @param overrides the fields this case changes @returns one ask, as the page posts it */
function runMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "command.run",
    nonce: "panel-command-1",
    bindingNonce: "panel-binding-1",
    agentId: PAIR.agentId,
    conversationId: PAIR.conversationId,
    path: "session rename",
    args: "a new title",
    ...overrides,
  };
}

/** Let a dispatcher's promise settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 4; round += 1) await Promise.resolve();
}

/** What one document heard and what the dispatcher was asked. */
interface Document {
  readonly runner: ReturnType<typeof createPanelCommandRunner>;
  readonly posted: Array<Record<string, unknown>>;
  readonly run: ReturnType<typeof vi.fn>;
  readonly logs: string[];
}

/**
 * Build one document over a fake dispatcher.
 *
 * @param options the activation reading, the connection reading and the answer
 * @returns the document
 */
function documentOn(
  options: {
    readonly activation?: () => DraftActivation | null;
    readonly connected?: () => boolean;
    readonly writable?: () => boolean;
    readonly target?: ConversationTarget | null;
    readonly reply?: () => Promise<CommandReply>;
  } = {},
): Document {
  const posted: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const run = vi.fn(() => (options.reply === undefined ? Promise.resolve(OK) : options.reply()));

  const runner = createPanelCommandRunner({
    dispatch: () => ({ run }),
    target: () => (options.target === undefined ? PAIR : options.target),
    ...(options.activation === undefined ? {} : { activation: options.activation }),
    ...(options.connected === undefined ? {} : { connected: options.connected }),
    ...(options.writable === undefined ? {} : { writable: options.writable }),
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    log: (code) => {
      logs.push(code);
    },
  });

  return { runner, posted, run, logs };
}

/** The replies one document heard, in order. */
function replies(document: Document): Array<Record<string, unknown>> {
  return document.posted.filter((message) => message["kind"] === "command.run.reply");
}

/** @param document one document @returns the reply detail it heard */
function refusalDetail(document: Document): unknown {
  const reply = replies(document)[0]?.["reply"] as { readonly detail?: unknown } | undefined;

  return reply?.detail;
}

describe("createPanelCommandRunner", () => {
  it("runs a declared action on the pair its feed resolved, stamped with the activation", async () => {
    const document = documentOn({ activation: () => HOME_A });

    expect(document.runner.receive(runMessage())).toBe(true);
    await flush();

    expect(document.run).toHaveBeenCalledWith(
      {
        agentId: PAIR.agentId,
        conversationId: PAIR.conversationId,
        origin: { homeId: "C:/home-a", connectionGeneration: "3" },
      },
      "session rename",
      "a new title",
    );
    expect(replies(document)).toEqual([
      {
        kind: "command.run.reply",
        nonce: "panel-command-1",
        bindingNonce: "panel-binding-1",
        reply: OK,
        origin: { homeId: "C:/home-a", connectionGeneration: "3" },
      },
    ]);
  });

  it("leaves a message of another family to the rest of the link", () => {
    const document = documentOn({ activation: () => HOME_A });

    expect(document.runner.receive({ kind: "conversation.stop" })).toBe(false);
    expect(document.run).not.toHaveBeenCalled();
  });

  it("refuses an ask from a document whose home is no longer served", async () => {
    const document = documentOn({ activation: () => null });

    document.runner.receive(runMessage());
    await flush();

    expect(document.run).not.toHaveBeenCalled();
    expect(document.logs).toContain("HOST_COMMAND_RUN_STALE_HOME");
    expect(replies(document)[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "REJECTED",
      detail: "this panel belongs to an engine home that is no longer served",
    });
  });

  it("refuses an ask while the child is not serving", async () => {
    const document = documentOn({ activation: () => HOME_A, connected: () => false });

    document.runner.receive(runMessage());
    await flush();

    expect(document.run).not.toHaveBeenCalled();
    expect(document.logs).toContain("HOST_COMMAND_RUN_DISCONNECTED");
    expect(refusalDetail(document)).toBe("the engine connection is not ready");
  });

  it("settles an answer that outlived its home as unknown instead of reporting it", async () => {
    let activation: DraftActivation | null = HOME_A;
    let finish: ((reply: CommandReply) => void) | undefined;

    const document = documentOn({
      activation: () => activation,
      reply: () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    });

    document.runner.receive(runMessage());
    expect(document.run).toHaveBeenCalledTimes(1);

    // The shell adopts another home while the old home's answer is in flight.
    activation = HOME_B;
    finish?.(OK);
    await flush();

    expect(document.logs).toContain("HOST_COMMAND_ANSWER_STALE");
    expect(replies(document)).toHaveLength(1);
    expect(replies(document)[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the engine home or connection changed before this command answered",
    });
    expect(replies(document)[0]?.["origin"]).toEqual({
      homeId: "C:/home-b",
      connectionGeneration: "4",
    });
  });

  it("settles an answer that outlived its child start as unknown", async () => {
    let activation: DraftActivation | null = HOME_A;
    let finish: ((reply: CommandReply) => void) | undefined;

    const document = documentOn({
      activation: () => activation,
      reply: () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    });

    document.runner.receive(runMessage());

    // A reconnect is a new generation of the same home.
    activation = { home: HOME_A.home, generation: HOME_A.generation + 1 };
    finish?.(OK);
    await flush();

    expect(replies(document)[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "NOT_CONNECTED",
    });
  });

  it("settles an answer from a document that left its home entirely", async () => {
    let activation: DraftActivation | null = HOME_A;
    let finish: ((reply: CommandReply) => void) | undefined;

    const document = documentOn({
      activation: () => activation,
      reply: () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    });

    document.runner.receive(runMessage());
    activation = null;
    finish?.(OK);
    await flush();

    expect(replies(document)[0]?.["reply"]).toMatchObject({ ok: false, code: "NOT_CONNECTED" });
    expect(replies(document)[0]?.["origin"]).toBeUndefined();
  });

  it("keeps the legacy shape when the link cannot name an activation", async () => {
    const document = documentOn();

    document.runner.receive(runMessage());
    await flush();

    expect(document.run).toHaveBeenCalledWith(
      { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
      "session rename",
      "a new title",
    );
    expect(replies(document)).toEqual([
      {
        kind: "command.run.reply",
        nonce: "panel-command-1",
        bindingNonce: "panel-binding-1",
        reply: OK,
      },
    ]);
  });

  it("refuses an action outside the table without reaching the dispatcher", () => {
    const document = documentOn({ activation: () => HOME_A });

    document.runner.receive(runMessage({ path: "reload" }));

    expect(document.run).not.toHaveBeenCalled();
    expect(replies(document)[0]?.["reply"]).toMatchObject({ ok: false, code: "REJECTED" });
  });

  it("refuses a run that names a conversation this document is not showing", () => {
    const document = documentOn({ activation: () => HOME_A });

    document.runner.receive(runMessage({ conversationId: "conv-2" }));

    expect(document.run).not.toHaveBeenCalled();
    expect(refusalDetail(document)).toBe(
      "the command named a conversation this panel is not showing",
    );
  });

  it("answers one refusal per nonce, so a repeated id cannot run the action twice", async () => {
    let finish: ((reply: CommandReply) => void) | undefined;
    const document = documentOn({
      activation: () => HOME_A,
      reply: () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    });

    document.runner.receive(runMessage());
    document.runner.receive(runMessage());

    expect(document.run).toHaveBeenCalledTimes(1);
    expect(refusalDetail(document)).toBe("this command run is already in flight");

    finish?.(OK);
    await flush();

    expect(replies(document)).toHaveLength(2);
  });

  it("turns a dispatcher that throws into a failure arm rather than a wait", async () => {
    const document = documentOn({
      activation: () => HOME_A,
      reply: () => {
        throw new Error("the session store is gone");
      },
    });

    document.runner.receive(runMessage());
    await flush();

    expect(replies(document)[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the session store is gone",
    });
  });

  it("drops the answer of a run whose document was closed while it ran", async () => {
    let finish: ((reply: CommandReply) => void) | undefined;
    const document = documentOn({
      activation: () => HOME_A,
      reply: () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    });

    document.runner.receive(runMessage());
    document.runner.dispose();

    finish?.(OK);
    await flush();

    expect(replies(document)).toHaveLength(0);
  });

  it("captures the draft before the run and settles it with the answer", async () => {
    const started: string[] = [];
    const settled: Array<CommandReply | null> = [];
    const posted: Array<Record<string, unknown>> = [];

    const runner = createPanelCommandRunner({
      dispatch: () => ({ run: () => Promise.resolve(OK) }),
      target: () => PAIR,
      activation: () => HOME_A,
      post: (message) => {
        posted.push(message as Record<string, unknown>);
      },
      log: () => undefined,
      draft: {
        begin: (nonce) => {
          started.push(nonce);
        },
        settle: (nonce, reply) => {
          expect(nonce).toBe("panel-command-1");
          settled.push(reply);
        },
      },
    });

    runner.receive(runMessage());
    await flush();

    expect(started).toEqual(["panel-command-1"]);
    expect(settled).toEqual([OK]);
    expect(posted).toHaveLength(1);
  });
});
