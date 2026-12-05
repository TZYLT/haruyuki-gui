/**
 * The command message family: what a run and a reply may carry.
 *
 * The cases pin the reading a page's message gets before any host state is
 * consulted, and the trusted origin a reply may carry. The origin half is the
 * only new field: a reply without one is still a reply this page can settle, and
 * a reply whose origin cannot be read is dropped rather than filed under an
 * activation nobody compared.
 */

import { describe, expect, it } from "vitest";

import {
  PANEL_COMMAND_ARGS_LIMIT,
  panelCommandReplyMessage,
  panelCommandRunMessage,
  readPanelCommandReply,
  readPanelCommandRun,
} from "../panel-command-messages.js";

/** One well-formed run, in the shape the page posts it. */
function runMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "command.run",
    nonce: "panel-command-1",
    bindingNonce: "panel-binding-1",
    agentId: "agent-ada",
    conversationId: "conv-1",
    path: "session rename",
    args: "a new title",
    ...overrides,
  };
}

describe("readPanelCommandRun", () => {
  it("reads a whitelisted run on the names the page gave", () => {
    const reading = readPanelCommandRun(runMessage());

    expect(reading?.ok).toBe(true);
    expect(reading?.ok === true && reading.run).toMatchObject({
      nonce: "panel-command-1",
      bindingNonce: "panel-binding-1",
      agentId: "agent-ada",
      conversationId: "conv-1",
      path: "session rename",
      args: "a new title",
    });
  });

  it("leaves a message of another family alone", () => {
    expect(readPanelCommandRun({ kind: "conversation.stop" })).toBeNull();
    expect(readPanelCommandRun(null)).toBeNull();
  });

  it("refuses a path the table does not declare, keeping the names it can answer", () => {
    const reading = readPanelCommandRun(runMessage({ path: "reload" }));

    expect(reading).toMatchObject({
      ok: false,
      nonce: "panel-command-1",
      bindingNonce: "panel-binding-1",
      reason: "the command run named an action this panel may not carry",
    });
  });

  it("still carries a runtime-declared mod command", () => {
    const reading = readPanelCommandRun(runMessage({ path: "mod.my-command" }));

    expect(reading?.ok).toBe(true);
  });

  it("refuses arguments past the family's window", () => {
    const reading = readPanelCommandRun(
      runMessage({ args: "x".repeat(PANEL_COMMAND_ARGS_LIMIT + 1) }),
    );

    expect(reading).toMatchObject({
      ok: false,
      reason: "the command run carried unreadable arguments",
    });
  });

  it("refuses a run that named no binding", () => {
    expect(readPanelCommandRun(runMessage({ bindingNonce: undefined }))).toMatchObject({
      ok: false,
      reason: "the command run named no binding",
    });
  });
});

describe("readPanelCommandReply", () => {
  const reply = { ok: true as const, completion: "answered" as const, data: { output: "ok" } };

  it("reads a reply with no origin, which is the legacy build's answer", () => {
    const message = panelCommandReplyMessage("panel-command-1", "panel-binding-1", reply);

    expect(message.origin).toBeUndefined();
    expect(readPanelCommandReply(message)).toEqual(message);
  });

  it("carries the activation the host trusted when it can name one", () => {
    const message = panelCommandReplyMessage("panel-command-1", "panel-binding-1", reply, {
      homeId: "C:/home-a",
      connectionGeneration: "4",
    });

    expect(readPanelCommandReply(message)?.origin).toEqual({
      homeId: "C:/home-a",
      connectionGeneration: "4",
    });
  });

  it("drops a reply whose origin this build cannot read", () => {
    expect(
      readPanelCommandReply({
        kind: "command.run.reply",
        nonce: "panel-command-1",
        bindingNonce: "panel-binding-1",
        reply,
        origin: { homeId: "", connectionGeneration: "4" },
      }),
    ).toBeNull();

    expect(
      readPanelCommandReply({
        kind: "command.run.reply",
        nonce: "panel-command-1",
        bindingNonce: "panel-binding-1",
        reply,
        origin: "the last home",
      }),
    ).toBeNull();
  });

  it("still reads the engine's failure arm", () => {
    const message = panelCommandReplyMessage("panel-command-1", "panel-binding-1", {
      ok: false,
      code: "REJECTED",
      detail: "a reason",
    });

    expect(readPanelCommandReply(message)?.reply).toMatchObject({ ok: false, code: "REJECTED" });
  });
});

describe("panelCommandRunMessage", () => {
  it("posts the page's claim and never a host origin", () => {
    const message = panelCommandRunMessage(
      { agentId: "agent-ada", conversationId: "conv-1" },
      "panel-binding-1",
      "panel-command-1",
      "session rename",
      "a new title",
    );

    expect(message).toEqual({
      kind: "command.run",
      nonce: "panel-command-1",
      bindingNonce: "panel-binding-1",
      agentId: "agent-ada",
      conversationId: "conv-1",
      path: "session rename",
      args: "a new title",
    });
  });
});
