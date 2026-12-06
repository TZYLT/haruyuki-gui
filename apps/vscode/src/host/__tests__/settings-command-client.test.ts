/**
 * The extension host's settings action client.
 *
 * The cases pin the wire behaviour a command word depends on:
 *
 * - a request is the page's own `settings.action` envelope, correlated by the
 *   request id the client mints;
 * - only a `session.result` frame carrying that id settles the call;
 * - the child's failure sentence passes through, and an unreadable shape does not
 *   become an empty value;
 * - a connection change, a timeout and a child that is not there each settle as
 *   unconfirmed rather than as a successful read.
 */

import { describe, expect, it, vi } from "vitest";

import type { AgentCommandFrame } from "../agent-command-wire.js";
import {
  createSettingsCommandClient,
  type SettingsCommandClientDeps,
} from "../settings-command-client.js";

const HOME = "home-a";
const GENERATION = 3;

/** One request the fake wire carried. */
interface SentRequest {
  readonly home: string;
  readonly action: string;
  readonly requestId: string;
  readonly params: unknown;
}

/**
 * Build a client over a fake wire, with the request it carried.
 *
 * @param options the connection, whether the send succeeds, and the budget
 * @returns the client, the sent requests and the connection getter
 */
function clientOf(options: {
  readonly home?: string;
  readonly generation?: number;
  readonly phase?: string;
  readonly sent?: boolean;
  readonly timeoutMs?: number;
}) {
  const sent: SentRequest[] = [];
  let connection = {
    home: options.home ?? HOME,
    generation: options.generation ?? GENERATION,
    ...(options.phase === undefined ? {} : { phase: options.phase }),
  };

  const deps: SettingsCommandClientDeps = {
    source: { connection: () => connection },
    sessionRequest: (home, payload) => {
      const envelope = JSON.parse(payload) as {
        readonly kind: string;
        readonly requestId: string;
        readonly action: string;
        readonly params: unknown;
      };

      sent.push({
        home,
        action: envelope.action,
        requestId: envelope.requestId,
        params: envelope.params,
      });

      return options.sent !== false;
    },
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };

  return {
    client: createSettingsCommandClient(deps),
    sent,
    /** Replace the live connection a later check reads. */
    connect: (home: string, generation: number): void => {
      connection = { home, generation, phase: "connected" };
    },
  };
}

/**
 * One `session.result` answer frame.
 *
 * @param body the settings body the child posted
 * @returns the frame the host observes
 */
function answerFrame(body: unknown): AgentCommandFrame {
  return {
    channel: "control",
    payload: JSON.stringify({ t: "session.result", body }),
  };
}

describe("the settings action client", () => {
  it("sends the page's own envelope and settles the answer with its id", async () => {
    const { client, sent } = clientOf({});
    const pending = client.call("readMcpServers", { agentId: "a", generation: GENERATION }, "read");

    expect(sent).toHaveLength(1);
    expect(sent[0]?.home).toBe(HOME);
    expect(sent[0]?.action).toBe("readMcpServers");
    expect(sent[0]?.params).toEqual({ agentId: "a", generation: GENERATION });
    expect(sent[0]?.requestId).toMatch(/^settings-command-/u);

    const value = { ok: true, value: [{ name: "notion", transport: "http", url: "u" }] };

    client.ingest(
      answerFrame({
        kind: "settings.action.result",
        requestId: sent[0]?.requestId,
        value,
      }),
    );

    await expect(pending).resolves.toEqual(value);
  });

  it("keeps the engine's failure sentence and the caller's phase", async () => {
    const { client, sent } = clientOf({});
    const pending = client.call("saveHooksConfig", { layer: "user" }, "save");

    client.ingest(
      answerFrame({
        kind: "settings.action.result",
        requestId: sent[0]?.requestId,
        value: { ok: false, failure: { phase: "save", detail: "the engine refused the layer" } },
      }),
    );

    await expect(pending).resolves.toEqual({
      ok: false,
      failure: { phase: "save", detail: "the engine refused the layer" },
    });
  });

  it("reads the child's failed-action sentence", async () => {
    const { client, sent } = clientOf({});
    const pending = client.call("readHooksConfig", { layer: "user" }, "read");

    client.ingest(
      answerFrame({
        kind: "settings.action.failed",
        requestId: sent[0]?.requestId,
        message: "the child could not answer",
      }),
    );

    await expect(pending).resolves.toEqual({
      ok: false,
      failure: { phase: "read", detail: "the child could not answer" },
    });
  });

  it("does not read an unreadable answer as a value", async () => {
    const { client, sent } = clientOf({});
    const pending = client.call("readMcpServers", { agentId: "a", generation: GENERATION }, "read");

    client.ingest(
      answerFrame({
        kind: "settings.action.result",
        requestId: sent[0]?.requestId,
        value: 5,
      }),
    );

    const settled = await pending;

    expect(settled.ok).toBe(false);
    expect(settled.ok ? null : settled.failure.phase).toBe("effect");
  });

  it("ignores an answer addressed to another request", async () => {
    const { client, sent } = clientOf({});
    const pending = client.call("readMcpServers", { agentId: "a", generation: GENERATION }, "read");

    client.ingest(
      answerFrame({
        kind: "settings.action.result",
        requestId: "settings-command-other",
        value: { ok: true, value: [] },
      }),
    );

    expect(sent[0]?.requestId).not.toBe("settings-command-other");

    client.ingest(
      answerFrame({
        kind: "settings.action.result",
        requestId: sent[0]?.requestId,
        value: { ok: true, value: [] },
      }),
    );

    await expect(pending).resolves.toEqual({ ok: true, value: [] });
  });

  it("reports an answer that arrived after the connection moved", async () => {
    const { client, sent, connect } = clientOf({});
    const pending = client.call("readMcpServers", { agentId: "a", generation: GENERATION }, "read");

    connect("home-b", 4);

    client.ingest(
      answerFrame({
        kind: "settings.action.result",
        requestId: sent[0]?.requestId,
        value: { ok: true, value: [] },
      }),
    );

    const settled = await pending;

    expect(settled.ok).toBe(false);
    expect(settled.ok ? null : settled.failure.detail).toContain("connection changed");
  });

  it("reports an unanswered request as unconfirmed", async () => {
    vi.useFakeTimers();

    try {
      const { client } = clientOf({ timeoutMs: 100 });
      const pending = client.call(
        "readMcpServers",
        { agentId: "a", generation: GENERATION },
        "read",
      );

      await vi.advanceTimersByTimeAsync(101);

      const settled = await pending;

      expect(settled.ok).toBe(false);
      expect(settled.ok ? null : settled.failure.detail).toContain("not answered in time");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a child that did not take the request", async () => {
    const { client } = clientOf({ sent: false });
    const settled = await client.call(
      "readMcpServers",
      { agentId: "a", generation: GENERATION },
      "read",
    );

    expect(settled).toEqual({
      ok: false,
      failure: {
        phase: "read",
        detail: "the child was not there to receive the settings request.",
      },
    });
  });

  it("refuses without a live connection", async () => {
    const { client, sent } = clientOf({ home: "", generation: 0 });
    const settled = await client.call("readMcpServers", { agentId: "a", generation: 0 }, "read");

    expect(sent).toHaveLength(0);
    expect(settled.ok ? null : settled.failure.detail).toContain("engine is not connected");
  });

  it("fails pending calls when the client is disposed", async () => {
    const { client } = clientOf({});
    const pending = client.call("readMcpServers", { agentId: "a", generation: GENERATION }, "read");

    client.dispose();

    const settled = await pending;

    expect(settled.ok).toBe(false);
    expect(settled.ok ? null : settled.failure.detail).toContain("closed before an answer");
  });
});
