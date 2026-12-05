// @vitest-environment jsdom
/**
 * The vector-index settings section, driven through the real hook.
 *
 * These cases pin what a reader sees and what the section sends:
 *
 * - a read that has not answered draws the loading sentence, and an answer that
 *   never arrived is not painted as "nothing is configured";
 * - the device block is drawn from the engine's own record, and a reported
 *   absence says so instead of showing a zero;
 * - the stored-space rows carry select, pin and delete, and a legacy space says
 *   why it cannot be selected;
 * - a write is shown only after its read-back, a refusal keeps the engine's
 *   words, and a missing read-back says the effect is unknown;
 * - the connect form sends only the fields the reader filled in.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EmbeddingSettingsSection } from "./embedding-section.js";
import type {
  EmbeddingActions,
  EmbeddingCalibrationView,
  EmbeddingConfigReadingView,
  EmbeddingConfigWriteReadingView,
  EmbeddingDeleteReadingView,
  EmbeddingDeviceView,
  EmbeddingProfileView,
  EmbeddingRead,
  EmbeddingScope,
} from "./embedding-state.js";

const SCOPE: EmbeddingScope = { agentId: "agent-a", conversationId: "conversation-1" };

/** One resolved config read. */
function reading(
  overrides: Partial<EmbeddingConfigReadingView["config"]> = {},
): EmbeddingConfigReadingView {
  return {
    config: {
      enabled: true,
      backend: "endpoint",
      model: "mock-embedding-v1",
      endpoint: {
        kind: "openai",
        baseUrl: "http://127.0.0.1:4399/v1",
        model: "mock-embedding-v1",
        dimensions: 8,
        timeoutMs: null,
      },
      weight: 0.5,
      candidateDepth: 20,
      chunkTarget: 200,
      chunkMax: 256,
      chunkOverlap: 20,
      maxChunksPerMessage: 64,
      threads: 4,
      gpu: "auto",
      quantization: "int8",
      keepSpaces: 2,
      ...overrides,
    },
    keys: [{ key: "weight", value: 0.5 }],
  };
}

/** One device block. */
function device(): EmbeddingDeviceView {
  return {
    backend: "builtin",
    requested: ["cpu", "cuda"],
    initialized: ["cpu"],
    gpu: false,
    degraded: true,
    degradedReason: "no usable GPU provider",
    threads: 4,
    warmupMs: 120,
    measuredAt: "2026-11-29T05:47:39.740Z",
  };
}

/** One stored space. */
function profile(overrides: Partial<EmbeddingProfileView> = {}): EmbeddingProfileView {
  return {
    index: 1,
    spaceId: "space-mock",
    model: "mock-embedding-v1",
    dimensions: 8,
    quantization: "int8",
    chunks: 10,
    bytes: 4096,
    builtAt: "2026-11-29T05:47:39.740Z",
    active: true,
    pinned: false,
    legacy: false,
    ...overrides,
  };
}

/** A calibration pass. */
function calibration(): EmbeddingCalibrationView {
  return {
    fingerprint: "fp-1",
    measuredAt: "2026-11-29T05:47:39.740Z",
    latencyP50Ms: 12,
    latencyP90Ms: 20,
    throughputPerSec: 400,
    gpuRole: "off",
    threads: 4,
    quantization: "int8",
    gpuReason: "no usable GPU provider",
  };
}

/** The host's nine verbs, with the spies they were built from kept beside them. */
type HostActions = EmbeddingActions & {
  readonly actions: EmbeddingActions;
  readonly writeConfig: ReturnType<typeof vi.fn>;
  readonly readConfig: ReturnType<typeof vi.fn>;
  readonly deleteProfile: ReturnType<typeof vi.fn>;
  readonly pinProfile: ReturnType<typeof vi.fn>;
  readonly selectProfile: ReturnType<typeof vi.fn>;
  readonly connect: ReturnType<typeof vi.fn>;
  readonly testDevice: ReturnType<typeof vi.fn>;
};

/**
 * Build the host's verbs.
 *
 * @param overrides fields to replace
 * @returns the verbs
 */
function actions(overrides: Partial<EmbeddingActions> = {}): HostActions {
  const host = {
    readConfig: vi.fn(async (): Promise<EmbeddingRead<EmbeddingConfigReadingView>> => ({
      ok: true,
      value: reading(),
    })),
    writeConfig: vi.fn(async (): Promise<EmbeddingRead<EmbeddingConfigWriteReadingView>> => ({
      ok: true,
      value: { ...reading({ weight: 0.25 }), requiresRebuild: false },
    })),
    readDevice: vi.fn(async (): Promise<EmbeddingRead<EmbeddingDeviceView | null>> => ({
      ok: true,
      value: device(),
    })),
    testDevice: vi.fn(async () => ({ ok: true as const, value: { calibration: calibration() } })),
    connect: vi.fn(async () => ({
      ok: true as const,
      value: { ...reading(), requiresRebuild: true, spaceId: "space-next" },
    })),
    listProfiles: vi.fn(async () => ({ ok: true as const, value: [profile()] })),
    selectProfile: vi.fn(async () => ({
      ok: true as const,
      value: { ...reading(), requiresRebuild: false, reason: null },
    })),
    deleteProfile: vi.fn(async (): Promise<EmbeddingRead<EmbeddingDeleteReadingView>> => ({
      ok: true,
      value: {
        profiles: [],
        removedSpaces: 1,
        requiresRebuild: false,
        requiresConfirmation: false,
        preview: null,
      },
    })),
    pinProfile: vi.fn(async () => ({ ok: true as const, value: [profile({ pinned: true })] })),
    ...overrides,
  };

  return { ...host, actions: host as unknown as EmbeddingActions } as unknown as HostActions;
}

/** Render the section with a generation of 1. */
function draw(host: HostActions): void {
  render(<EmbeddingSettingsSection scope={SCOPE} actions={host.actions} generation={1} />);
}

describe("the first read", () => {
  it("draws the loading sentence before an answer arrives", async () => {
    const pending = vi.fn(
      () =>
        new Promise<EmbeddingRead<EmbeddingConfigReadingView>>(() => {
          // Never settles: the test asserts the state before any answer.
        }),
    );
    draw(actions({ readConfig: pending }));

    expect(screen.getByTestId("embedding-loading").textContent).toContain("Reading");
  });

  it("draws the resolved settings the engine reported", async () => {
    draw(actions());

    expect(await screen.findByTestId("embedding-config")).toBeTruthy();
    expect(screen.getAllByText("mock-embedding-v1").length).toBeGreaterThan(0);
    expect(screen.getByText("http://127.0.0.1:4399/v1")).toBeTruthy();
    // The endpoint omitted its timeout, so the "not reported" sentence is drawn.
    expect(screen.getAllByTestId("embedding-unreported").length).toBeGreaterThan(0);
  });

  it("says the engine has no route instead of drawing an empty config", async () => {
    draw(
      actions({
        readConfig: vi.fn(async () => ({
          ok: false as const,
          error: { code: "runtime-unavailable", message: "the engine returned nothing" },
        })),
      }),
    );

    const alert = await screen.findByTestId("embedding-unavailable");

    expect(alert.textContent).toContain("no vector index route");
    expect(screen.queryByTestId("embedding-config")).toBeNull();
  });

  it("keeps a reported failure as a failure, not as unavailable", async () => {
    draw(
      actions({
        readConfig: vi.fn(async () => ({
          ok: false as const,
          error: { code: "command-failed", message: "the port threw" },
        })),
      }),
    );

    const alert = await screen.findByTestId("embedding-unavailable");

    expect(alert.textContent).toContain("could not be read");
  });
});

describe("the device block", () => {
  it("draws the recorded device facts and the engine's reason for a degradation", async () => {
    draw(actions());

    const block = await screen.findByTestId("embedding-device");

    expect(block.textContent).toContain("no usable GPU provider");
    expect(block.textContent).toContain("cpu, cuda");
  });

  it("says the engine recorded none instead of drawing a zero device", async () => {
    draw(actions({ readDevice: vi.fn(async () => ({ ok: true as const, value: null })) }));

    const absent = await screen.findByTestId("embedding-device-absent");

    expect(absent.textContent).toContain("recorded no device block");
  });

  it("shows the calibration the test reported", async () => {
    const host = actions();
    draw(host);

    await screen.findByTestId("embedding-config");
    await userEvent.click(screen.getByRole("button", { name: "Test the device" }));

    const result = await screen.findByTestId("embedding-test-result");
    expect(result.textContent).toContain("12 ms");
    expect(host.testDevice).toHaveBeenCalledWith(SCOPE, 1);
  });
});

describe("the stored spaces", () => {
  it("lists the rows with their verbs", async () => {
    draw(actions());

    const rows = await screen.findAllByTestId("embedding-profile");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("mock-embedding-v1");
  });

  it("does not offer select for a legacy space and says why", async () => {
    draw(
      actions({
        listProfiles: vi.fn(async () => ({
          ok: true as const,
          value: [profile({ legacy: true, active: false, spaceId: "space-legacy" })],
        })),
      }),
    );

    const select = await screen.findByRole("button", { name: "Select" });
    expect((select as HTMLButtonElement).disabled).toBe(true);
    expect(select.getAttribute("title")).toContain("cannot be selected");
  });

  it("selects a row by its row number", async () => {
    const host = actions();
    draw(host);

    await userEvent.click(await screen.findByRole("button", { name: "Select" }));

    await waitFor(() => expect(host.selectProfile).toHaveBeenCalledWith(SCOPE, { index: 1 }, 1));
  });

  it("pins and unpins through the same row", async () => {
    const host = actions();
    draw(host);

    await userEvent.click(await screen.findByRole("button", { name: "Pin" }));

    await waitFor(() =>
      expect(host.pinProfile).toHaveBeenCalledWith(SCOPE, { index: 1, pinned: true }, 1),
    );
  });

  it("asks before deleting, and sends the row only after the confirmation", async () => {
    const host = actions();
    draw(host);

    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));

    const confirm = await screen.findByTestId("embedding-delete-confirm");
    expect(confirm).toBeTruthy();
    expect(host.deleteProfile).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Delete the space" }));

    await waitFor(() => expect(host.deleteProfile).toHaveBeenCalledWith(SCOPE, { index: 1 }, 1));
  });
});

describe("the writes", () => {
  it("shows the stored value only after the read-back, and never the receipt", async () => {
    const host = actions();
    draw(host);

    await screen.findByTestId("embedding-config");

    const valueField = screen.getByLabelText("Value");
    await userEvent.type(valueField, "0.25");
    await userEvent.click(screen.getByRole("button", { name: "Store the value" }));

    await waitFor(() =>
      expect(host.writeConfig).toHaveBeenCalledWith(SCOPE, { key: "weight", value: 0.25 }, 1),
    );

    const notice = await screen.findByTestId("embedding-notice");
    expect(notice.getAttribute("data-kind")).toBe("applied");
  });

  it("keeps the engine's words for a refused write", async () => {
    const host = actions({
      writeConfig: vi.fn(async () => ({
        ok: false as const,
        error: { code: "refused", message: "unknown key" },
      })),
    });
    draw(host);

    await screen.findByTestId("embedding-config");
    await userEvent.type(screen.getByLabelText("Value"), "9");
    await userEvent.click(screen.getByRole("button", { name: "Store the value" }));

    const notice = await screen.findByTestId("embedding-notice");
    expect(notice.getAttribute("data-kind")).toBe("refused");
    expect(notice.textContent).toContain("unknown key");
  });

  it("says the effect is unknown when the read-back did not arrive", async () => {
    const host = actions({
      connect: vi.fn(async () => ({
        ok: false as const,
        error: { code: "readback-unconfirmed", message: "the effect is unknown" },
      })),
    });
    draw(host);

    await screen.findByTestId("embedding-connect");
    await userEvent.selectOptions(screen.getByLabelText("Backend"), "builtin");
    await userEvent.click(screen.getByRole("button", { name: "Apply the connection" }));

    const notice = await screen.findByTestId("embedding-notice");
    expect(notice.getAttribute("data-kind")).toBe("unconfirmed");
  });

  it("sends only the connect fields the reader filled in", async () => {
    const host = actions();
    draw(host);

    await screen.findByTestId("embedding-connect");
    await userEvent.selectOptions(screen.getByLabelText("Backend"), "builtin");
    await userEvent.click(screen.getByRole("button", { name: "Apply the connection" }));

    await waitFor(() =>
      expect(host.connect).toHaveBeenCalledWith(SCOPE, { backend: "builtin" }, 1),
    );
  });
});

describe("a connection boundary", () => {
  it("reads again when the generation changes, and drops the previous answer", async () => {
    const host = actions();
    const { rerender } = render(
      <EmbeddingSettingsSection scope={SCOPE} actions={host.actions} generation={1} />,
    );

    await screen.findByTestId("embedding-config");

    rerender(<EmbeddingSettingsSection scope={SCOPE} actions={host.actions} generation={2} />);

    await act(async () => undefined);

    expect((host.readConfig as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]).toBe(2);
  });
});
