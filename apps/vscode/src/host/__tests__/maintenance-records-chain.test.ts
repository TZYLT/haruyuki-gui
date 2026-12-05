/**
 * The two maintenance record paths through the chain a panel actually reaches.
 *
 * A unit test of the records route proves the route; these cases prove the path
 * from the panel's action table through the chain, the maintenance dispatcher
 * and the record route to a receipt -- the same composition the extension
 * assembles at activation, with the real action table, the real chain factory
 * and the real wiring over a child whose frames this test drives.
 *
 * Both surfaces are covered: `maintenance bg` ends in rows projected from a
 * device-process frame, and `maintenance sessions` ends in the settings page's
 * record route (or in the refusal when the page follows another conversation).
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createPanelCommandChain, type PanelCommandChainDispatch } from "../panel-command-chain.js";
import {
  createMaintenanceCommandWiring,
  type MaintenanceCommandWiring,
} from "../maintenance-command-wiring.js";
import { createRecordsEntry } from "../maintenance-records-entry.js";
import type { AgentCommandConnection, AgentCommandFrame } from "../agent-command-wire.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE = { agentId: AGENT, conversationId: CONVERSATION } as const;

/** One monitor row the engine reports. */
const MONITOR_ROW = {
  process_id: "monitor-1",
  kind: "monitor",
  description: "watch the build",
  source: "command",
  started_at_ms: 1_700_000_000_000,
  status: "running",
  persistent: true,
};

/** The child: one frame pipe and one command port a case drives. */
function childOf() {
  const listeners = new Set<
    (frame: AgentCommandFrame, connection: AgentCommandConnection) => void
  >();
  const invocations: CommandCall[] = [];
  const connection = { home: HOME, generation: GENERATION, phase: "ready" };

  return {
    connection,
    invocations,
    /** Emit the process-view frame the child sends for one device update. */
    emit(rows: readonly unknown[]): void {
      const payload = JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "device.processes",
        body: {
          runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
          event_seq: 2,
          device_status: { background_processes: rows },
        },
      });

      for (const listener of [...listeners]) {
        listener({ channel: "control", payload }, { ...connection } as AgentCommandConnection);
      }
    },
    onFrame(listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    /** Answer one command; a forced replay emits its frame ahead of the reply. */
    async invoke(_home: string, call: CommandCall): Promise<CommandReply> {
      invocations.push(call);

      if (call.capability === "conversation.sync") this.emit([MONITOR_ROW]);

      return { ok: true, completion: "accepted" };
    },
  };
}

/** The wiring plus the chain the panel talks to, over one fake child. */
function chainOf(options: {
  readonly openRecords?: (agentId: string, conversationId: string) => boolean;
}): {
  chain: PanelCommandChainDispatch;
  wiring: MaintenanceCommandWiring;
  child: ReturnType<typeof childOf>;
} {
  const child = childOf();
  const wiring = createMaintenanceCommandWiring({
    source: { connection: () => ({ ...child.connection }), invoke: child.invoke.bind(child) },
    sessionRequest: () => true,
    onFrame: child.onFrame,
    ...(options.openRecords === undefined ? {} : { openRecords: options.openRecords }),
  });

  return {
    chain: createPanelCommandChain({ maintenance: () => wiring }),
    wiring,
    child,
  };
}

/** @param reply an answered reply @returns its receipt text */
function textOf(reply: CommandReply): string {
  if (!reply.ok) return "";

  const data = (reply as { readonly data?: { readonly output?: unknown } }).data;

  return typeof data?.output === "string" ? data.output : "";
}

describe("the panel chain: maintenance bg end to end", () => {
  it("answers rows projected from the child's device frame", async () => {
    const { chain, wiring, child } = chainOf({});

    expect(chain.handles("maintenance bg")).toBe(true);

    const reply = await chain.run(SCOPE, "maintenance bg", "");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    expect(textOf(reply)).toContain(`1 background process for ${AGENT}/${CONVERSATION}`);
    expect(textOf(reply)).toContain("- monitor-1 [monitor] running");
    expect(child.invocations.map((call) => call.capability)).toEqual(["conversation.sync"]);

    wiring.dispose();
  });

  it("keeps a path the table routes elsewhere out of this channel's answer", async () => {
    const { chain, wiring } = chainOf({});

    // `doctor` is the maintenance dispatcher's own verb but it needs the child's
    // advertisement; the chain still routes it to the maintenance owner.
    expect(chain.handles("doctor")).toBe(true);
    expect(chain.handles("agent describe")).toBe(false);

    wiring.dispose();
  });
});

describe("the panel chain: maintenance sessions end to end", () => {
  /** A page host that records the locations it was asked to open. */
  function pageOf(active: { readonly agentId: string; readonly conversationId: string } | null) {
    const opened: { readonly section: string; readonly request: string }[] = [];

    return {
      opened,
      entry: createRecordsEntry({
        activeScope: () => active,
        openSettings: (params) => {
          opened.push(params);
        },
      }),
    };
  }

  it("opens the settings page's record route for the bound conversation", async () => {
    const page = pageOf({ agentId: AGENT, conversationId: CONVERSATION });
    const { chain, wiring, child } = chainOf({ openRecords: page.entry.open });

    expect(chain.handles("maintenance sessions")).toBe(true);

    const first = await chain.run(SCOPE, "maintenance sessions", "");

    expect(first).toMatchObject({ ok: true, completion: "answered" });
    expect(textOf(first)).toContain(`opened the read-only hidden records for ${AGENT}`);
    expect(page.opened).toHaveLength(1);
    expect(page.opened[0]?.section).toBe("records");

    // No engine work: the page entry is the host's own.
    expect(child.invocations).toHaveLength(0);

    // A second entry is a second landing, so it carries a token of its own.
    await chain.run(SCOPE, "maintenance sessions", "");

    expect(page.opened).toHaveLength(2);
    expect(page.opened[1]?.request).not.toBe(page.opened[0]?.request);

    wiring.dispose();
  });

  it("refuses when the settings page follows another conversation", async () => {
    const page = pageOf({ agentId: AGENT, conversationId: "conv-2" });
    const { chain, wiring } = chainOf({ openRecords: page.entry.open });

    const reply = await chain.run(SCOPE, "maintenance sessions", "");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("did not open at its hidden records");
    expect(page.opened).toHaveLength(0);

    wiring.dispose();
  });
});
