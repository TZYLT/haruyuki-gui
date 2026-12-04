// @vitest-environment jsdom
/**
 * The compaction settings section, as a reader meets it.
 *
 * Besides the four states, this file pins three rules.
 *
 * **The save rule.** Pressing save does not move the drawn value. The fake host
 * behaves like the engine rather than like a stub that always says yes: the
 * write applies the patch to a store, reads it back and answers `confirmed` only
 * when the two agree. A case where the re-read disagrees asserts the form rolls
 * back to the stored value instead of showing the requested one.
 *
 * **The late-answer rule.** Every read in the loading case is a deferred
 * promise: the test asserts the loading state is on screen *before* the answer
 * exists, then resolves it and asserts the answer is drawn. One case runs the
 * whole thing under `StrictMode`, whose double effect invocation is what a real
 * shell does in development, and one case switches the agent while a read is out
 * and asserts the late answer is dropped rather than drawn under the new agent.
 *
 * **The local-refusal rule.** The engine stores an out-of-range rate verbatim,
 * so the panel refuses one before the host is called: the save control is
 * disabled and the host's write verb is never invoked.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

import { CompactionSettingsPanel } from "./compaction-settings-panel.js";
import type {
  CompactionScope,
  CompactionSettingsActions,
  CompactionSettingsValue,
  CompactionSettled,
  CompactionWriteOutcome,
  CompactionWriteRequest,
} from "./compaction-settings-state.js";

/** The connection the panel captured. */
const SCOPE: CompactionScope = { home: "home-one", generation: 4 };

/** A promise whose settlement the test controls. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/**
 * Build one deferred promise.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | null = null;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return {
    promise,
    resolve: (value: T) => {
      resolve?.(value);
    },
  };
}

/** One stored settings object, as the fake engine keeps it. */
interface StoredValue {
  mode: string | null;
  percent: number | null;
  prompt: string | null;
  clipChars: number | null;
}

/** The default stored object. */
const STORED: StoredValue = {
  mode: "sliding_window",
  percent: 30,
  prompt: "summarise the tail",
  clipChars: 4000,
};

/**
 * Project the fake store the way a host would.
 *
 * @param store the stored fields
 * @returns the surface-facing reading
 */
function valueOf(store: StoredValue): CompactionSettingsValue {
  return {
    mode: store.mode,
    modeSupported: store.mode === "sliding_window",
    percent: store.percent,
    prompt: store.prompt,
    clipChars: store.clipChars,
  };
}

/** A fake host whose write applies the patch and reads it back. */
interface FakeHost {
  readonly actions: CompactionSettingsActions;
  readonly readCompactionSettings: ReturnType<typeof vi.fn>;
  readonly writeCompactionSettings: ReturnType<typeof vi.fn>;
  readonly store: StoredValue;
}

/**
 * Build the fake host.
 *
 * Reads answer from the store, so a write followed by a read is a real second
 * call that agrees only when the store changed.
 *
 * @param initial the stored fields
 * @returns the actions, their spies and the mutable store
 */
function fakeHost(initial: StoredValue = { ...STORED }): FakeHost {
  const store: StoredValue = { ...initial };
  const readCompactionSettings = vi.fn(
    async (): Promise<CompactionSettled<CompactionSettingsValue>> => ({
      ok: true,
      value: valueOf(store),
    }),
  );
  const writeCompactionSettings = vi.fn(
    async (request: CompactionWriteRequest): Promise<CompactionSettled<CompactionWriteOutcome>> => {
      const mode = request.mode ?? null;
      const percent = request.percent ?? null;

      if (mode !== null) store.mode = mode;
      if (percent !== null) store.percent = percent;

      return {
        ok: true,
        value: {
          kind: "confirmed",
          value: valueOf(store),
          changed: { mode, percent },
        },
      };
    },
  );

  return {
    actions: { readCompactionSettings, writeCompactionSettings },
    readCompactionSettings,
    writeCompactionSettings,
    store,
  };
}

/**
 * Draw the panel.
 *
 * @param agentId the selected agent
 * @param fake the host
 * @param options draw switches
 * @returns the render result
 */
function draw(
  agentId: string,
  fake: FakeHost,
  options: { readonly strict?: boolean; readonly scope?: CompactionScope | null } = {},
) {
  const scope = options.scope === undefined ? SCOPE : options.scope;
  const panel = <CompactionSettingsPanel agentId={agentId} scope={scope} actions={fake.actions} />;

  return render(options.strict === true ? <StrictMode>{panel}</StrictMode> : panel);
}

/**
 * Replace the rate field's text.
 *
 * @param user the user-event session
 * @param value the text to type
 * @returns once the typing finished
 */
async function typeRate(user: ReturnType<typeof userEvent.setup>, value: string): Promise<void> {
  const input = screen.getByLabelText("Compression rate");

  await user.clear(input);
  await user.type(input, value);
}

/** The rate field's current text. */
function rateValue(): string {
  return (screen.getByLabelText("Compression rate") as HTMLInputElement).value;
}

/** The save control. */
function saveButton(): HTMLButtonElement {
  return screen.getByTestId("compaction-save") as HTMLButtonElement;
}

describe("compaction settings panel", () => {
  it("asks for an agent instead of reading without one", async () => {
    const fake = fakeHost();

    draw("", fake);

    expect(await screen.findByTestId("compaction-no-target")).toBeDefined();
    expect(fake.readCompactionSettings).not.toHaveBeenCalled();
  });

  it("says no engine home is bound instead of reading with no scope", async () => {
    const fake = fakeHost();

    draw("agent-a", fake, { scope: null });

    expect(await screen.findByTestId("compaction-no-target")).toBeDefined();
    expect(
      screen.queryByText("Choose an agent to see how its compactions are configured."),
    ).toBeNull();
    expect(fake.readCompactionSettings).not.toHaveBeenCalled();
  });

  it("draws the loading state first and the settings when the read answers", async () => {
    const read = deferred<CompactionSettled<CompactionSettingsValue>>();
    const fake = fakeHost();

    fake.readCompactionSettings.mockReturnValueOnce(read.promise);

    draw("agent-a", fake);

    expect(await screen.findByText("Reading the compaction settings…")).toBeDefined();
    expect(screen.queryByTestId("compaction-percent-input")).toBeNull();

    read.resolve({ ok: true, value: valueOf(STORED) });

    expect(await screen.findByTestId("compaction-percent-input")).toBeDefined();
    expect((screen.getByTestId("compaction-mode-radio") as HTMLInputElement).checked).toBe(true);
    expect(rateValue()).toBe("30");
    expect(screen.getByTestId("compaction-prompt").textContent).toContain("summarise the tail");
    expect(screen.getByTestId("compaction-clip-chars").textContent).toBe("4000");
    expect(fake.readCompactionSettings).toHaveBeenCalledWith({
      agentId: "agent-a",
      scope: SCOPE,
    });
  });

  it("draws the settings under StrictMode's double effect rather than re-reading", async () => {
    const read = deferred<CompactionSettled<CompactionSettingsValue>>();
    const fake = fakeHost();

    fake.readCompactionSettings.mockReturnValueOnce(read.promise);

    draw("agent-a", fake, { strict: true });

    expect(await screen.findByText("Reading the compaction settings…")).toBeDefined();
    read.resolve({ ok: true, value: valueOf(STORED) });

    expect(await screen.findByTestId("compaction-percent-input")).toBeDefined();
    expect(fake.readCompactionSettings).toHaveBeenCalledTimes(1);
  });

  it("reads again after a failed read when the reader asks", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    fake.readCompactionSettings.mockResolvedValueOnce({
      ok: false,
      failure: { phase: "read", code: "NOT_CONNECTED", detail: "offline" },
    });

    draw("agent-a", fake);

    expect(
      await screen.findByText("The engine is not connected, so nothing was read or saved."),
    ).toBeDefined();

    await user.click(screen.getByTestId("compaction-retry"));

    expect(await screen.findByTestId("compaction-percent-input")).toBeDefined();
    expect(fake.readCompactionSettings).toHaveBeenCalledTimes(2);
  });

  it("refuses a rate that is not a whole number before calling the host", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "3.5");

    expect(screen.getByTestId("compaction-percent-error").textContent).toContain(
      "Enter a whole number.",
    );
    expect(saveButton().disabled).toBe(true);

    await user.click(saveButton());

    expect(fake.writeCompactionSettings).not.toHaveBeenCalled();
  });

  it("refuses a rate outside 1..100 before calling the host", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "101");

    expect(screen.getByTestId("compaction-percent-error").textContent).toContain(
      "Enter a percent between 1 and 100.",
    );
    expect(saveButton().disabled).toBe(true);

    await user.click(saveButton());

    expect(fake.writeCompactionSettings).not.toHaveBeenCalled();
  });

  it("saves the changed rate only after the host confirms it", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("confirmed");
    });

    const request = fake.writeCompactionSettings.mock.calls[0]?.[0] as
      CompactionWriteRequest | undefined;

    expect(request).toEqual({ agentId: "agent-a", scope: SCOPE, percent: 55 });
    expect(Object.keys(request ?? {}).sort()).toEqual(["agentId", "percent", "scope"]);
    expect(rateValue()).toBe("55");
    expect(fake.store.percent).toBe(55);
  });

  it("sends the supported mode when the stored mode is one this backend cannot run", async () => {
    const user = userEvent.setup();
    const fake = fakeHost({ ...STORED, mode: "all" });

    draw("agent-a", fake);

    expect(await screen.findByTestId("compaction-mode-unavailable")).toBeDefined();
    expect(screen.getByTestId("compaction-mode-unavailable").textContent).toContain("all");
    expect((screen.getByTestId("compaction-mode-radio") as HTMLInputElement).checked).toBe(false);

    await user.click(screen.getByTestId("compaction-mode-radio"));
    await user.click(saveButton());

    await waitFor(() => {
      expect(fake.writeCompactionSettings).toHaveBeenCalledTimes(1);
    });

    expect(fake.writeCompactionSettings.mock.calls[0]?.[0]).toEqual({
      agentId: "agent-a",
      scope: SCOPE,
      mode: "sliding_window",
    });
    expect(fake.store.mode).toBe("sliding_window");
  });

  it("rolls the form back when the read-back does not agree", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    fake.writeCompactionSettings.mockResolvedValueOnce({
      ok: true,
      value: {
        kind: "unconfirmed",
        value: valueOf(STORED),
        changed: { mode: null, percent: 55 },
        mismatched: ["percent"],
      },
    });

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("unconfirmed");
    });

    expect(screen.getByTestId("compaction-mismatch").textContent).toContain("Compression rate");
    expect(rateValue()).toBe("30");
    expect(fake.store.percent).toBe(30);
  });

  it("rolls the form back and names the save failure when the host refuses", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    fake.writeCompactionSettings.mockResolvedValueOnce({
      ok: false,
      failure: { phase: "save", code: "REFUSED", detail: "not allowed" },
    });

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("failed");
    });

    expect(screen.getByTestId("compaction-failure-detail").textContent).toContain("not allowed");
    expect(rateValue()).toBe("30");
  });

  it("says the engine is not connected when the save never travelled", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    fake.writeCompactionSettings.mockResolvedValueOnce({
      ok: false,
      failure: { phase: "save", code: "NOT_CONNECTED", detail: null },
    });

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("failed");
    });

    expect(screen.getByTestId("compaction-notice").textContent).toContain(
      "The engine is not connected, so nothing was read or saved.",
    );
    expect(screen.queryByTestId("compaction-failure-detail")).toBeNull();
  });

  it("says the target moved and rolls back when the save's fence fails", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    fake.writeCompactionSettings.mockResolvedValueOnce({
      ok: false,
      failure: { phase: "effect", code: "STALE", detail: null },
    });

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("failed");
    });

    expect(screen.getByTestId("compaction-notice").textContent).toContain(
      "The agent or engine home changed. Read the settings again.",
    );
    expect(rateValue()).toBe("30");
  });

  it("says the change was not confirmed when the re-read never arrived", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    fake.writeCompactionSettings.mockResolvedValueOnce({
      ok: true,
      value: {
        kind: "unconfirmed",
        value: null,
        changed: { mode: null, percent: 55 },
        mismatched: [],
      },
    });

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("unconfirmed");
    });

    expect(screen.getByTestId("compaction-notice").textContent).toContain(
      "The change was sent, but the read-back did not arrive",
    );
    expect(screen.queryByTestId("compaction-mismatch")).toBeNull();
    expect(rateValue()).toBe("30");
  });

  it("keeps the controls out of reach while the save travels", async () => {
    const user = userEvent.setup();
    const write = deferred<CompactionSettled<CompactionWriteOutcome>>();
    const fake = fakeHost();

    fake.writeCompactionSettings.mockReturnValueOnce(write.promise);

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(saveButton());

    expect(saveButton().disabled).toBe(true);
    expect(saveButton().dataset.loading).toBe("true");
    expect((screen.getByLabelText("Compression rate") as HTMLInputElement).disabled).toBe(true);

    write.resolve({
      ok: true,
      value: {
        kind: "confirmed",
        value: { ...valueOf(STORED), percent: 55 },
        changed: { mode: null, percent: 55 },
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId("compaction-notice").dataset.notice).toBe("confirmed");
    });
    expect(rateValue()).toBe("55");
    expect(saveButton().disabled).toBe(true);
  });

  it("drops a read that answers for the agent shown before", async () => {
    const first = deferred<CompactionSettled<CompactionSettingsValue>>();
    const fake = fakeHost();

    fake.readCompactionSettings.mockReturnValueOnce(first.promise);

    const { rerender } = draw("agent-a", fake);

    expect(await screen.findByText("Reading the compaction settings…")).toBeDefined();

    fake.store.percent = 70;
    rerender(<CompactionSettingsPanel agentId="agent-b" scope={SCOPE} actions={fake.actions} />);

    expect(await screen.findByDisplayValue("70")).toBeDefined();

    first.resolve({ ok: true, value: { ...valueOf(STORED), percent: 10 } });

    expect(screen.queryByDisplayValue("10")).toBeNull();
    expect(rateValue()).toBe("70");
    expect(fake.readCompactionSettings).toHaveBeenCalledTimes(2);
  });

  it("discards an edit instead of saving it", async () => {
    const user = userEvent.setup();
    const fake = fakeHost();

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");
    await typeRate(user, "55");
    await user.click(screen.getByTestId("compaction-cancel"));

    expect(rateValue()).toBe("30");
    expect(saveButton().disabled).toBe(true);
    expect(fake.writeCompactionSettings).not.toHaveBeenCalled();
  });

  it("draws the prompt and the clip length as stored values, not as editors", async () => {
    const fake = fakeHost();

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");

    expect(screen.getByTestId("compaction-prompt").tagName).toBe("P");
    expect(screen.getByTestId("compaction-clip-chars").tagName).toBe("P");
    expect(screen.queryByLabelText("Summarization prompt")).toBeNull();

    expect(screen.getByText(/This panel edits the mode and the rate only/)).toBeDefined();
  });

  it("draws a dash-free not-set word when the agent stores no prompt", async () => {
    const fake = fakeHost({ ...STORED, prompt: null, clipChars: null, percent: null });

    draw("agent-a", fake);
    await screen.findByTestId("compaction-percent-input");

    expect(screen.getByTestId("compaction-prompt").textContent).toBe("Not set");
    expect(screen.getByTestId("compaction-clip-chars").textContent).toBe("Not set");
    expect(rateValue()).toBe("");
  });
});
