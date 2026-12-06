// @vitest-environment jsdom
/**
 * The per-home autostart section, as a reader meets it.
 *
 * The fake host behaves like Task Scheduler rather than like a stub that always
 * says yes, because the section's whole job is to draw the machine's answer:
 * a confirmed read, a refusal expressed as a reading, and a call that could not
 * be made at all. The four rules this file pins are:
 *
 * - **No optimistic switch.** A press sends the request and the switch stays on
 *   the confirmed reading until the host answers.
 * - **The answer is drawn.** Whatever the write returns becomes the switch, so a
 *   refused delete leaves it on with the host's own sentence beside it.
 * - **A rejection springs back.** The confirmed reading is untouched and the
 *   rejection's message is quoted, not softened into "off".
 * - **No control without a platform.** The unsupported answer draws the reason
 *   and no switch at all.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { AutostartSection } from "./autostart-section.js";
import type { AutostartActions, AutostartReading } from "./autostart-state.js";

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

/** The home every supported case is about. */
const HOME = "C:\\Users\\reader\\Haruyuki";

/** One supported reading. */
function reading(enabled: boolean, overrides: Partial<AutostartReading> = {}): AutostartReading {
  return { enabled, home: HOME, supported: true, ...overrides };
}

/** A host whose two verbs are fakes. */
function host(overrides: Partial<AutostartActions> = {}): AutostartActions {
  return {
    readAutostartState: vi.fn(async () => reading(false)),
    setAutostart: vi.fn(async (enabled: boolean) => reading(enabled)),
    ...overrides,
  };
}

/** Draw the section under an English catalogue. */
function draw(actions: AutostartActions, scopeKey = "home-a") {
  return render(
    <LocaleProvider locale="en">
      <AutostartSection actions={actions} scopeKey={scopeKey} />
    </LocaleProvider>,
  );
}

/** The plan's sentence for a query that failed, quoted from the core module. */
const QUERY_FAILED =
  'The task query for "Haruyuki Schedule Tick 0123" failed with exit code 1 and the shell cannot tell whether the task exists. The command reported: Access is denied.';

/** The plan's sentence for a same-name task that runs another launcher. */
const FOREIGN =
  'Task "Haruyuki Schedule Tick 0123" runs "C:\\old\\launcher.vbs" instead of "C:\\new\\launcher.vbs". The shell will not delete a task it cannot prove it wrote; remove it by hand if it is stale.';

describe("the autostart section", () => {
  it("draws a loading state until the host answers", async () => {
    const answer = deferred<AutostartReading>();
    draw(host({ readAutostartState: vi.fn(() => answer.promise) }));

    expect(screen.getByText("Reading the autostart setting…")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();

    answer.resolve(reading(false));

    await waitFor(() => {
      expect(screen.getByRole("switch")).toBeTruthy();
    });
    expect(screen.queryByText("Reading the autostart setting…")).toBeNull();
  });

  it("draws the host's reading, the home and the matching note", async () => {
    draw(host({ readAutostartState: vi.fn(async () => reading(true)) }));

    const toggle = await screen.findByRole("switch", {
      name: "Start the schedule tick at login",
    });

    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(HOME)).toBeTruthy();
    expect(screen.getByTestId("settings-autostart-state").textContent).toBe(
      "Read back: the task for this home is registered.",
    );
  });

  it("draws an absent task as not registered", async () => {
    draw(host({ readAutostartState: vi.fn(async () => reading(false, { state: "absent" })) }));

    const meta = await screen.findByTestId("settings-autostart-state");

    expect(meta.getAttribute("data-state")).toBe("absent");
    expect(meta.textContent).toBe("Read back: no task is registered for this home.");
  });

  it("does not draw a failed query as a missing task", async () => {
    draw(
      host({
        readAutostartState: vi.fn(async () =>
          reading(false, { state: "unknown", reason: QUERY_FAILED }),
        ),
      }),
    );

    const meta = await screen.findByTestId("settings-autostart-state");

    expect(meta.getAttribute("data-state")).toBe("unknown");
    // The switch answer is `false` for both a missing task and a failed query;
    // this is the case that keeps the second from being drawn as the first.
    expect(meta.textContent).not.toContain("no task is registered");
    expect(meta.textContent).toContain("cannot tell whether the task is registered");
    // The plan's own sentence is quoted, not summarised.
    expect(screen.getByText(`The host reported: ${QUERY_FAILED}`)).toBeTruthy();
  });

  it("draws a stale same-name task as not this home's registration", async () => {
    draw(
      host({
        readAutostartState: vi.fn(async () => reading(false, { state: "stale", reason: FOREIGN })),
      }),
    );

    const meta = await screen.findByTestId("settings-autostart-state");

    expect(meta.getAttribute("data-state")).toBe("stale");
    expect(meta.textContent).toContain("runs another launcher");
    expect(meta.textContent).not.toContain("no task is registered");
    expect(screen.getByText(`The host reported: ${FOREIGN}`)).toBeTruthy();
  });

  it("does not draw a host that stated no machine state as an absent task", async () => {
    // An older port, an unusable home and a platform with no implementation all
    // answer without a state; none of them proved the task is missing.
    draw(host({ readAutostartState: vi.fn(async () => reading(false)) }));

    const meta = await screen.findByTestId("settings-autostart-state");

    expect(meta.getAttribute("data-state")).toBe("unstated");
    expect(meta.textContent).not.toContain("no task is registered");
    expect(meta.textContent).toContain("reported no machine state");
  });

  it("draws the unsupported reason and no switch at all", async () => {
    draw(
      host({
        readAutostartState: vi.fn(async () => ({
          enabled: false,
          home: "",
          supported: false,
          reason: 'Autostart is only implemented on Windows; this shell is running on "linux".',
        })),
      }),
    );

    expect(await screen.findByTestId("settings-autostart-unsupported")).toBeTruthy();
    expect(
      screen.getByText(
        'The host reported: Autostart is only implemented on Windows; this shell is running on "linux".',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("draws a read failure with its detail and re-reads on request", async () => {
    const user = userEvent.setup();
    const read = vi
      .fn<AutostartActions["readAutostartState"]>()
      .mockRejectedValueOnce(new Error("the bridge is unavailable"))
      .mockResolvedValueOnce(reading(true));
    draw(host({ readAutostartState: read }));

    expect(await screen.findByText("The autostart setting could not be read.")).toBeTruthy();
    expect(screen.getByText("the bridge is unavailable")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Read again" }));

    await waitFor(() => {
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("sends the request and draws the state the host answered with", async () => {
    const user = userEvent.setup();
    const set = vi.fn(async (enabled: boolean) => reading(enabled));
    draw(host({ setAutostart: set }));

    await user.click(await screen.findByRole("switch"));

    expect(set).toHaveBeenCalledWith(true);
    await waitFor(() => {
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });
    expect(screen.getByTestId("settings-autostart-notice").getAttribute("data-notice")).toBe(
      "confirmed",
    );
  });

  it("draws a rejection's message and keeps the switch on the confirmed reading", async () => {
    const user = userEvent.setup();
    const set = vi.fn(async () => Promise.reject(new Error("Task Scheduler: Access is denied.")));
    draw(host({ readAutostartState: vi.fn(async () => reading(true)), setAutostart: set }));

    await user.click(await screen.findByRole("switch"));

    expect(await screen.findByText("The change was not made.")).toBeTruthy();
    expect(screen.getByText("Task Scheduler: Access is denied.")).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("draws a refusal expressed as a reading as the read-back state", async () => {
    const user = userEvent.setup();
    const reason = "The task could not be verified as this home's, so it was not deleted.";
    draw(
      host({
        readAutostartState: vi.fn(async () => reading(true)),
        setAutostart: vi.fn(async () => reading(true, { reason })),
      }),
    );

    await user.click(await screen.findByRole("switch"));

    expect(await screen.findByText("The change was not made.")).toBeTruthy();
    expect(screen.getByText(`The host reported: ${reason}`)).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("does not send a second request while the first is outstanding", async () => {
    const user = userEvent.setup();
    const answer = deferred<AutostartReading>();
    const set = vi.fn(() => answer.promise);
    draw(host({ setAutostart: set }));

    const toggle = await screen.findByRole("switch");
    await user.click(toggle);

    expect(set).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");

    await user.click(toggle);
    expect(set).toHaveBeenCalledTimes(1);

    answer.resolve(reading(true));
    await waitFor(() => {
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });
  });

  it("re-reads for another home and drops the answer for the one left", async () => {
    const first = deferred<AutostartReading>();
    const read = vi
      .fn<AutostartActions["readAutostartState"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(reading(true));
    const view = draw(host({ readAutostartState: read }), "home-a");

    expect(screen.getByText("Reading the autostart setting…")).toBeTruthy();

    view.rerender(
      <LocaleProvider locale="en">
        <AutostartSection actions={host({ readAutostartState: read })} scopeKey="home-b" />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });

    first.resolve(reading(false));

    // The late answer belongs to the home the reader left and is not drawn.
    await waitFor(() => {
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    });
  });
});
