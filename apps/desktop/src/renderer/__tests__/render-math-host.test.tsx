// @vitest-environment jsdom
/**
 * The desktop shell's half of the render-math seam.
 *
 * The claim being checked is the one the composition root depends on: the host
 * creates one store over the preload bridge, paints what the host read back, sends
 * a click through the preferences channel, and offers `undefined` to a window with
 * no bridge at all. The channel is a fake here -- what is under test is the wiring
 * between the store, the provider and the two channel names, not Electron.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider, createTranslator } from "@haruyuki/ui";
import { RenderMathPreference, useRenderMath, useRenderMathPreference } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { RenderMathHost, type RenderMathBridge } from "../render-math-host.js";

const t = createTranslator("en");
const SHOW_MATH = t("page.conversation.renderMath.show");

/** A fake preload that records calls and answers from a table. */
function createBridge(answers: Readonly<Record<string, unknown>> = {}): RenderMathBridge & {
  invoke: ReturnType<typeof vi.fn>;
} {
  return {
    invoke: vi.fn((channel: string) =>
      Promise.resolve(answers[channel] ?? { ok: false, code: "NOT_IMPLEMENTED" }),
    ),
  };
}

/**
 * A page-side consumer of both hooks.
 *
 * The real consumer is the Markdown leaf plus the footer switch; this is the
 * smallest thing that exercises the same two reads.
 *
 * @returns the switch and the drawn boolean
 */
function Consumer(): React.ReactElement {
  const reading = useRenderMathPreference();
  const render = useRenderMath();

  return (
    <div>
      <span data-testid="boolean">{String(render)}</span>
      <RenderMathPreference reading={reading} />
    </div>
  );
}

/**
 * Mount the host around the consumer.
 *
 * @param bridge the preload fake, or `null` for a window without one
 * @param initial the boot value
 * @returns the render result
 */
function mount(bridge: RenderMathBridge | null, initial: boolean | null = null) {
  return render(
    <LocaleProvider locale="en">
      <RenderMathHost bridge={bridge} initial={initial}>
        <Consumer />
      </RenderMathHost>
    </LocaleProvider>,
  );
}

describe("a window with a bridge", () => {
  it("paints the value the state channel reads back", async () => {
    mount(
      createBridge({
        [BRIDGE_CHANNEL_NAMES.prefsState]: { ok: true, renderMath: { render: false } },
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("boolean").textContent).toBe("false");
    });

    expect(screen.getByRole("switch", { name: SHOW_MATH }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("paints the boot value before the channel answers", () => {
    // No answer is armed, so the state channel resolves to a refusal; the boot
    // value is still the first frame, which is what a reload must show.
    mount(createBridge(), false);

    expect(screen.getByTestId("boolean").textContent).toBe("false");
  });

  it("sends a click through the save channel and paints the readback", async () => {
    const bridge = createBridge({
      [BRIDGE_CHANNEL_NAMES.prefsState]: { ok: true, renderMath: { render: false } },
      [BRIDGE_CHANNEL_NAMES.prefsSave]: { ok: false, code: "PREFS_WRITE_FAILED", message: "no" },
    });

    mount(bridge);

    await waitFor(() => {
      expect(screen.getByTestId("boolean").textContent).toBe("false");
    });

    fireEvent.click(screen.getByRole("switch", { name: SHOW_MATH }));

    await waitFor(() => {
      expect(bridge.invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.prefsSave, {
        renderMath: { render: true },
      });
    });

    // The write was refused, so the switch stays where the store said it was.
    expect(screen.getByRole("switch", { name: SHOW_MATH }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.getByRole("alert").textContent).toBe("no");
  });
});

describe("a window without a bridge", () => {
  it("offers no reading and draws the default behaviour", () => {
    mount(null);

    expect(screen.getByTestId("boolean").textContent).toBe("true");
    expect(screen.queryByTestId("conversation-render-math-preference")).toBeNull();
  });
});
