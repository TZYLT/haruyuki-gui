/**
 * The one call that changes an agent's model.
 *
 * This is the command layer's own copy of the wire fact: the capability name and
 * the body shape both shells send. The behaviour suites in the two shells prove
 * they use it; these cases prove the call it builds is the one the engine reads,
 * including the nesting that a hand-written call gets wrong.
 */

import { describe, expect, it } from "vitest";

import { AGENT_MODEL_WRITE_CAPABILITY, agentModelWriteRequest } from "./agent-model-write.js";

describe("the agent model write call", () => {
  it("names the capability that patches one agent", () => {
    expect(AGENT_MODEL_WRITE_CAPABILITY).toBe("agent.update");
  });

  it("forwards the handle as the patch, beside the agent id and not inside it", () => {
    // `agent.update` takes `agent_id` plus a forwarded update body. A call that
    // put `model` next to `agent_id` would send a field the engine never reads,
    // and the patch would silently change nothing.
    expect(agentModelWriteRequest({ agentId: "agent-1", modelHandle: "deepseek/flash" })).toEqual({
      capability: "agent.update",
      body: { agent_id: "agent-1", body: { model: "deepseek/flash" } },
    });
  });

  it("carries the id and the handle untrimmed, because trimming is the caller's rule", () => {
    // The shells trim and refuse an empty handle before they build a call; this
    // module must not trim a second time and quietly disagree with what the
    // caller already validated.
    const call = agentModelWriteRequest({ agentId: " agent-1 ", modelHandle: " a/b " });

    expect(call.body).toEqual({ agent_id: " agent-1 ", body: { model: " a/b " } });
  });
});
