// @vitest-environment jsdom
/**
 * The recall index panel, as the reader meets it.
 *
 * The assertions are about behaviour and structure rather than appearance:
 * jsdom performs no layout, so a test that read a computed width would only
 * restate the stylesheet. What is checked is which state is drawn, which control
 * is offered, what a failure says, and that the completed build is presented as
 * the engine's report rather than as a claim about every conversation.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { RecallIndexPanel } from "./recall-index-panel.js";
import type { RecallIndexController } from "./use-recall-index.js";
import type { RecallNotice } from "./index-state.js";
import { build, calibration, device, scope, space, status } from "./test-fixtures.js";

/**
 * Build a controller with spies.
 *
 * @param overrides fields to replace
 * @returns the controller
 */
function controller(overrides: Partial<RecallIndexController> = {}): RecallIndexController {
  return {
    read: { kind: "ready", status: status() },
    busy: null,
    notice: null,
    cancelArmed: false,
    refresh: vi.fn(),
    setEnabled: vi.fn(),
    build: vi.fn(),
    requestCancel: vi.fn(),
    keepBuilding: vi.fn(),
    confirmCancel: vi.fn(),
    dismissNotice: vi.fn(),
    ...overrides,
  };
}

/**
 * Draw the panel.
 *
 * @param overrides controller fields to replace
 * @param copy copy overrides
 * @returns the render result and the controller
 */
function draw(
  overrides: Partial<RecallIndexController> = {},
  copy?: Record<string, string>,
): { readonly view: ReturnType<typeof render>; readonly control: RecallIndexController } {
  const control = controller(overrides);
  const view = render(<RecallIndexPanel scope={scope()} controller={control} copy={copy} />);

  return { view, control };
}

describe("recall index panel", () => {
  it("draws the scope it was given", () => {
    draw();

    expect(screen.getByTestId("recall-scope").textContent).toContain("agent-a");
    expect(screen.getByTestId("recall-scope").textContent).toContain("conversation-1");
  });

  it("draws a loading state and disables refresh while the read is in flight", () => {
    draw({ read: { kind: "loading" }, busy: "read" });

    expect(screen.getByTestId("recall-loading")).toBeTruthy();
    expect(screen.getByTestId("recall-refresh").hasAttribute("disabled")).toBe(true);
  });

  it("draws the engine's read failure and retries through the controller", async () => {
    const { control } = draw({
      read: { kind: "error", error: { code: "READ_FAILED", message: "no runtime port" } },
    });

    expect(screen.getByTestId("recall-error").textContent).toContain("no runtime port");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(control.refresh).toHaveBeenCalledTimes(1);
  });

  it("draws the empty state when the switch is off and no space exists", () => {
    draw({
      read: {
        kind: "ready",
        status: status({ enabled: false, ready: false, space: null, build: null }),
      },
    });

    expect(screen.getByTestId("recall-empty")).toBeTruthy();
    expect(screen.getByTestId("recall-build-none")).toBeTruthy();
    expect(screen.getByTestId("recall-build-button").textContent).toContain("Build index");
  });

  it("draws the space and the switch state separately", () => {
    draw({
      read: {
        kind: "ready",
        status: status({ enabled: false, space: space({ chunks: 42, conversations: 7 }) }),
      },
    });

    expect(screen.getByTestId("recall-space").textContent).toContain("42");
    expect(screen.getByTestId("recall-space").textContent).toContain("7");
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("recall-build-button").textContent).toContain("Rebuild index");
  });

  it("draws the model the core view decoded, not a space-derived substitute", () => {
    draw({
      read: {
        kind: "ready",
        status: status({
          backend: "endpoint",
          model: "mock-embedding-v1",
          space: space({ model: "an-older-space-model" }),
        }),
      },
    });

    const summary = screen.getByTestId("recall-backend-summary");

    expect(summary.textContent).toContain("endpoint");
    expect(summary.textContent).toContain("mock-embedding-v1");
    expect(summary.textContent).not.toContain("an-older-space-model");
  });

  it("presents a completed build as the engine's report and observable counts", () => {
    draw({
      read: {
        kind: "ready",
        status: status({
          build: build({ phase: "completed", processedChunks: 10, totalChunks: 10 }),
        }),
      },
    });

    expect(screen.getByTestId("recall-build").getAttribute("data-phase")).toBe("completed");
    expect(screen.getByTestId("recall-build").textContent).toContain("10 / 10");
    expect(screen.getByTestId("recall-build-reported").textContent).toContain("not a claim");
  });

  it("passes a failed build's engine sentence through untouched", () => {
    draw({
      read: {
        kind: "ready",
        status: status({
          build: build({
            phase: "failed",
            processedChunks: 2,
            totalChunks: 10,
            failure: "The build lost the space lock.",
          }),
        }),
      },
    });

    expect(screen.getByTestId("recall-build-failure").textContent).toContain(
      "The build lost the space lock.",
    );
  });

  it("asks before cancelling", async () => {
    const { control } = draw({
      read: { kind: "ready", status: status({ build: build({ phase: "running" }) }) },
    });

    await userEvent.click(screen.getByTestId("recall-cancel"));

    expect(control.requestCancel).toHaveBeenCalledTimes(1);
    expect(control.confirmCancel).not.toHaveBeenCalled();
  });

  it("sends the cancel only from the confirmation's own control", async () => {
    const { control } = draw({
      read: { kind: "ready", status: status({ build: build({ phase: "running" }) }) },
      cancelArmed: true,
    });

    await userEvent.click(screen.getByTestId("recall-confirm-cancel"));

    expect(control.confirmCancel).toHaveBeenCalledTimes(1);
  });

  it("lets the reader keep building", async () => {
    const { control } = draw({
      read: { kind: "ready", status: status({ build: build({ phase: "running" }) }) },
      cancelArmed: true,
    });

    await userEvent.click(screen.getByTestId("recall-keep-building"));

    expect(control.keepBuilding).toHaveBeenCalledTimes(1);
  });

  it("closes the confirmation with Escape", async () => {
    const { control } = draw({
      read: { kind: "ready", status: status({ build: build({ phase: "running" }) }) },
      cancelArmed: true,
    });

    // The confirmation focuses its primary control, so the key event starts
    // inside the region that listens for it.
    await userEvent.keyboard("{Escape}");

    expect(control.keepBuilding).toHaveBeenCalledTimes(1);
  });

  it("draws a still-running cancel notice as a warning, not a success", () => {
    const notice: RecallNotice = { kind: "cancel-outcome", phase: "running" };
    draw({ notice });

    const alert = screen.getByTestId("recall-notice");

    expect(alert.getAttribute("data-tone")).toBe("warning");
    expect(alert.textContent).toContain("still reports the build as running");
  });

  it("draws a refused command with the engine's sentence and dismisses it", async () => {
    const { control } = draw({
      notice: {
        kind: "action-failed",
        message: "Another embedding build owns this index space.",
      },
    });

    expect(screen.getByTestId("recall-notice").textContent).toContain(
      "Another embedding build owns this index space.",
    );

    await userEvent.click(screen.getByRole("button", { name: "Dismiss alert" }));

    expect(control.dismissNotice).toHaveBeenCalledTimes(1);
  });

  it("uses the copy package's overrides", () => {
    draw({}, { "page.recall.title": "Indexus" });

    expect(screen.getByRole("heading", { name: "Indexus" })).toBeTruthy();
  });
});

describe("recall evidence the engine reported", () => {
  it("draws the engine's progress and ETA while a build runs, and refreshes only on request", async () => {
    const { control } = draw({
      read: {
        kind: "ready",
        status: status({
          build: build({
            phase: "running",
            processedChunks: 4,
            totalChunks: 10,
            progress: 0.4,
            etaMs: 1200,
          }),
        }),
      },
    });

    expect(screen.getByTestId("recall-build-percent").textContent).toBe("40%");
    expect(screen.getByTestId("recall-build-eta").textContent).toContain("1 s");
    // The panel promises no polling: the sentence names the read the numbers
    // came from and the control is the only update path.
    expect(screen.getByTestId("recall-build-refresh-hint").textContent).toContain("does not poll");

    await userEvent.click(screen.getByTestId("recall-refresh"));

    expect(control.refresh).toHaveBeenCalledTimes(1);
  });

  it("draws the calibration pass member by member", () => {
    draw({
      read: {
        kind: "ready",
        status: status({
          calibration: calibration({
            fingerprint: "cpu:fixture",
            queryLatencyP50Ms: 12,
            batchThroughputPerS: 240,
            gpuReason: "no device",
          }),
        }),
      },
    });

    const block = screen.getByTestId("recall-calibration");

    expect(block.textContent).toContain("cpu:fixture");
    expect(block.textContent).toContain("12 ms");
    expect(block.textContent).toContain("240/s");
    expect(block.textContent).toContain("no device");
  });

  it("says the engine reported no calibration instead of drawing empty measurements", () => {
    draw({ read: { kind: "ready", status: status({ calibration: null }) } });

    expect(screen.getByTestId("recall-calibration-none").textContent).toContain(
      "reports no calibration pass",
    );
    expect(screen.queryByTestId("recall-calibration")).toBeNull();
    expect(screen.queryByTestId("recall-device")).not.toBeNull();
  });

  it("draws a calibration member the engine omitted as not reported, never as zero", () => {
    draw({
      read: {
        kind: "ready",
        status: status({
          calibration: calibration({
            queryLatencyP50Ms: null,
            queryLatencyP90Ms: null,
            batchThroughputPerS: null,
            threads: null,
            gpuRole: null,
            gpuReason: null,
          }),
        }),
      },
    });

    const block = screen.getByTestId("recall-calibration");

    expect(block.textContent).toContain("Not reported");
    expect(block.textContent).not.toContain("0 ms");
    expect(block.textContent).not.toContain("0/s");
  });

  it("draws the configured device and marks an omitted member as not reported", () => {
    draw({
      read: {
        kind: "ready",
        status: status({ device: device({ gpu: "off", threads: null, quantization: "float32" }) }),
      },
    });

    const block = screen.getByTestId("recall-device");

    expect(block.textContent).toContain("off");
    expect(block.textContent).toContain("float32");
    expect(block.textContent).toContain("Not reported");
  });

  it("draws egress as the engine's configured fact, both ways", () => {
    const { view } = draw({ read: { kind: "ready", status: status({ egress: true }) } });

    expect(screen.getByTestId("recall-egress").getAttribute("data-egress")).toBe("leaves");
    expect(screen.getByTestId("recall-egress").textContent).toContain("leaves this machine");

    view.rerender(
      <RecallIndexPanel
        scope={scope()}
        controller={controller({ read: { kind: "ready", status: status({ egress: false }) } })}
      />,
    );

    expect(screen.getByTestId("recall-egress").getAttribute("data-egress")).toBe("stays");
    expect(screen.getByTestId("recall-egress").textContent).toContain("stays on this machine");
  });
});
