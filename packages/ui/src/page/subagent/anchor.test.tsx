// @vitest-environment jsdom
/**
 * The delegation anchor, rule by rule.
 *
 * Each test below asserts the DOM fact that separates a correct anchor from a
 * plausible-looking one. The copy is never restated: the expected sentence is
 * read from the catalogue through the same translator the component uses, so a
 * translation changes the test with the component instead of turning it red.
 *
 * Two rules are structural rather than textual, and they are the reason the
 * component exists:
 *
 * - the anchor draws one node whatever the number of runs is, so a list cannot
 *   creep back in as "just one row per child";
 * - the anchor is a button only when a host supplied somewhere to go, so a line
 *   that looks clickable cannot turn out to do nothing.
 */

import type { SubagentEntity } from "@haruyuki/protocol";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createTranslator } from "../../i18n/index.js";

import { SubagentAnchor } from "./anchor.js";

/** English, matching the catalogue the other page tests read. */
const t = createTranslator("en");

/**
 * Build one subagent run.
 *
 * Every field is written out rather than spread from a shared base: a builder
 * that forwarded half of itself would make "what does this test's entity
 * actually contain" unanswerable at the call site. Overrides come last and cannot
 * remove a field.
 *
 * @param overrides fields to replace
 * @returns the entity
 */
function run(overrides: Partial<SubagentEntity> = {}): SubagentEntity {
  const entity: SubagentEntity = {
    subagentId: "subagent-1",
    parentAgentId: "agent-main",
    conversationId: "conversation-child-1",
    type: "General-purpose",
    description: "Check the build log",
    status: "running",
    totalTokens: 0,
    durationMs: 0,
    error: null,
  };

  return Object.assign(entity, overrides);
}

describe("SubagentAnchor", () => {
  it("draws nothing at all when no run was delegated", () => {
    const { container } = render(<SubagentAnchor subagents={[]} onOpen={() => undefined} />);

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("subagent-anchor")).toBeNull();
  });

  it("says how many are delegated and how many are unfinished", () => {
    render(
      <SubagentAnchor
        subagents={[
          run({ subagentId: "subagent-1", status: "running" }),
          run({ subagentId: "subagent-2", status: "pending" }),
          run({ subagentId: "subagent-3", status: "completed" }),
        ]}
      />,
    );

    // Pending counts as running: work that has not finished is still outstanding.
    expect(screen.getByTestId("subagent-anchor").textContent).toBe(
      t("component.message.subagentAnchor", { total: 3, running: 2 }),
    );
  });

  it("switches to the idle sentence only when every run has finished", () => {
    render(
      <SubagentAnchor
        subagents={[
          run({ subagentId: "subagent-1", status: "completed" }),
          run({ subagentId: "subagent-2", status: "error" }),
        ]}
      />,
    );

    expect(screen.getByTestId("subagent-anchor").textContent).toBe(
      t("component.message.subagentAnchorIdle", { total: 2 }),
    );
  });

  it("is a plain element, not a control, when the host supplied no way to open anything", () => {
    const { container } = render(
      <SubagentAnchor subagents={[run({ subagentId: "subagent-1", status: "running" })]} />,
    );

    const line = screen.getByTestId("subagent-anchor");

    expect(line.tagName).not.toBe("BUTTON");
    expect(container.querySelector("button")).toBeNull();
    // No affordance means no claim: no expanded state, no cursor, no role.
    expect(line.getAttribute("aria-expanded")).toBeNull();
    expect(line.getAttribute("role")).toBeNull();
    expect(line.getAttribute("data-clickable")).toBe("false");
  });

  it("is a real button when the host can open a run, and says it controls nothing yet", () => {
    render(
      <SubagentAnchor
        subagents={[run({ subagentId: "subagent-1", status: "running" })]}
        onOpen={() => undefined}
      />,
    );

    const line = screen.getByTestId("subagent-anchor");

    expect(line.tagName).toBe("BUTTON");
    expect(line.getAttribute("type")).toBe("button");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(line.getAttribute("data-clickable")).toBe("true");
  });

  it("opens the first unfinished run, not the first run", () => {
    const onOpen = vi.fn();

    render(
      <SubagentAnchor
        subagents={[
          run({ subagentId: "subagent-finished", status: "completed" }),
          run({ subagentId: "subagent-busy", status: "running" }),
          run({ subagentId: "subagent-later", status: "pending" }),
        ]}
        onOpen={onOpen}
      />,
    );

    fireEvent.click(screen.getByTestId("subagent-anchor"));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("subagent-busy");
  });

  it("falls back to the first run when every run has finished", () => {
    const onOpen = vi.fn();

    render(
      <SubagentAnchor
        subagents={[
          run({ subagentId: "subagent-first", status: "error" }),
          run({ subagentId: "subagent-second", status: "completed" }),
        ]}
        onOpen={onOpen}
      />,
    );

    fireEvent.click(screen.getByTestId("subagent-anchor"));

    expect(onOpen).toHaveBeenCalledWith("subagent-first");
  });

  it("draws one line, not one row per run", () => {
    const { container } = render(
      <SubagentAnchor
        subagents={[
          run({ subagentId: "subagent-1" }),
          run({ subagentId: "subagent-2" }),
          run({ subagentId: "subagent-3" }),
          run({ subagentId: "subagent-4" }),
        ]}
        onOpen={() => undefined}
      />,
    );

    const line = screen.getByTestId("subagent-anchor");

    // A single element, with the whole sentence inside — no per-run children, and
    // no list or tree element in the rendered output.
    expect(container.children).toHaveLength(1);
    expect(line.querySelector("[data-subagent-id]")).toBeNull();
    expect(container.querySelector("ul, ol, li, [role='tree'], [role='list']")).toBeNull();
    expect(line.textContent).toBe(t("component.message.subagentAnchor", { total: 4, running: 4 }));
  });
});
