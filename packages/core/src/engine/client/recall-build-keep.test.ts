/**
 * The build's detach opt-in, over the wire that already declares it.
 *
 * The signed capability input names `mode` alone, while the engine command
 * behind the capability has always carried an optional `keep_after_exit`.
 * These cases pin the one mapping that reconciles the two:
 *
 * - **Absent stays absent.** A default build writes `mode` and nothing else, so a
 *   reader cannot mistake this client's default for the engine's.
 * - **An explicit request travels.** `--full --keep-after-exit` writes both
 *   fields in one body, never one without the other.
 * - **The boundary judges the value.** A non-boolean option is refused before the
 *   send, and the refusal never echoes the value it refused.
 * - **A declined reply is not an applied one.** The engine's `started: false` and
 *   `success: false` arms stay refusals, so no shell can paint the flag as
 *   honoured from them.
 */

import { describe, expect, it } from "vitest";

import { decodeRecallStatus } from "./recall.js";
import type { RecallCommand, RecallStatus, RecallTransportReply } from "./recall.js";
import { createRecall } from "./recall-actions.js";
import type { RecallBuildRequest } from "./recall-actions.js";
import type { CommandRequest, CommandResult } from "./types.js";
import { createRecallSettingsActions } from "./recall-settings.js";
import type { RecallCommandPort, RecallScope } from "./recall-settings.js";

/* ------------------------------------------------------------------------- */
/* Harness                                                                   */
/* ------------------------------------------------------------------------- */

const SCOPE: RecallScope = { agentId: "agent-a", conversationId: "conversation-1" };

/** A lifecycle port that records every request and answers with one reply. */
function createPort(reply: CommandResult = { ok: true, data: {}, raw: {} }): {
  readonly port: RecallCommandPort;
  readonly sent: CommandRequest[];
} {
  const sent: CommandRequest[] = [];
  const port: RecallCommandPort = {
    agentId: SCOPE.agentId,
    send(request) {
      sent.push(request);
      return Promise.resolve(reply);
    },
  };

  return { port, sent };
}

/** A successful build answer. */
function startedReply(overrides: Record<string, unknown> = {}): CommandResult {
  return {
    ok: true,
    data: { success: true, started: true, build_id: "build-1", ...overrides },
    raw: {},
  };
}

/** One wire body, as the recorded request holds it. */
function bodyOf(request: CommandRequest | undefined): Record<string, unknown> {
  if (request === undefined) throw new Error("expected the action to have sent one request");

  const body = request.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("expected the request body to be a plain object");
  }

  return body as Record<string, unknown>;
}

/** A buildable status: enabled, with no live build. */
const IDLE: RecallStatus = (() => {
  const decoded = decodeRecallStatus({
    success: true,
    status: {
      enabled: true,
      ready: true,
      settings: {},
      space: null,
      calibration: null,
      build: null,
      egress: false,
      failure: null,
    },
  });

  if (!decoded.ok) throw new Error("the fixture status did not decode");

  return decoded.value;
})();

/** One data-plane action whose transport answers with one reply. */
function dataPlane(reply: RecallTransportReply = { ok: true, response: startedReply() }): {
  readonly action: ReturnType<typeof createRecall>;
  readonly sent: RecallCommand[];
} {
  const sent: RecallCommand[] = [];
  const action = createRecall({
    send(command) {
      sent.push(command);
      return Promise.resolve(reply);
    },
  });

  return { action, sent };
}

/* ------------------------------------------------------------------------- */
/* The lifecycle action                                                      */
/* ------------------------------------------------------------------------- */

describe("the lifecycle build action", () => {
  it("writes no detach field for a default build", async () => {
    const { port, sent } = createPort(startedReply());
    const actions = createRecallSettingsActions(port);

    const answer = await actions.build(SCOPE);

    expect(answer.ok).toBe(true);
    const body = bodyOf(sent[0]);
    expect(body).toEqual({ mode: "incremental" });
    expect(Object.hasOwn(body, "keep_after_exit")).toBe(false);
  });

  it("writes mode and the opt-in together for a full detached build", async () => {
    const { port, sent } = createPort(startedReply());
    const actions = createRecallSettingsActions(port);

    const answer = await actions.build(SCOPE, { full: true, keepAfterExit: true });

    expect(answer.ok).toBe(true);
    expect(bodyOf(sent[0])).toEqual({ mode: "full", keep_after_exit: true });
  });

  it("writes nothing for an explicit false, because the default is the engine's", async () => {
    const { port, sent } = createPort(startedReply());
    const actions = createRecallSettingsActions(port);

    await actions.build(SCOPE, { full: false, keepAfterExit: false });

    const body = bodyOf(sent[0]);
    expect(body).toEqual({ mode: "incremental" });
    expect(Object.hasOwn(body, "keep_after_exit")).toBe(false);
  });

  it("refuses a non-boolean option before the send", async () => {
    const { port, sent } = createPort(startedReply());
    const actions = createRecallSettingsActions(port);
    const malformed = { keepAfterExit: "yes" } as unknown as RecallBuildRequest;

    const answer = await actions.build(SCOPE, malformed);

    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error("expected a refusal");
    expect(answer.error.reason).toBe("invalid-input");
    expect(sent).toHaveLength(0);
  });

  it("keeps a declined build declined even when the flag was requested", async () => {
    const declined = startedReply({ started: false, reason: "another build is running" });
    const { port } = createPort(declined);
    const actions = createRecallSettingsActions(port);

    const answer = await actions.build(SCOPE, { full: true, keepAfterExit: true });

    if (!answer.ok) throw new Error("expected the declined receipt to decode");
    expect(answer.value.started).toBe(false);
    expect(answer.value.reason).toBe("another build is running");
  });

  it("keeps a failed build a refusal even when the flag was requested", async () => {
    const { port } = createPort({ ok: true, data: { success: false, error: "no" }, raw: {} });
    const actions = createRecallSettingsActions(port);

    const answer = await actions.build(SCOPE, { keepAfterExit: true });

    expect(answer.ok).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* The data-plane action                                                     */
/* ------------------------------------------------------------------------- */

describe("the data-plane build action", () => {
  it("writes no detach field for a default build", async () => {
    const { action, sent } = dataPlane();

    await action.build(IDLE);

    expect(sent[0]?.body).toEqual({ mode: "incremental" });
    expect(Object.hasOwn(sent[0]?.body ?? {}, "keep_after_exit")).toBe(false);
  });

  it("writes the mode and the opt-in together", async () => {
    const { action, sent } = dataPlane();

    await action.build(IDLE, { mode: "full", keepAfterExit: true });

    expect(sent[0]?.body).toEqual({ mode: "full", keep_after_exit: true });
  });

  it("refuses a non-boolean option before the send", async () => {
    const { action, sent } = dataPlane();
    const malformed = { keepAfterExit: 1 } as unknown as RecallBuildRequest;

    const answer = await action.build(IDLE, malformed);

    expect(answer.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });
});
