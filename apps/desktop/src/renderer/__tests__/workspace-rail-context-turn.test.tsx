// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LocaleProvider, type ContextPageView } from "@haruyuki/ui";

vi.mock("../boot.js", () => ({
  boot: { identity: null, theme: { mode: "light", contrast: "normal" }, locale: "en" },
  shellBridge: { invoke: async () => ({ ok: true }), on: () => () => undefined },
}));

import { deliverConversationFrame } from "../stores.js";
import { WorkspaceContextTurnCard } from "../workspace-rail-context-turn.js";

function paint(overrides: Partial<ContextPageView>): HTMLElement {
  const { container } = render(
    <LocaleProvider locale="en">
      <WorkspaceContextTurnCard agentId="agent" conversationId="conversation" />
    </LocaleProvider>,
  );
  act(() => {
    deliverConversationFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.view",
        body: {
          instanceId: "rail-context:view",
          selector: "view.context",
          params: { conversationId: "conversation" },
          revision: 1,
          epoch: 0,
          value: {
            tokens: 125,
            limit: 400,
            source: "agent-config",
            percentage: 7,
            estimated: true,
            parts: { system: 1, tools: 2, messages: 1 },
            ...overrides,
          },
        },
      }),
    );
  });
  return container;
}

describe("rail context occupancy", () => {
  it.each([1, 1000])("uses measured occupancy when estimates are scaled by %i", (scale) => {
    const card = paint({ parts: { system: scale, tools: 2 * scale, messages: scale } });
    expect(card.querySelector<HTMLElement>(".hz-rail-ctx__fill")?.style.width).toBe("31.25%");
    const segments = card.querySelectorAll<HTMLElement>(".hz-rail-ctx__bar-seg");
    expect(Array.from(segments, (el) => el.style.width)).toEqual(["25%", "50%", "25%"]);
    expect(card.textContent).toContain("(50%)");
  });
  it("keeps an undivided fill for a measurement without estimates", () => {
    const card = paint({ parts: null, tokens: 450 });
    expect(card.querySelector<HTMLElement>(".hz-rail-ctx__fill")?.style.width).toBe("100%");
    expect(card.querySelectorAll(".hz-rail-ctx__bar-seg")).toHaveLength(1);
  });
  it("does not draw a percentage without a ceiling", () => {
    expect(paint({ limit: null }).querySelector(".hz-rail-ctx__fill")).toBeNull();
  });
});
