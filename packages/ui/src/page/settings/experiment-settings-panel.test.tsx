// @vitest-environment jsdom
/**
 * The experiments section, as a reader meets it.
 *
 * Every read here is a deferred promise, so the loading state is asserted before
 * the answer exists and the answer is asserted after it is resolved: a stub that
 * resolves in the same tick would pass while the surface showed nothing. One case
 * runs under `StrictMode`, whose double effect invocation is what a development
 * shell does, and one case switches the device context while a read is out and
 * asserts the late answer is dropped.
 *
 * The write cases pin the protocol rather than the click: the switch does not
 * move on the press, an accepted reply is followed by a fresh read, and only a
 * read that agrees moves the switch and says it was saved. The case where the
 * re-read still reports the old value is the environment-variable situation: the
 * reply looked fine and the switch must not claim it moved.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { SettingsFailure, Settled } from "../settings-main/contract.js";
import { ExperimentSettingsPanel } from "./experiment-settings-panel.js";
import type {
  ExperimentRow,
  ExperimentSettingsActions,
  ExperimentSource,
} from "./experiment-settings-state.js";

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

/**
 * One experiment row.
 *
 * @param id the experiment id
 * @param enabled the state the read reports
 * @param source where the read says the state came from
 * @param envVar the environment variable the read names
 * @returns the row
 */
function row(
  id: string,
  enabled: boolean,
  source: ExperimentSource = "override",
  envVar: string | null = null,
): ExperimentRow {
  return { id, label: `${id} feature`, description: `${id} description`, envVar, enabled, source };
}

/** One successful read answer. */
function ok(rows: readonly ExperimentRow[]): Settled<readonly ExperimentRow[]> {
  return { ok: true, value: rows };
}

/**
 * Draw the panel.
 *
 * @param scopeKey the host's device-context identity
 * @param actions the host verbs
 * @param strict whether to draw under `StrictMode`
 * @returns the render result
 */
function draw(scopeKey: string, actions: ExperimentSettingsActions, strict = false) {
  const panel = <ExperimentSettingsPanel scopeKey={scopeKey} actions={actions} />;

  return render(strict ? <StrictMode>{panel}</StrictMode> : panel);
}

describe("experiment settings panel", () => {
  it("draws the loading state first and the switches when the read answers", async () => {
    const read = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi.fn().mockReturnValueOnce(read.promise);
    const setExperiment = vi.fn(async () => ok([]));

    draw("device-1", { readExperiments, setExperiment });

    expect(await screen.findByText("Reading the experiments…")).toBeDefined();
    expect(screen.queryByTestId("experiment-list")).toBeNull();

    read.resolve(
      ok([row("diffs", true, "env", "HARUYUKI_EXPERIMENT_DIFFS"), row("titles", false)]),
    );

    expect(await screen.findByTestId("experiment-list")).toBeDefined();
    expect(
      screen.getAllByTestId("experiment-row").map((item) => item.dataset.experimentId),
    ).toEqual(["diffs", "titles"]);
    expect(screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getAllByTestId("experiment-source")[0]?.textContent).toBe("From the environment");
    expect(screen.getByTestId("experiment-env").textContent).toContain("HARUYUKI_EXPERIMENT_DIFFS");
  });

  it("draws the switchboard under StrictMode's double effect", async () => {
    const read = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi.fn().mockReturnValueOnce(read.promise);
    const setExperiment = vi.fn(async () => ok([]));

    draw("device-1", { readExperiments, setExperiment }, true);

    expect(await screen.findByText("Reading the experiments…")).toBeDefined();
    read.resolve(ok([row("diffs", false)]));

    expect(await screen.findByTestId("experiment-list")).toBeDefined();
    expect(readExperiments).toHaveBeenCalledTimes(1);
  });

  it("reads again after a failed read when the reader asks", async () => {
    const user = userEvent.setup();
    const failure: SettingsFailure = { phase: "read", detail: "offline" };
    const first = deferred<Settled<readonly ExperimentRow[]>>();
    const second = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi
      .fn<() => Promise<Settled<readonly ExperimentRow[]>>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const setExperiment = vi.fn(async () => ok([]));

    draw("device-1", { readExperiments, setExperiment });
    first.resolve({ ok: false, failure });

    expect(await screen.findByTestId("experiment-read-failed")).toBeDefined();
    await user.click(screen.getByTestId("experiment-retry"));
    second.resolve(ok([row("diffs", false)]));

    expect(await screen.findByTestId("experiment-list")).toBeDefined();
    expect(readExperiments).toHaveBeenCalledTimes(2);
  });

  it("keeps the switch where the last read put it, then moves it when the re-read agrees", async () => {
    const user = userEvent.setup();
    const initial = deferred<Settled<readonly ExperimentRow[]>>();
    const verify = deferred<Settled<readonly ExperimentRow[]>>();
    const write = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi
      .fn<() => Promise<Settled<readonly ExperimentRow[]>>>()
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(verify.promise);
    const setExperiment = vi.fn().mockReturnValueOnce(write.promise);

    draw("device-1", { readExperiments, setExperiment });
    initial.resolve(ok([row("diffs", false)]));
    await screen.findByTestId("experiment-list");

    await user.click(screen.getByRole("switch", { name: "diffs feature" }));

    expect(setExperiment).toHaveBeenCalledWith({ id: "diffs", enabled: true });
    // The press alone changes nothing: the switch is still where the read put it.
    expect(screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.getByTestId("experiment-working")).toBeDefined();

    write.resolve(ok([row("diffs", true)]));
    await waitFor(() => {
      expect(readExperiments).toHaveBeenCalledTimes(2);
    });

    // The reply is a receipt; the switch waits for the verification read.
    expect(screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-checked")).toBe(
      "false",
    );

    verify.resolve(ok([row("diffs", true)]));

    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-checked"),
      ).toBe("true");
    });
    expect(screen.getByTestId("experiment-notice").dataset.notice).toBe("confirmed");
  });

  it("says unconfirmed when the re-read still reports the old state", async () => {
    const user = userEvent.setup();
    const initial = deferred<Settled<readonly ExperimentRow[]>>();
    const verify = deferred<Settled<readonly ExperimentRow[]>>();
    const write = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi
      .fn<() => Promise<Settled<readonly ExperimentRow[]>>>()
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(verify.promise);
    const setExperiment = vi.fn().mockReturnValueOnce(write.promise);

    draw("device-1", { readExperiments, setExperiment });
    initial.resolve(ok([row("diffs", false, "env", "HARUYUKI_EXPERIMENT_DIFFS")]));
    await screen.findByTestId("experiment-list");

    await user.click(screen.getByRole("switch", { name: "diffs feature" }));
    write.resolve(ok([row("diffs", true)]));

    // An environment variable keeps the feature off: the read is the authority.
    verify.resolve(ok([row("diffs", false, "env", "HARUYUKI_EXPERIMENT_DIFFS")]));

    await waitFor(() => {
      expect(screen.getByTestId("experiment-notice").dataset.notice).toBe("unconfirmed");
    });
    expect(screen.getByTestId("experiment-mismatch").textContent).toContain("diffs");
    expect(screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("reports a refused write without moving the switch", async () => {
    const user = userEvent.setup();
    const initial = deferred<Settled<readonly ExperimentRow[]>>();
    const write = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi
      .fn<() => Promise<Settled<readonly ExperimentRow[]>>>()
      .mockReturnValueOnce(initial.promise);
    const setExperiment = vi.fn().mockReturnValueOnce(write.promise);
    const failure: SettingsFailure = { phase: "save", detail: "not allowed" };

    draw("device-1", { readExperiments, setExperiment });
    initial.resolve(ok([row("diffs", false)]));
    await screen.findByTestId("experiment-list");

    await user.click(screen.getByRole("switch", { name: "diffs feature" }));
    write.resolve({ ok: false, failure });

    await waitFor(() => {
      expect(screen.getByTestId("experiment-notice").dataset.notice).toBe("failed");
    });
    expect(screen.getByTestId("experiment-failure-detail").textContent).toContain("not allowed");
    expect(screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("drops a read that answers for the device context shown before", async () => {
    const first = deferred<Settled<readonly ExperimentRow[]>>();
    const second = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi
      .fn<() => Promise<Settled<readonly ExperimentRow[]>>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const setExperiment = vi.fn(async () => ok([]));
    const actions: ExperimentSettingsActions = { readExperiments, setExperiment };
    const { rerender } = render(<ExperimentSettingsPanel scopeKey="device-1" actions={actions} />);

    rerender(<ExperimentSettingsPanel scopeKey="device-2" actions={actions} />);

    first.resolve(ok([row("from-device-1", true)]));
    await waitFor(() => {
      expect(readExperiments).toHaveBeenCalledTimes(2);
    });

    expect(screen.queryByText("from-device-1 feature")).toBeNull();

    second.resolve(ok([row("from-device-2", true)]));

    expect(await screen.findByTestId("experiment-list")).toBeDefined();
    expect(screen.getByRole("switch", { name: "from-device-2 feature" })).toBeDefined();
    expect(screen.queryByText("from-device-1 feature")).toBeNull();
  });

  it("says so when the engine reports no experiments", async () => {
    const read = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi.fn().mockReturnValueOnce(read.promise);
    const setExperiment = vi.fn(async () => ok([]));

    draw("device-1", { readExperiments, setExperiment });
    read.resolve(ok([]));

    expect(await screen.findByTestId("experiment-empty")).toBeDefined();
  });

  it("keeps the switches out of reach while the board is unknown", async () => {
    const read = deferred<Settled<readonly ExperimentRow[]>>();
    const readExperiments = vi.fn().mockReturnValueOnce(read.promise);
    const setExperiment = vi.fn(async () => ok([]));

    draw("device-1", { readExperiments, setExperiment });

    expect(screen.queryByRole("switch")).toBeNull();

    read.resolve(ok([row("diffs", false)]));
    await screen.findByTestId("experiment-list");

    expect(
      screen.getByRole("switch", { name: "diffs feature" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
});
