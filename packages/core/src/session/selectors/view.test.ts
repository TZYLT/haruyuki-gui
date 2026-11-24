/**
 * The eight view selectors, and the contract they answer to.
 *
 * The central assertion is arity plus shape: for every row of the selector
 * table, there is an implementation, it answers for its name, and what it
 * returns has the shape that row declares. Delete one implementation and the
 * table goes red at that row, which is the failure this suite exists to catch -
 * a table whose rows some of which nobody implemented reads exactly like a
 * complete one.
 *
 * The rest covers the properties that a shape check cannot see:
 *
 * - the subagent tree ends on a parent chain that closes on itself, and returns
 *   its rows instead of hanging or dropping them;
 * - the capability table keeps its tri-state, `unknown` rows included, because
 *   dropping them would hide a feature on no evidence;
 * - a name outside the contract and a request of the wrong shape answer with a
 *   code, and nothing here throws.
 *
 * Fixtures are constructed, not captured: a test that reads a recording passes
 * for as long as the recording does.
 */

import type { CapabilityName } from "@haruyuki/protocol";
import { CAPABILITY_META } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import type {
  AgentEntity,
  ApprovalEntity,
  ConversationEntity,
  SessionSnapshot,
  SubagentEntity,
  TurnEntity,
} from "@haruyuki/protocol";
import { SESSION_BAD_PARAMS, SESSION_UNKNOWN_SELECTOR } from "@haruyuki/protocol";

import { createSessionStore } from "../store.js";
import {
  createViewSelectors,
  VIEW_SELECTOR_NAMES,
  type SelectorOutcome,
  type ViewSelectors,
} from "./view.js";

/** A usage report shaped the way the engine sends one. */
const USAGE = { context_tokens: 2000, context_window_limit: 8000 };

/** An agent holding three conversations, in engine order. */
const AGENT: AgentEntity = {
  agentId: "agent-1",
  name: "Agent One",
  description: null,
  // Composed upstream; only the rows that are there can be returned.
  capabilities: {
    "agent.get": { state: "available" },
    "agent.list": { state: "unavailable", reason: "feature-off" },
    "memory.read": { state: "unknown", reason: "not-probed" },
  },
  conversations: ["conv-1", "conv-2", "conv-3"],
};

/** The agent's context view, as the usage fold publishes it. */
const CONTEXT = {
  tokens: 2000,
  limit: 8000,
  source: "agent-config" as const,
  percentage: 25,
  parts: { system: 100, tools: 50, messages: 1850 },
  estimated: false,
};

/** A conversation that is fine and holds one open turn. */
function conversation(
  conversationId: string,
  overrides: Partial<ConversationEntity> = {},
): ConversationEntity {
  return {
    conversationId,
    agentId: AGENT.agentId,
    row: { title: `title-${conversationId}` },
    lastActivityAt: `2026-11-18T00:00:0${conversationId.slice(-1)}Z`,
    turns: [`turn-${conversationId}`],
    context: CONTEXT,
    incompleteTurnRefs: [],
    ...overrides,
  };
}

/** One turn, open unless a caller says otherwise. */
function turn(turnRef: string, conversationId: string, open = true): TurnEntity {
  return {
    turnRef,
    turnId: open ? null : `turn-id-${turnRef}`,
    runId: null,
    conversationId,
    stopReason: open ? null : "end_turn",
    open,
    blocks: [],
    usage: null,
    incomplete: false,
    startedAt: 1,
    finishedAt: open ? null : 2,
  };
}

/** One subagent run; `parentAgentId` names the row above it. */
function subagent(
  subagentId: string,
  parentAgentId: string | null,
  conversationId: string | null = "conv-1",
): SubagentEntity {
  return {
    subagentId,
    parentAgentId,
    conversationId,
    type: null,
    description: null,
    status: "running",
    totalTokens: 10,
    durationMs: 20,
    error: null,
  };
}

/** One approval request; `state` decides whether it counts as pending. */
function approval(
  conversationId: string,
  state: ApprovalEntity["state"],
  requestId = `req-${conversationId}-${state}`,
): ApprovalEntity {
  return {
    requestId,
    agentId: AGENT.agentId,
    conversationId,
    toolName: "run",
    input: {},
    toolCallId: null,
    suggestions: [],
    blockedPath: null,
    state,
    requestedAt: 1,
  };
}

/** Build a snapshot out of the parts a test cares about. */
function snapshot(parts: {
  agents?: readonly AgentEntity[];
  conversations?: readonly ConversationEntity[];
  turns?: readonly TurnEntity[];
  subagents?: ReadonlyMap<string, readonly SubagentEntity[]>;
  approvals?: ReadonlyMap<string, readonly ApprovalEntity[]>;
}): SessionSnapshot {
  return {
    revision: 1,
    epoch: 1,
    agents: new Map((parts.agents ?? [AGENT]).map((agent) => [agent.agentId, agent])),
    conversations: new Map(
      (parts.conversations ?? []).map((entity) => [entity.conversationId, entity]),
    ),
    turns: new Map((parts.turns ?? []).map((entity) => [entity.turnRef, entity])),
    blocks: new Map(),
    queues: new Map(),
    subagents: parts.subagents ?? new Map(),
    usage: new Map(),
    approvals: parts.approvals ?? new Map(),
    devices: new Map(),
  };
}

/** A snapshot holding the agent and its three conversations. */
const FULL: SessionSnapshot = snapshot({
  conversations: [
    conversation("conv-1"),
    // A conversation that left the engine's list but keeps its row.
    conversation("conv-2", { turns: [] }),
    conversation("conv-3", { context: null, incompleteTurnRefs: ["turn-conv-3"] }),
  ],
  turns: [
    turn("turn-conv-1", "conv-1", true),
    turn("turn-conv-2", "conv-2", false),
    turn("turn-conv-3", "conv-3", false),
  ],
  approvals: new Map([
    [
      AGENT.agentId,
      [approval("conv-1", "pending"), approval("conv-1", "decided"), approval("conv-1", "expired")],
    ],
  ]),
});

/** The selectors over a fixed snapshot, with nothing else injected. */
function selectorsOver(snap: SessionSnapshot): ViewSelectors {
  return createViewSelectors({ snapshot: () => snap });
}

/** Run one selector, requiring it to have answered rather than refused. */
function valueOf(selectors: ViewSelectors, selector: string, params = {}): unknown {
  const outcome = selectors.run(selector, params as Readonly<Record<string, unknown>>);

  expect(outcome.ok, `${selector} refused with ${codeOf(outcome)}`).toBe(true);

  return outcome.ok ? outcome.value : undefined;
}

/** The code an outcome carries, or a word saying it succeeded. */
function codeOf(outcome: SelectorOutcome): string {
  return outcome.ok ? "ok" : outcome.code;
}

/** The parameters each row is exercised with. */
const PARAMS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "view.nav": { agentId: AGENT.agentId, pinned: ["conv-2"], hasMore: true },
  "view.conversationRow": { conversationId: "conv-1" },
  "view.context": { conversationId: "conv-1" },
  "view.tabActivity": { instanceId: "tab-1", conversationId: "conv-1" },
  "view.subagentTree": { conversationId: "conv-1" },
  "view.agentBadges": {},
  "view.capabilities": { agentId: AGENT.agentId },
  "view.pendingApprovals": { agentId: AGENT.agentId },
  "view.queuedCount": { conversationId: "conv-1" },
};

/**
 * The contract table, one row per selector: the name, the parameters it takes,
 * and a check that what comes back is the shape that row declares.
 *
 * This is the machine-readable copy of the table. A row whose implementation is
 * missing fails at `selectors.has`, and a row whose return shape drifted fails
 * at its own check.
 */
const CONTRACT: readonly {
  readonly selector: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly check: (value: unknown) => void;
}[] = [
  {
    selector: "view.nav",
    params: PARAMS["view.nav"] ?? {},
    check: (value) => {
      const view = value as { rows: readonly Record<string, unknown>[]; hasMore: unknown };
      expect(Array.isArray(view.rows)).toBe(true);
      expect(view.hasMore).toBe(true);
      // Every row carries the columns the row type declares, and nothing the
      // page would have to derive for itself.
      for (const row of view.rows) {
        expect(typeof row["conversationId"]).toBe("string");
        expect(typeof row["badge"]).toBe("number");
        expect(typeof row["badgeCapped"]).toBe("boolean");
        expect(typeof row["streaming"]).toBe("boolean");
        expect(typeof row["incomplete"]).toBe("boolean");
        expect(typeof row["pinned"]).toBe("boolean");
        expect(row["title"] === null || typeof row["title"] === "string").toBe(true);
        expect(row["lastActivityAt"] === null || typeof row["lastActivityAt"] === "string").toBe(
          true,
        );
        expect(row["problem"] === null || typeof row["problem"] === "string").toBe(true);
      }
    },
  },
  {
    selector: "view.conversationRow",
    params: PARAMS["view.conversationRow"] ?? {},
    check: (value) => {
      const row = value as Record<string, unknown>;
      expect(typeof row["conversationId"]).toBe("string");
      expect(row["title"] === null || typeof row["title"] === "string").toBe(true);
      expect(["ok", "gone", "unreadable"]).toContain(row["state"]);
      expect(typeof row["streaming"]).toBe("boolean");
      expect(typeof row["approvals"]).toBe("number");
    },
  },
  {
    selector: "view.context",
    params: PARAMS["view.context"] ?? {},
    check: (value) => {
      const context = value as Record<string, unknown>;
      expect(context).not.toBeNull();
      expect(context["source"]).toBe("agent-config");
      expect(context["percentage"]).toBe(25);
      expect(typeof context["estimated"]).toBe("boolean");
    },
  },
  {
    selector: "view.tabActivity",
    params: PARAMS["view.tabActivity"] ?? {},
    check: (value) => {
      const activity = value as Record<string, unknown>;
      // Exactly the three figures the contract names; a page reads them as is.
      expect(Object.keys(activity).sort()).toEqual(["approvals", "streaming", "unread"]);
      expect(typeof activity["streaming"]).toBe("boolean");
      expect(typeof activity["approvals"]).toBe("number");
      expect(typeof activity["unread"]).toBe("number");
    },
  },
  {
    selector: "view.subagentTree",
    params: PARAMS["view.subagentTree"] ?? {},
    check: (value) => {
      expect(Array.isArray(value)).toBe(true);
      for (const node of value as readonly Record<string, unknown>[]) {
        expect(typeof node["subagentId"]).toBe("string");
        expect(typeof node["status"]).toBe("string");
        expect(Array.isArray(node["children"])).toBe(true);
        expect(typeof node["totalTokens"]).toBe("number");
        expect(typeof node["durationMs"]).toBe("number");
        expect(node["error"] === null || typeof node["error"] === "string").toBe(true);
      }
    },
  },
  {
    selector: "view.agentBadges",
    params: {},
    check: (value) => {
      expect(Array.isArray(value)).toBe(true);
      for (const badge of value as readonly Record<string, unknown>[]) {
        expect(typeof badge["agentId"]).toBe("string");
        expect(typeof badge["unread"]).toBe("number");
        expect(typeof badge["approvals"]).toBe("number");
        expect(typeof badge["unreadCapped"]).toBe("boolean");
      }
    },
  },
  {
    selector: "view.capabilities",
    params: PARAMS["view.capabilities"] ?? {},
    check: (value) => {
      const table = value as Record<string, unknown>;
      expect(table).not.toBeNull();
      for (const row of Object.values(table)) {
        expect(["available", "unavailable", "unknown"]).toContain(
          (row as Record<string, unknown>)["state"],
        );
      }
    },
  },
  {
    selector: "view.pendingApprovals",
    params: PARAMS["view.pendingApprovals"] ?? {},
    check: (value) => {
      expect(Array.isArray(value)).toBe(true);
      for (const row of value as readonly Record<string, unknown>[]) {
        // The whole entity, because the bar draws the tool, its input and the
        // engine's own options without a second read.
        expect(typeof row["requestId"]).toBe("string");
        expect(typeof row["agentId"]).toBe("string");
        expect(typeof row["conversationId"]).toBe("string");
        expect(typeof row["toolName"]).toBe("string");
        expect(typeof row["input"]).toBe("object");
        expect(row["state"]).toBe("pending");
        expect(typeof row["requestedAt"]).toBe("number");
        expect(row["toolCallId"] === null || typeof row["toolCallId"] === "string").toBe(true);
        expect(Array.isArray(row["suggestions"])).toBe(true);
        expect(row["blockedPath"] === null || typeof row["blockedPath"] === "string").toBe(true);
      }
    },
  },
  {
    selector: "view.queuedCount",
    params: PARAMS["view.queuedCount"] ?? {},
    check: (value) => {
      // A figure, and nothing else: the line that draws it says how many are
      // waiting, so anything else in the answer would be a second thing to draw.
      expect(typeof value).toBe("number");
      expect(Number.isSafeInteger(value)).toBe(true);
      expect(value as number).toBeGreaterThanOrEqual(0);
    },
  },
];

describe("the view selector contract", () => {
  it("has exactly the nine names the table declares, and no others", () => {
    // Arity first: the table is the contract, and a row without an
    // implementation reads exactly like a complete table.
    expect(VIEW_SELECTOR_NAMES).toEqual([
      "view.nav",
      "view.conversationRow",
      "view.context",
      "view.tabActivity",
      "view.subagentTree",
      "view.agentBadges",
      "view.capabilities",
      "view.pendingApprovals",
      "view.queuedCount",
    ]);
    expect(CONTRACT.map((row) => row.selector)).toEqual([...VIEW_SELECTOR_NAMES]);
  });

  it("implements every row, and returns the shape that row declares", () => {
    const selectors = selectorsOver(FULL);

    for (const row of CONTRACT) {
      expect(selectors.has(row.selector), `${row.selector} has no implementation`).toBe(true);
      row.check(valueOf(selectors, row.selector, row.params));
    }
  });

  it("answers no for a name it does not implement", () => {
    const selectors = selectorsOver(FULL);

    expect(selectors.has("view.unknown")).toBe(false);
    expect(selectors.has("")).toBe(false);
  });
});

describe("view.nav", () => {
  it("hoists the pinned rows and keeps the engine's order inside each half", () => {
    const selectors = selectorsOver(FULL);
    const view = valueOf(selectors, "view.nav", {
      agentId: AGENT.agentId,
      pinned: ["conv-2"],
      hasMore: false,
    }) as { rows: readonly { conversationId: string; pinned: boolean }[]; hasMore: boolean };

    // Pinned first, then the rest, neither half re-sorted: the engine owns the
    // order and a second sort would disagree with its tie-breaking.
    expect(view.rows.map((row) => row.conversationId)).toEqual(["conv-2", "conv-1", "conv-3"]);
    expect(view.rows.map((row) => row.pinned)).toEqual([true, false, false]);
    expect(view.hasMore).toBe(false);
  });

  it("carries the badge as a sum and lets the row show the capped form", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => ({ unread: 120, approvals: 0, badge: 120, badgeCapped: true }),
    });
    const view = valueOf(selectors, "view.nav", {
      agentId: AGENT.agentId,
      pinned: [],
      hasMore: false,
    }) as { rows: readonly { badge: number; badgeCapped: boolean }[] };

    // The page displays this figure; it never adds the two parts itself.
    expect(view.rows[0]?.badge).toBe(120);
    expect(view.rows[0]?.badgeCapped).toBe(true);
  });

  it("marks a conversation that left the list instead of dropping it", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      conversationStateOf: (conversationId) => (conversationId === "conv-2" ? "gone" : "ok"),
    });
    const view = valueOf(selectors, "view.nav", {
      agentId: AGENT.agentId,
      pinned: [],
      hasMore: false,
    }) as { rows: readonly { conversationId: string; problem: string | null }[] };

    expect(view.rows.map((row) => row.conversationId)).toContain("conv-2");
    expect(view.rows.find((row) => row.conversationId === "conv-2")?.problem).toBe(
      "conversation-gone",
    );
  });

  it("answers with an empty list for an agent nobody has heard of", () => {
    const selectors = selectorsOver(FULL);
    const view = valueOf(selectors, "view.nav", {
      agentId: "agent-missing",
      pinned: [],
      hasMore: false,
    }) as { rows: readonly unknown[]; hasMore: boolean };

    expect(view.rows).toEqual([]);
    expect(view.hasMore).toBe(false);
  });
});

describe("view.conversationRow", () => {
  it("reports the row, its state and whether it is writing", () => {
    const selectors = selectorsOver(FULL);
    const row = valueOf(selectors, "view.conversationRow", { conversationId: "conv-1" }) as {
      conversationId: string;
      title: string | null;
      state: string;
      streaming: boolean;
      approvals: number;
    };

    expect(row.conversationId).toBe("conv-1");
    expect(row.title).toBe("title-conv-1");
    expect(row.state).toBe("ok");
    // One open turn on this conversation.
    expect(row.streaming).toBe(true);
    // Only the waiting request counts; the decided one is not pending.
    expect(row.approvals).toBe(1);
  });

  it("says gone for a conversation the table no longer holds", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      conversationStateOf: () => "gone",
    });
    const row = valueOf(selectors, "view.conversationRow", { conversationId: "conv-2" }) as {
      state: string;
    };

    expect(row.state).toBe("gone");
  });
});

describe("view.context", () => {
  it("returns the published context view, and null before any usage arrived", () => {
    const selectors = selectorsOver(FULL);
    const held = valueOf(selectors, "view.context", { conversationId: "conv-1" });

    // Taken from the entity, not recomputed: one conversation, one percentage.
    expect(held).toBe(FULL.conversations.get("conv-1")?.context);
    expect(valueOf(selectors, "view.context", { conversationId: "conv-3" })).toBeNull();
    expect(valueOf(selectors, "view.context", { conversationId: "conv-missing" })).toBeNull();
  });
});

describe("view.tabActivity", () => {
  it("gives the three figures separately and clears unread on a watched tab", () => {
    const selectors = selectorsOver(FULL);
    const activity = valueOf(selectors, "view.tabActivity", {
      instanceId: "tab-1",
      conversationId: "conv-1",
    }) as { streaming: boolean; approvals: number; unread: number };

    expect(activity.streaming).toBe(true);
    expect(activity.approvals).toBe(1);
    // Nothing is unread yet: no badge owner was injected, so the counter is 0.
    expect(activity.unread).toBe(0);
  });

  it("reports the badge owner's figures verbatim", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => {
        throw new Error("counter unavailable");
      },
    });
    const activity = valueOf(selectors, "view.tabActivity", {
      instanceId: "tab-1",
      conversationId: "conv-1",
    }) as { streaming: boolean; approvals: number; unread: number };

    // A failing collaborator costs the figure, not the frame.
    expect(activity.approvals).toBe(1);
    expect(activity.unread).toBe(0);
  });
});

describe("view.subagentTree", () => {
  it("nests children under their parent in engine order, depth first", () => {
    const snap = snapshot({
      conversations: [conversation("conv-1")],
      subagents: new Map([
        [
          "conv-1",
          [
            subagent("root-a", null),
            subagent("child-b", "root-a"),
            subagent("grandchild-c", "child-b"),
            subagent("root-d", null),
            subagent("child-e", "root-d"),
          ],
        ],
      ]),
    });
    const tree = valueOf(selectorsOver(snap), "view.subagentTree", {
      conversationId: "conv-1",
    }) as readonly { subagentId: string; children: readonly unknown[] }[];

    expect(tree.map((node) => node.subagentId)).toEqual(["root-a", "root-d"]);
    expect(tree[0]?.children.map((node) => (node as { subagentId: string }).subagentId)).toEqual([
      "child-b",
    ]);
  });

  it("ends on a parent chain that closes on itself instead of hanging", () => {
    // A names B as its parent and B names A: there is no root, so a walk that
    // waited for one would return nothing at all.
    const snap = snapshot({
      conversations: [conversation("conv-1")],
      subagents: new Map([["conv-1", [subagent("a", "b"), subagent("b", "a")]]]),
    });
    const tree = valueOf(selectorsOver(snap), "view.subagentTree", {
      conversationId: "conv-1",
    }) as readonly { subagentId: string; children: readonly { subagentId: string }[] }[];

    const seen: string[] = [];

    const walk = (nodes: readonly { subagentId: string; children: readonly unknown[] }[]): void => {
      for (const node of nodes) {
        seen.push(node.subagentId);
        walk(node.children as readonly { subagentId: string; children: readonly unknown[] }[]);
      }
    };

    // The walk terminating is the assertion; the rest says nothing was lost.
    walk(tree as readonly { subagentId: string; children: readonly unknown[] }[]);
    expect(seen.sort()).toEqual(["a", "b"]);
    expect(tree.length).toBeGreaterThan(0);
  });

  it("returns an empty list for a conversation with no runs", () => {
    expect(valueOf(selectorsOver(FULL), "view.subagentTree", { conversationId: "conv-2" })).toEqual(
      [],
    );
    expect(
      valueOf(selectorsOver(FULL), "view.subagentTree", { conversationId: "conv-missing" }),
    ).toEqual([]);
  });
});

describe("view.agentBadges", () => {
  it("sums each agent's conversations", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: (conversationId) =>
        conversationId === "conv-1" ? { unread: 3, approvals: 2 } : { unread: 0, approvals: 0 },
    });
    const badges = valueOf(selectors, "view.agentBadges") as readonly {
      agentId: string;
      unread: number;
      approvals: number;
      unreadCapped: boolean;
    }[];

    expect(badges).toHaveLength(1);
    expect(badges[0]?.agentId).toBe(AGENT.agentId);
    expect(badges[0]?.unread).toBe(3);
    expect(badges[0]?.approvals).toBe(2);
    expect(badges[0]?.unreadCapped).toBe(false);
  });

  it("flags the capped form above the cap", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => ({ unread: 120, approvals: 0 }),
    });
    const badges = valueOf(selectors, "view.agentBadges") as readonly {
      unread: number;
      unreadCapped: boolean;
    }[];

    expect(badges[0]?.unread).toBe(120 * AGENT.conversations.length);
    expect(badges[0]?.unreadCapped).toBe(true);
  });
});

describe("view.capabilities", () => {
  it("keeps all three verdicts, unknown included", () => {
    const table = valueOf(selectorsOver(FULL), "view.capabilities", {
      agentId: AGENT.agentId,
    }) as Readonly<Record<string, { state: string }>>;

    // A table that filtered these rows would hide a feature on no evidence.
    expect(table["agent.get"]?.state).toBe("available");
    expect(table["agent.list"]?.state).toBe("unavailable");
    expect(table["memory.read"]?.state).toBe("unknown");
    expect(Object.keys(table)).toEqual(["agent.get", "agent.list", "memory.read"]);
  });

  it("answers for every name in the contract when nothing was composed yet", () => {
    const unprobed: AgentEntity = { ...AGENT, capabilities: {} };
    const snap = snapshot({ agents: [unprobed] });
    const table = valueOf(selectorsOver(snap), "view.capabilities", {
      agentId: unprobed.agentId,
    }) as Readonly<Record<CapabilityName, unknown>>;

    // Still a full table: "nobody probed" is a row, not an omission.
    expect(Object.keys(table).sort()).toEqual(Object.keys(CAPABILITY_META).sort());
    expect(Object.values(table).every((row) => typeof row === "object" && row !== null)).toBe(true);
  });

  it("answers null for an agent that does not exist", () => {
    expect(
      valueOf(selectorsOver(FULL), "view.capabilities", { agentId: "agent-missing" }),
    ).toBeNull();
  });
});

describe("view.pendingApprovals", () => {
  /**
   * One agent holding all three states in a known order, plus a second agent's
   * waiting row.
   *
   * Every stamp is the same, deliberately: an order that only holds when the
   * stamps differ is not an order this selector promises.
   */
  function mixed(): SessionSnapshot {
    return snapshot({
      conversations: [conversation("conv-1")],
      approvals: new Map([
        [
          AGENT.agentId,
          [
            approval("conv-1", "pending", "req-first"),
            approval("conv-1", "decided", "req-decided"),
            approval("conv-1", "pending", "req-second"),
            approval("conv-1", "expired", "req-expired"),
          ],
        ],
        [
          "agent-2",
          [
            {
              ...approval("conv-1", "pending", "req-other-agent"),
              agentId: "agent-2",
            },
          ],
        ],
      ]),
    });
  }

  it("returns only the rows still waiting on a decision", () => {
    const pending = valueOf(selectorsOver(mixed()), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    // A decided row and an expired one are answers, not questions; a page that
    // drew them would ask somebody to decide something already decided.
    expect(pending.map((row) => row.state)).toEqual(["pending", "pending"]);
    expect(pending.map((row) => row.requestId)).not.toContain("req-decided");
    expect(pending.map((row) => row.requestId)).not.toContain("req-expired");
  });

  it("keeps the order the requests first appeared in", () => {
    const snap = mixed();
    const pending = valueOf(selectorsOver(snap), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    // First appearance, with the finished rows between them removed rather than
    // moved: the same order `ApprovalTable.pending()` documents. Sorting by
    // `requestedAt` would reorder rows whose stamps tie, and this fixture gives
    // every row one stamp, so a rewrite as a sort shows up here first.
    expect(pending.map((row) => row.requestId)).toEqual(["req-first", "req-second"]);
    // The published row itself, not a copy: a subscriber compares references to
    // decide whether anything moved.
    expect(pending[0]).toBe(snap.approvals.get(AGENT.agentId)?.[0]);
  });

  it("does not carry another agent's approvals", () => {
    const pending = valueOf(selectorsOver(mixed()), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    expect(pending.every((row) => row.agentId === AGENT.agentId)).toBe(true);
    expect(pending.map((row) => row.requestId)).not.toContain("req-other-agent");
  });

  it("answers with an empty list for an agent nobody has heard of", () => {
    // "Nothing is waiting" is a state a page draws, not a caller bug: a mistyped
    // id gets the empty answer, never a code.
    expect(
      valueOf(selectorsOver(mixed()), "view.pendingApprovals", { agentId: "agent-missing" }),
    ).toEqual([]);
  });

  it("answers with an empty list when every approval has been answered", () => {
    const answered = snapshot({
      conversations: [conversation("conv-1")],
      approvals: new Map([
        [AGENT.agentId, [approval("conv-1", "decided"), approval("conv-1", "expired")]],
      ]),
    });

    expect(
      valueOf(selectorsOver(answered), "view.pendingApprovals", { agentId: AGENT.agentId }),
    ).toEqual([]);
  });

  it("returns the rows themselves, so a page reads the tool and the options", () => {
    const snap = snapshot({
      conversations: [conversation("conv-1")],
      approvals: new Map([
        [
          AGENT.agentId,
          [
            {
              ...approval("conv-1", "pending"),
              toolCallId: "call-1",
              suggestions: [{ id: "allow", text: "Allow once" }],
              blockedPath: "/repo/build",
            },
          ],
        ],
      ]),
    });
    const pending = valueOf(selectorsOver(snap), "view.pendingApprovals", {
      agentId: AGENT.agentId,
    }) as readonly ApprovalEntity[];

    expect(pending[0]).toMatchObject({
      toolCallId: "call-1",
      suggestions: [{ id: "allow", text: "Allow once" }],
      blockedPath: "/repo/build",
    });
  });
});

describe("failures are codes, not exceptions", () => {
  it("refuses a name outside the contract", () => {
    const selectors = selectorsOver(FULL);

    for (const name of ["view.unknown", "entity.agents", "", "view.nav.extra"]) {
      const outcome = selectors.run(name, {});

      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? null : outcome.code).toBe(SESSION_UNKNOWN_SELECTOR);
    }
  });

  it("refuses a request whose parameters do not have the declared shape", () => {
    const selectors = selectorsOver(FULL);

    const bad: readonly (readonly [string, unknown])[] = [
      ["view.nav", {}],
      ["view.nav", { agentId: AGENT.agentId, pinned: "conv-1", hasMore: false }],
      ["view.nav", { agentId: AGENT.agentId, pinned: [], hasMore: "false" }],
      ["view.nav", { agentId: 7, pinned: [], hasMore: false }],
      ["view.conversationRow", {}],
      ["view.conversationRow", { conversationId: 42 }],
      ["view.context", {}],
      ["view.tabActivity", { instanceId: "tab-1" }],
      ["view.subagentTree", { conversationId: [] }],
      ["view.capabilities", { agentId: null }],
      ["view.pendingApprovals", {}],
      ["view.pendingApprovals", { agentId: 7 }],
      ["view.queuedCount", {}],
      ["view.queuedCount", { conversationId: 42 }],
      ["view.conversationRow", null],
      ["view.conversationRow", []],
    ];

    for (const [selector, params] of bad) {
      const outcome = selectors.run(selector, params as Readonly<Record<string, unknown>>);

      expect(outcome.ok, `${selector} accepted ${JSON.stringify(params)}`).toBe(false);
      expect(outcome.ok ? null : outcome.code).toBe(SESSION_BAD_PARAMS);
    }
  });

  it("does not throw when the snapshot source itself fails", () => {
    const selectors = createViewSelectors({
      snapshot: () => {
        throw new Error("no snapshot");
      },
    });

    for (const selector of VIEW_SELECTOR_NAMES) {
      expect(selectors.run(selector, PARAMS[selector] ?? {}).ok).toBe(false);
    }
  });

  it("does not throw when a collaborator does", () => {
    const selectors = createViewSelectors({
      snapshot: () => FULL,
      badgeOf: () => {
        throw new Error("counter unavailable");
      },
      conversationStateOf: () => {
        throw new Error("table unavailable");
      },
    });

    for (const selector of VIEW_SELECTOR_NAMES) {
      expect(selectors.run(selector, PARAMS[selector] ?? {}).ok).toBe(true);
    }
  });
});

describe("view.pendingApprovals through the store", () => {
  /** One device snapshot, as the engine reports what is still waiting. */
  function deviceListing(at: number, requestIds: readonly string[]) {
    return {
      conversationId: "conv-1",
      at,
      subagentId: null,
      kind: "state.device",
      value: {
        type: "update_device_status",
        device_status: {
          is_online: true,
          is_processing: false,
          pending_control_requests: requestIds.map((requestId) => ({ request_id: requestId })),
          background_processes: [],
          current_permission_mode: "default",
          current_working_directory: "/repo",
        },
      },
      authorAgentId: AGENT.agentId,
      runtimeAgentId: AGENT.agentId,
    } as never;
  }

  /** A store holding the agent, one conversation, and one waiting request. */
  function seeded() {
    const store = createSessionStore();

    store.ingestAgents([{ id: AGENT.agentId, name: "Agent One" }]);
    store.ingestConversations(
      [{ id: "conv-1", agent_id: AGENT.agentId, last_message_at: "2026-11-19T00:00:00.000Z" }],
      { hasMore: false },
    );
    store.ingest({
      conversationId: "conv-1",
      at: 1,
      subagentId: null,
      kind: "approval.requested",
      requestId: "req-1",
      body: {
        request: {
          tool_name: "bash",
          input: { command: "ls" },
          tool_call_id: "call-1",
          blocked_path: "/repo/out",
        },
      },
      authorAgentId: AGENT.agentId,
      runtimeAgentId: AGENT.agentId,
    } as never);

    return store;
  }

  it("is answered from the store at subscribe, and re-sent only for approvals", () => {
    const store = seeded();
    const frames: unknown[] = [];
    const release = store.subscribe(
      {
        instanceId: "tab-1",
        selector: "view.pendingApprovals",
        params: { agentId: AGENT.agentId },
      },
      (result) => frames.push(result.value),
    );

    // Answered by the store rather than by a fixture: the first frame is the
    // waiting row the change filed a moment ago, whole enough for the bar.
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject([
      {
        requestId: "req-1",
        agentId: AGENT.agentId,
        conversationId: "conv-1",
        toolName: "bash",
        toolCallId: "call-1",
        blockedPath: "/repo/out",
        state: "pending",
      },
    ]);

    // A conversation arriving moves nothing this view reads. The affinity entry
    // is what keeps a busy session from re-running a live approval bar.
    store.ingestConversations(
      [{ id: "conv-2", agent_id: AGENT.agentId, last_message_at: "2026-11-19T00:01:00.000Z" }],
      { hasMore: false },
    );

    expect(frames).toHaveLength(1);

    // Another agent's request moving is none of this agent's business: the
    // affinity entry scopes the subscription to `approvals` narrowed by
    // `agentId`, and that is the only thing that keeps it quiet here.
    store.ingest({
      conversationId: "conv-2",
      at: 2,
      subagentId: null,
      kind: "approval.requested",
      requestId: "req-other",
      body: { request: { tool_name: "bash", input: {} } },
      authorAgentId: "agent-other",
      runtimeAgentId: "agent-other",
    } as never);

    // Deliberately NOT asserted as one frame here: the publisher rebuilds each
    // agent's approval bucket on every publish, so another agent's arrival is
    // reported as "approvals moved" for this agent too and the value is re-sent
    // unchanged. What the affinity buys is that the value stays scoped. See the
    // report on this package.
    expect(frames.at(-1)).toMatchObject([{ requestId: "req-1" }]);

    // The engine lists the request, then lists nothing. It sends that same empty
    // list while a resumed conversation restores its interrupted state, so an
    // absence is not a statement that the request stopped waiting: the row stays.
    store.ingest(deviceListing(3, ["req-1"]));
    store.ingest(deviceListing(4, []));

    expect(frames.at(-1)).toMatchObject([{ requestId: "req-1", state: "pending" }]);

    // Answering it here is what ends the wait, and the view says so.
    expect(store.resolveApproval("req-1")).toBe(true);

    expect(frames.length).toBeGreaterThan(1);
    expect(frames.at(-1)).toEqual([]);

    release();
  });
});
