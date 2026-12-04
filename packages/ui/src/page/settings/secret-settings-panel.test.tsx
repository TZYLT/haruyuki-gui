// @vitest-environment jsdom
/**
 * The agent-secrets section, as a reader meets it.
 *
 * Besides the four states, this file pins two rules.
 *
 * **The secret rule.** The value a reader types is handed to the host once, the
 * field is cleared in the same act, and the value never appears anywhere in the
 * drawn tree afterwards -- not in a list row, not in a notice, not in a failure
 * detail. The assertion checks the whole body text, because "the field is
 * masked" is not the property being claimed; "the value is gone" is.
 *
 * **The late-answer rule.** Every read in this file is a deferred promise: the
 * test asserts the loading state is on screen *before* the answer exists, then
 * resolves it and asserts the answer is drawn. A stub that resolves in the same
 * tick would pass while the surface showed nothing, which is the defect this
 * suite exists to catch. One case runs the whole thing under `StrictMode`, whose
 * double effect invocation is what a real shell does in development, and one case
 * switches the agent while a read is out and asserts the late answer is dropped
 * rather than drawn under the new agent.
 *
 * The fake host behaves like the engine rather than like a stub that always says
 * yes: the apply mutates the store and the list read answers from that store, so
 * the re-read this surface demands is a real second call and the confirmed state
 * is only reached when the two agree.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { SettingsFailure, Settled } from "../settings-main/contract.js";
import { SecretSettingsPanel } from "./secret-settings-panel.js";
import type { SecretKeyRow, SecretSettingsActions } from "./secret-settings-state.js";

/** The value no drawn tree may contain after the save. */
const SENTINEL = "sk-sentinel-value-must-not-render";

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

/** One successful read answer. */
function rows(keys: readonly string[]): Settled<readonly SecretKeyRow[]> {
  return { ok: true, value: keys.map((key) => ({ key })) };
}

/** A fake host whose list reads answer from the store the apply changes. */
interface FakeSecrets {
  readonly actions: SecretSettingsActions;
  readonly readSecrets: ReturnType<typeof vi.fn>;
  readonly applySecrets: ReturnType<typeof vi.fn>;
  readonly store: Set<string>;
}

/**
 * Build the fake host.
 *
 * Reads answer from the store, so an apply followed by a read is a real second
 * call that agrees only when the store changed.
 *
 * @param initial keys the agent already stores
 * @returns the actions, their spies and the mutable store
 */
function fakeSecrets(initial: readonly string[] = []): FakeSecrets {
  const store = new Set(initial);
  const readSecrets = vi.fn(async (): Promise<Settled<readonly SecretKeyRow[]>> => ({
    ok: true,
    value: [...store].sort().map((key) => ({ key })),
  }));
  const applySecrets = vi.fn(
    async (batch: {
      readonly agentId: string;
      readonly set: Readonly<Record<string, string>>;
      readonly unset: readonly string[];
    }): Promise<Settled<readonly string[]>> => {
      for (const key of Object.keys(batch.set)) store.add(key);
      for (const key of batch.unset) store.delete(key);
      return { ok: true, value: [...store].sort() };
    },
  );

  return { actions: { readSecrets, applySecrets }, readSecrets, applySecrets, store };
}

/**
 * Draw the panel.
 *
 * @param agentId the selected agent
 * @param fake the host
 * @param strict whether to draw under `StrictMode`
 * @returns the render result
 */
function draw(agentId: string, fake: FakeSecrets, strict = false) {
  const panel = <SecretSettingsPanel agentId={agentId} actions={fake.actions} />;

  return render(strict ? <StrictMode>{panel}</StrictMode> : panel);
}

/**
 * Type one key and value and press save.
 *
 * @param user the user-event session
 * @param name the key name
 * @param value the value
 * @returns once the press happened
 */
async function saveOne(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  value: string,
): Promise<void> {
  await user.type(screen.getByLabelText("Key name"), name);
  await user.type(screen.getByLabelText("Value"), value);
  await user.click(screen.getByTestId("secret-submit"));
}

describe("secret settings panel", () => {
  it("asks for an agent instead of reading without one", async () => {
    const fake = fakeSecrets();

    draw("", fake);

    expect(await screen.findByTestId("secret-no-agent")).toBeDefined();
    expect(screen.queryByTestId("secret-list")).toBeNull();
    expect(fake.readSecrets).not.toHaveBeenCalled();
  });

  it("draws the loading state first and the key names when the read answers", async () => {
    const read = deferred<Settled<readonly SecretKeyRow[]>>();
    const fake = fakeSecrets();
    fake.readSecrets.mockReturnValueOnce(read.promise);

    draw("agent-a", fake);

    expect(await screen.findByText("Reading the secret key names…")).toBeDefined();
    expect(screen.queryByTestId("secret-list")).toBeNull();

    read.resolve(rows(["ALPHA", "BETA"]));

    expect(await screen.findByTestId("secret-list")).toBeDefined();
    expect(screen.getAllByTestId("secret-row").map((row) => row.dataset.secretKey)).toEqual([
      "ALPHA",
      "BETA",
    ]);
    expect(screen.getByText("ALPHA")).toBeDefined();
  });

  it("draws the list under StrictMode's double effect rather than dropping the answer", async () => {
    const read = deferred<Settled<readonly SecretKeyRow[]>>();
    const fake = fakeSecrets();
    fake.readSecrets.mockReturnValueOnce(read.promise);

    draw("agent-a", fake, true);

    expect(await screen.findByText("Reading the secret key names…")).toBeDefined();
    read.resolve(rows(["ALPHA"]));

    expect(await screen.findByTestId("secret-list")).toBeDefined();
    expect(fake.readSecrets).toHaveBeenCalledTimes(1);
  });

  it("reads again after a failed read when the reader asks", async () => {
    const user = userEvent.setup();
    const failure: SettingsFailure = { phase: "read", detail: "offline" };
    const first = deferred<Settled<readonly SecretKeyRow[]>>();
    const second = deferred<Settled<readonly SecretKeyRow[]>>();
    const readSecrets = vi
      .fn<() => Promise<Settled<readonly SecretKeyRow[]>>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const applySecrets = vi.fn(async () => ({ ok: true as const, value: [] }));

    render(<SecretSettingsPanel agentId="agent-a" actions={{ readSecrets, applySecrets }} />);

    first.resolve({ ok: false, failure });

    expect(await screen.findByTestId("secret-read-failed")).toBeDefined();
    await user.click(screen.getByTestId("secret-retry"));

    second.resolve(rows(["ALPHA"]));

    expect(await screen.findByTestId("secret-list")).toBeDefined();
    expect(readSecrets).toHaveBeenCalledTimes(2);
  });

  it("sends one batch and clears the typed value in the same act", async () => {
    const user = userEvent.setup();
    const fake = fakeSecrets();

    draw("agent-a", fake);
    await screen.findByTestId("secret-empty");
    await saveOne(user, "TOKEN", SENTINEL);

    await waitFor(() => {
      expect(screen.getByTestId("secret-notice").dataset.notice).toBe("confirmed");
    });

    expect(fake.applySecrets).toHaveBeenCalledWith({
      agentId: "agent-a",
      set: { TOKEN: SENTINEL },
      unset: [],
    });
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("");
    expect(screen.queryByDisplayValue(SENTINEL)).toBeNull();
    expect(document.body.textContent ?? "").not.toContain(SENTINEL);
    expect(screen.getAllByTestId("secret-row").map((row) => row.dataset.secretKey)).toEqual([
      "TOKEN",
    ]);
  });

  it("keeps the list unchanged while the save is unconfirmed", async () => {
    const user = userEvent.setup();
    const read = deferred<Settled<readonly SecretKeyRow[]>>();
    const verify = deferred<Settled<readonly SecretKeyRow[]>>();
    const fake = fakeSecrets();
    fake.readSecrets.mockReturnValueOnce(read.promise).mockReturnValueOnce(verify.promise);

    draw("agent-a", fake);
    read.resolve(rows([]));
    await screen.findByTestId("secret-empty");
    await saveOne(user, "TOKEN", SENTINEL);

    // The write was accepted; the list still shows what the last read proved.
    await waitFor(() => {
      expect(fake.applySecrets).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("secret-row")).toBeNull();

    verify.resolve(rows([]));

    await waitFor(() => {
      expect(screen.getByTestId("secret-notice").dataset.notice).toBe("unconfirmed");
    });
    expect(screen.getByTestId("secret-mismatch").textContent).toContain("TOKEN");
    expect(document.body.textContent ?? "").not.toContain(SENTINEL);
  });

  it("removes one key only after the re-read confirms it gone", async () => {
    const user = userEvent.setup();
    const read = deferred<Settled<readonly SecretKeyRow[]>>();
    const verify = deferred<Settled<readonly SecretKeyRow[]>>();
    const fake = fakeSecrets();
    fake.readSecrets.mockReturnValueOnce(read.promise).mockReturnValueOnce(verify.promise);

    draw("agent-a", fake);
    read.resolve(rows(["TOKEN"]));
    await screen.findByTestId("secret-list");

    await user.click(screen.getByTestId("secret-remove"));

    expect(fake.applySecrets).toHaveBeenCalledWith({
      agentId: "agent-a",
      set: {},
      unset: ["TOKEN"],
    });
    // The row is still drawn: the read that proves it gone has not answered.
    expect(screen.getByTestId("secret-row").dataset.secretKey).toBe("TOKEN");

    verify.resolve(rows([]));

    await waitFor(() => {
      expect(screen.getByTestId("secret-empty")).toBeDefined();
    });
  });

  it("clears the value and reports the failure when the host refuses the save", async () => {
    const user = userEvent.setup();
    const fake = fakeSecrets();
    const failure: SettingsFailure = { phase: "save", detail: "not allowed" };

    fake.applySecrets.mockResolvedValueOnce({ ok: false, failure });

    draw("agent-a", fake);
    await screen.findByTestId("secret-empty");
    await saveOne(user, "TOKEN", SENTINEL);

    await waitFor(() => {
      expect(screen.getByTestId("secret-notice").dataset.notice).toBe("failed");
    });

    expect(screen.getByTestId("secret-failure-detail").textContent).toContain("not allowed");
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("");
    expect(document.body.textContent ?? "").not.toContain(SENTINEL);
  });

  it("refuses to start a save before the list is known", async () => {
    const read = deferred<Settled<readonly SecretKeyRow[]>>();
    const fake = fakeSecrets();
    fake.readSecrets.mockReturnValueOnce(read.promise);

    draw("agent-a", fake);

    expect((screen.getByTestId("secret-submit") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Key name") as HTMLInputElement).disabled).toBe(true);

    read.resolve(rows([]));
    await screen.findByTestId("secret-empty");

    expect((screen.getByLabelText("Key name") as HTMLInputElement).disabled).toBe(false);
  });

  it("drops a read that answers for the agent shown before", async () => {
    const first = deferred<Settled<readonly SecretKeyRow[]>>();
    const second = deferred<Settled<readonly SecretKeyRow[]>>();
    const readSecrets = vi
      .fn<(agentId: string) => Promise<Settled<readonly SecretKeyRow[]>>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const applySecrets = vi.fn(async () => ({ ok: true as const, value: [] }));
    const actions: SecretSettingsActions = { readSecrets, applySecrets };
    const { rerender } = render(<SecretSettingsPanel agentId="agent-a" actions={actions} />);

    rerender(<SecretSettingsPanel agentId="agent-b" actions={actions} />);

    // The old agent's answer arrives after the switch; it must not be drawn.
    first.resolve(rows(["FROM-A"]));
    await waitFor(() => {
      expect(readSecrets).toHaveBeenCalledTimes(2);
    });

    expect(screen.queryByText("FROM-A")).toBeNull();

    second.resolve(rows(["FROM-B"]));

    expect(await screen.findByTestId("secret-list")).toBeDefined();
    expect(screen.getByText("FROM-B")).toBeDefined();
    expect(screen.queryByText("FROM-A")).toBeNull();
  });

  it("keeps a remove control out of reach while a save is in flight", async () => {
    const user = userEvent.setup();
    const read = deferred<Settled<readonly SecretKeyRow[]>>();
    const apply = deferred<Settled<readonly string[]>>();
    const fake = fakeSecrets();
    fake.readSecrets.mockReturnValueOnce(read.promise);
    fake.applySecrets.mockReturnValueOnce(apply.promise);

    draw("agent-a", fake);
    read.resolve(rows(["TOKEN"]));
    await screen.findByTestId("secret-list");
    await user.click(screen.getByTestId("secret-remove"));

    await waitFor(() => {
      expect((screen.getByTestId("secret-remove") as HTMLButtonElement).disabled).toBe(true);
    });

    apply.resolve({ ok: true, value: [] });
    await waitFor(() => {
      expect(screen.getByTestId("secret-empty")).toBeDefined();
    });
  });
});
