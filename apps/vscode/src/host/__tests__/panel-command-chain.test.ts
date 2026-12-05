/**
 * The panel command channel: the owner the action table names, and nothing else.
 *
 * The path owners are fakes here; what this file asserts is that a run reaches
 * exactly the owner its row declares, that the later owners are read at run time
 * rather than when the chain was assembled, that a declared path whose owner was
 * not built is refused with the shared composer's own unknown sentence, and that
 * a domain can register an owner under its row's id. The wiring each owner runs
 * is tested beside its own module; this is only about the chain.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import { createPanelCommandChain, type PanelCommandChainDispatch } from "../panel-command-chain.js";

const SCOPE: PanelCommandScope = { agentId: "agent-ada", conversationId: "conv-1" };

/** A fake owner that records every ask it answered. */
function ownerOf(
  label: string,
  paths: readonly string[],
  calls: string[],
): PanelCommandChainDispatch {
  return {
    handles(path: string): boolean {
      return paths.includes(path);
    },
    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      calls.push(`${label}:${path}:${scope.agentId}:${scope.conversationId}:${args}`);

      return { ok: true, completion: "answered", data: { owner: label } };
    },
  };
}

describe("createPanelCommandChain", () => {
  it("asks the agent owner first, and only it, when it carries the path", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["agent describe"], calls),
      maintenance: () => ownerOf("maintenance", ["agent describe"], calls),
    });

    const reply = await chain.run(SCOPE, "agent describe", "");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { owner: "agent" } });
    expect(calls).toEqual(["agent:agent describe:agent-ada:conv-1:"]);
  });

  it("asks the session owner after the agent declined", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["session rename"], calls),
      maintenance: () => ownerOf("maintenance", ["doctor"], calls),
    });

    const reply = await chain.run(SCOPE, "session rename", "title");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { owner: "session" } });
    expect(calls).toEqual(["session:session rename:agent-ada:conv-1:title"]);
  });

  it("asks the maintenance owner after both earlier owners declined", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["session rename"], calls),
      maintenance: () => ownerOf("maintenance", ["doctor", "reflect", "recompile"], calls),
    });

    const reply = await chain.run(SCOPE, "reflect", "the last turn");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { owner: "maintenance" } });
    expect(calls).toEqual(["maintenance:reflect:agent-ada:conv-1:the last turn"]);
  });

  it("refuses a path no owner carries, without running any of them", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["session rename"], calls),
      maintenance: () => ownerOf("maintenance", ["doctor"], calls),
    });

    const reply = await chain.run(SCOPE, "not a command", "");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" });
    expect(reply.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("reads the later owners at run time, not when the chain was assembled", async () => {
    const calls: string[] = [];
    let session: PanelCommandChainDispatch | undefined;
    let maintenance: PanelCommandChainDispatch | undefined;

    const chain = createPanelCommandChain({
      agent: undefined,
      session: () => session,
      maintenance: () => maintenance,
    });

    // Both owners are built after the channel was handed to the controller.
    session = ownerOf("session", ["session rename"], calls);
    maintenance = ownerOf("maintenance", ["doctor"], calls);

    expect(chain.handles("doctor")).toBe(true);
    expect(await chain.run(SCOPE, "session rename", "")).toEqual({
      ok: true,
      completion: "answered",
      data: { owner: "session" },
    });
    expect(await chain.run(SCOPE, "doctor", "")).toEqual({
      ok: true,
      completion: "answered",
      data: { owner: "maintenance" },
    });
    expect(calls).toEqual([
      "session:session rename:agent-ada:conv-1:",
      "maintenance:doctor:agent-ada:conv-1:",
    ]);
  });

  it("does not consult the later readers for a path an earlier owner carries", async () => {
    const calls: string[] = [];
    let sessionReads = 0;
    let maintenanceReads = 0;
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => {
        sessionReads += 1;

        return ownerOf("session", ["session rename"], calls);
      },
      maintenance: () => {
        maintenanceReads += 1;

        return ownerOf("maintenance", ["doctor"], calls);
      },
    });

    expect(chain.handles("agent describe")).toBe(true);
    await chain.run(SCOPE, "agent describe", "");

    expect(sessionReads).toBe(0);
    expect(maintenanceReads).toBe(0);
  });

  it("keeps refusing a maintenance path when no maintenance owner was built", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["session rename"], calls),
    });

    expect(chain.handles("doctor")).toBe(false);
    expect(await chain.run(SCOPE, "doctor", "")).toMatchObject({
      ok: false,
      code: "COMMAND_UNKNOWN_CAPABILITY",
    });
    expect(calls).toEqual([]);
  });

  it("asks only the owner the action table names, not the first one that claims the path", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      // A drifted owner that claims a path the table assigns elsewhere.
      agent: ownerOf("agent", ["doctor"], calls),
      session: () => ownerOf("session", ["doctor"], calls),
      maintenance: () => ownerOf("maintenance", ["doctor"], calls),
    });

    const reply = await chain.run(SCOPE, "doctor", "");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { owner: "maintenance" } });
    expect(calls).toEqual(["maintenance:doctor:agent-ada:conv-1:"]);
  });

  it("refuses a declared path whose owner this build did not build", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["session rename"], calls),
      maintenance: () => ownerOf("maintenance", ["doctor"], calls),
    });

    // `session id` belongs to the controller, which answers it beside this chain.
    expect(chain.handles("session id")).toBe(false);
    expect(await chain.run(SCOPE, "session id", "")).toMatchObject({
      ok: false,
      code: "COMMAND_UNKNOWN_CAPABILITY",
    });
    expect(calls).toEqual([]);
  });

  it("reaches an owner a domain registered under the id its rows declare", async () => {
    const calls: string[] = [];
    const chain = createPanelCommandChain({
      agent: ownerOf("agent", ["agent describe"], calls),
      session: () => ownerOf("session", ["session rename"], calls),
      owners: [
        {
          owner: "controller",
          current: () => ownerOf("controller", ["session id"], calls),
        },
      ],
    });

    expect(chain.handles("session id")).toBe(true);
    expect(await chain.run(SCOPE, "session id", "")).toEqual({
      ok: true,
      completion: "answered",
      data: { owner: "controller" },
    });
    expect(calls).toEqual(["controller:session id:agent-ada:conv-1:"]);
  });
});
