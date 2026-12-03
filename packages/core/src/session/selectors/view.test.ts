/**
 * The view selector table, and the contract it answers to.
 *
 * The central assertion is arity plus shape: for every row of the selector
 * table, there is an implementation, it answers for its name, and what it
 * returns has the shape that row declares. Delete one implementation and the
 * table goes red at that row, which is the failure this suite exists to catch -
 * a table whose rows some of which nobody implemented reads exactly like a
 * complete one.
 *
 * The rest covers the properties that a shape check cannot see: a name outside
 * the contract and a request of the wrong shape answer with a code, and nothing
 * here throws.
 *
 * Each selector's own rules live with the module that owns them: the
 * conversation-shaped rows in `view-conversation.test.ts`, the badges in
 * `view-badges.test.ts`, the approval set in `view-approvals.test.ts`, the
 * capability table in `view-capabilities.test.ts`, the subagent forest in
 * `view-subagent.test.ts` and the queued count in `view-queued-count.test.ts`.
 * This file keeps the table-level assertions and the published context row,
 * which is a copy of an entity field rather than a derived value.
 *
 * Fixtures are constructed, not captured: a test that reads a recording passes
 * for as long as the recording does.
 */

import { describe, expect, it } from "vitest";

import { SESSION_BAD_PARAMS, SESSION_UNKNOWN_SELECTOR } from "@haruyuki/protocol";

import {
  createViewSelectors,
  VIEW_SELECTOR_NAMES,
  type SelectorOutcome,
  type ViewSelectors,
} from "./view.js";
import {
  AGENT,
  CONTEXT,
  FULL,
  conversation,
  selectorsOver,
  snapshot,
} from "./view-test-support.js";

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

describe("view.context", () => {
  it("returns the published context view, and null before any usage arrived", () => {
    const selectors = selectorsOver(FULL);
    const held = valueOf(selectors, "view.context", { conversationId: "conv-1" });

    // Taken from the entity, not recomputed: one conversation, one percentage.
    expect(held).toBe(FULL.conversations.get("conv-1")?.context);
    expect(valueOf(selectors, "view.context", { conversationId: "conv-3" })).toBeNull();
    expect(valueOf(selectors, "view.context", { conversationId: "conv-missing" })).toBeNull();
  });

  it("answers a named pair only when the row proves that agent owns the id", () => {
    // Two agents, and the implicit id both of them call `default`: the map can
    // hold only the row the last page named, so one of the two pairs has no
    // reading the map can prove.
    const other = { ...AGENT, agentId: "agent-2", name: "Agent Two", conversations: ["default"] };
    const shared = snapshot({
      agents: [AGENT, other],
      conversations: [conversation("default", { agentId: AGENT.agentId })],
    });
    const selectors = selectorsOver(shared);

    expect(
      valueOf(selectors, "view.context", { conversationId: "default", agentId: AGENT.agentId }),
    ).toBe(CONTEXT);
    // The row names the other agent, so this pair cannot claim its figure.
    expect(
      valueOf(selectors, "view.context", { conversationId: "default", agentId: other.agentId }),
    ).toBeNull();
    // An id-only request keeps the answer it had before the pair existed.
    expect(valueOf(selectors, "view.context", { conversationId: "default" })).toBe(CONTEXT);
  });

  it("keeps a named conversation id's answer, and refuses another agent's claim to it", () => {
    const selectors = selectorsOver(FULL);

    // A named id is allocated once, so its row proves its owner.
    expect(
      valueOf(selectors, "view.context", { conversationId: "conv-1", agentId: AGENT.agentId }),
    ).toBe(CONTEXT);
    expect(
      valueOf(selectors, "view.context", { conversationId: "conv-1", agentId: "agent-2" }),
    ).toBeNull();
    // A row that never reported anything is still no reading for its own pair.
    expect(
      valueOf(selectors, "view.context", { conversationId: "conv-3", agentId: AGENT.agentId }),
    ).toBeNull();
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
      ["view.context", { conversationId: "conv-1", agentId: 7 }],
      ["view.context", { conversationId: "conv-1", agentId: "" }],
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
