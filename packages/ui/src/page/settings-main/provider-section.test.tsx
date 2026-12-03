/**
 * Tests for the single provider section a grouped settings route draws.
 *
 * The section is one presentation now: one disclosure row per connectable
 * provider with a single form open at a time, and the section's own search over
 * the catalogue. The rules proved here are the ones that section alone owns: a
 * connect in flight (or a disconnect of another provider) owns the open row until
 * it answers, a catalogue a newer write replaced is dropped, a catalogue that no
 * longer lists the open provider closes it, and two settings panes never share an
 * id. The stored rows, their disconnect confirmation and every failure sentence
 * are drawn the same way the settings page has always drawn them.
 */

// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type {
  ProviderConnectRequest,
  ProviderRow,
  Settled,
  SettingsMainActions,
} from "./contract.js";
import { openIdAfterWrite } from "./provider-section.js";
import { SettingsBody } from "./settings-body.js";
import { SETTINGS_MAIN_CSS } from "./styles.js";
import { actions, copy, ok, provider } from "./test-fixtures.js";

/** A provider the reader still has to configure. */
const unconfigured: ProviderRow = {
  id: "openai-compatible",
  displayName: "OpenAI compatible",
  fields: [
    { key: "apiKey", secret: true, required: false },
    { key: "baseUrl", secret: false, required: true },
  ],
  configured: false,
  verification: "unchecked",
};

/** A second one, so "one at a time" has two rows to choose between. */
const local: ProviderRow = {
  id: "local",
  displayName: "Local",
  fields: [{ key: "baseUrl", secret: false, required: true }],
  configured: false,
  verification: "unchecked",
};

/** The provider route, as the grouped settings page mounts it. */
function renderProviders(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody actions={actionSet} copy={copy} scope={null} generation={1} view="providers" />
    </LocaleProvider>,
  );
}

/** The collapsed and opened disclosure labels, as the fixture copy words them. */
const collapsedAction = copy.connect;
const openedAction = copy.cancel;

describe("the provider route", () => {
  it("draws one collapsed row per connectable provider and no form", async () => {
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured, local])) }));

    const toggle = await screen.findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // The state is bound to a region that exists whether or not the form does.
    const regionId = toggle.getAttribute("aria-controls");

    expect(regionId).not.toBeNull();
    expect(screen.getByTestId("settings-main-provider-region-openai-compatible").id).toBe(regionId);

    expect(
      screen.getByRole("button", { name: `${local.displayName}: ${collapsedAction}` }),
    ).toBeDefined();
    expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
    expect(screen.queryByTestId("settings-main-connect-form-local")).toBeNull();
    // The row states the provider's real name and nothing it cannot know.
    expect(screen.getByText(unconfigured.displayName)).toBeDefined();
  });

  it("finds a provider by name through the section's search", async () => {
    const user = userEvent.setup();
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured, local])) }));

    const search = await screen.findByRole("searchbox", { name: "Search providers" });

    await user.type(search, "open");

    expect(
      screen.getByRole("button", { name: `${unconfigured.displayName}: ${collapsedAction}` }),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: `${local.displayName}: ${collapsedAction}` }),
    ).toBeNull();
    expect(await screen.findByTestId("settings-main-providers-connectable")).toBeDefined();
  });

  it("opens the pressed provider and closes it on a second press", async () => {
    const user = userEvent.setup();
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    const toggle = await screen.findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });

    await user.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();

    // While open, the same control is the way back out.
    const collapse = screen.getByRole("button", {
      name: `${unconfigured.displayName}: ${openedAction}`,
    });

    await user.click(collapse);

    expect(
      screen
        .getByRole("button", { name: `${unconfigured.displayName}: ${collapsedAction}` })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
  });

  it("never has two forms open at once", async () => {
    const user = userEvent.setup();
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured, local])) }));

    const first = await screen.findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });
    const second = screen.getByRole("button", { name: `${local.displayName}: ${collapsedAction}` });

    await user.click(first);
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();

    await user.click(second);

    expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
    expect(screen.getByTestId("settings-main-connect-form-local")).toBeDefined();
    expect(
      screen
        .getByRole("button", { name: `${unconfigured.displayName}: ${collapsedAction}` })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      screen
        .getByRole("button", { name: `${local.displayName}: ${openedAction}` })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("opens from the keyboard", async () => {
    const user = userEvent.setup();
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    const toggle = await screen.findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });

    toggle.focus();
    await user.keyboard("{Enter}");

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
  });

  it("draws stored connections before the connectable rows", async () => {
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured, provider])) }));

    const stored = await screen.findByTestId("settings-main-provider-deepseek-state");
    const collapsed = screen.getByTestId("settings-main-provider-openai-compatible");

    expect(
      stored.compareDocumentPosition(collapsed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("waits for the reader to act before it calls the opened form incomplete", async () => {
    const user = userEvent.setup();
    const actionSet = actions({ readProviders: vi.fn(async () => ok([unconfigured])) });
    renderProviders(actionSet);

    await user.click(
      await screen.findByRole("button", {
        name: `${unconfigured.displayName}: ${collapsedAction}`,
      }),
    );

    // Open, empty, and not yet marked as wrong.
    expect(screen.queryByTestId("settings-main-connect-incomplete")).toBeNull();

    // The action is pressable, so a press can be the act that asks for the
    // sentence; it still sends nothing.
    const connect = screen.getByRole("button", { name: "Connect" });
    expect(connect.hasAttribute("disabled")).toBe(false);

    await user.click(connect);

    expect(screen.getByTestId("settings-main-connect-incomplete")).toBeDefined();
    expect(actionSet.connectProvider).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Base URL"), "https://example.invalid");

    expect(screen.queryByTestId("settings-main-connect-incomplete")).toBeNull();
  });

  it("sends the typed values and draws the stored row the host returns", async () => {
    const user = userEvent.setup();
    const connected: ProviderRow = { ...unconfigured, configured: true };
    const actionSet = actions({
      readProviders: vi.fn(async () => ok([unconfigured])),
      connectProvider: vi.fn(async () => ok([connected] as readonly ProviderRow[])),
    });
    renderProviders(actionSet);

    await user.click(
      await screen.findByRole("button", {
        name: `${unconfigured.displayName}: ${collapsedAction}`,
      }),
    );
    await user.type(screen.getByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(actionSet.connectProvider).toHaveBeenCalledWith({
        providerId: "openai-compatible",
        fields: { baseUrl: "https://example.invalid" },
      });
    });

    // The host said the connection is stored, so the row becomes the stored one
    // and the input never claims to be connected before that answer.
    expect(
      await screen.findByTestId("settings-main-provider-openai-compatible-state"),
    ).toBeDefined();
    expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
  });

  it("keeps the host's failure sentence in the opened form", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      readProviders: vi.fn(async () => ok([unconfigured])),
      connectProvider: vi.fn(async () => ({
        ok: false as const,
        failure: { phase: "save" as const, detail: "engine detail" },
      })),
    });
    renderProviders(actionSet);

    await user.click(
      await screen.findByRole("button", {
        name: `${unconfigured.displayName}: ${collapsedAction}`,
      }),
    );
    await user.type(screen.getByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    const alert = await screen.findByRole("alert");

    expect(alert.textContent).toBe(copy.saveFailed);
    // A failed attempt keeps the form open with its sentence.
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
  });

  it("keeps disconnect working and leaves the row collapsed", async () => {
    const user = userEvent.setup();
    const disconnected: ProviderRow = { ...provider, configured: false };
    const actionSet = actions({
      readProviders: vi.fn(async () => ok([provider])),
      disconnectProvider: vi.fn(async () => ok([disconnected] as readonly ProviderRow[])),
    });
    renderProviders(actionSet);

    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    const toggle = await screen.findByRole("button", {
      name: `${provider.displayName}: ${collapsedAction}`,
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();
  });
});

describe("a connect in flight", () => {
  it("keeps its own form open and refuses to switch or collapse", async () => {
    const user = userEvent.setup();
    const connected: ProviderRow = { ...unconfigured, configured: true };
    let settled: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;
    const actionSet = actions({
      readProviders: vi.fn(async () => ok([unconfigured, local])),
      connectProvider: vi.fn(
        () =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            settled = resolve;
          }),
      ),
    });
    renderProviders(actionSet);

    await user.click(
      await screen.findByRole("button", {
        name: `${unconfigured.displayName}: ${collapsedAction}`,
      }),
    );
    await user.type(screen.getByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // While the request travels, the row that started it keeps its form and the
    // other row cannot be opened, so nothing can replace the open form's state.
    const busyToggle = screen.getByRole("button", {
      name: `${unconfigured.displayName}: ${openedAction}`,
    });
    const otherToggle = screen.getByRole("button", {
      name: `${local.displayName}: ${collapsedAction}`,
    });

    expect(busyToggle.hasAttribute("disabled")).toBe(true);
    expect(otherToggle.hasAttribute("disabled")).toBe(true);

    await user.click(otherToggle);

    expect(screen.queryByTestId("settings-main-connect-form-local")).toBeNull();
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe(
      "https://example.invalid",
    );

    await act(async () => {
      settled?.(ok([connected, local] as readonly ProviderRow[]));
    });

    // The busy row closes with its outcome and the other row is usable again.
    await waitFor(() => {
      expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
    });
    expect(
      screen
        .getByRole("button", { name: `${local.displayName}: ${collapsedAction}` })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("closes only the row the finished write started from", () => {
    // The completion handler is keyed by the provider that started the write: a
    // write that answers after the reader moved on leaves that row open.
    expect(openIdAfterWrite("local", "openai-compatible")).toBe("local");
    expect(openIdAfterWrite("openai-compatible", "openai-compatible")).toBeNull();
    expect(openIdAfterWrite(null, "openai-compatible")).toBeNull();
  });

  it("blocks submission while a different provider is disconnecting", async () => {
    const user = userEvent.setup();
    let settleDisconnect: ((value: Settled<readonly ProviderRow[]>) => void) | undefined;
    const actionSet = actions({
      readProviders: vi.fn(async () => ok([provider, unconfigured])),
      disconnectProvider: vi.fn(
        () =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            settleDisconnect = resolve;
          }),
      ),
    });
    renderProviders(actionSet);

    await user.click(
      await screen.findByRole("button", {
        name: `${unconfigured.displayName}: ${collapsedAction}`,
      }),
    );
    await user.type(screen.getByLabelText("Base URL"), "https://example.invalid");
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    const connect = screen.getByRole("button", { name: "Connect" });
    expect(connect.hasAttribute("disabled")).toBe(true);
    await user.click(connect);
    expect(actionSet.connectProvider).not.toHaveBeenCalled();

    await act(async () => {
      settleDisconnect?.(ok([{ ...provider, configured: false }, unconfigured]));
    });
    expect(screen.getByRole("button", { name: "Connect" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("out-of-order catalogue answers", () => {
  it("orders catalogues by the write that started last", async () => {
    const user = userEvent.setup();
    const beta: ProviderRow = { ...provider, id: "beta", displayName: "Beta" };
    const betaGone: ProviderRow = { ...beta, configured: false };
    const deepseekGone: ProviderRow = { ...provider, configured: false };
    let settleDeepseek: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;
    let settleBeta: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;

    const actionSet = actions({
      readProviders: vi.fn(async () => ok([provider, beta])),
      disconnectProvider: vi.fn(
        (request: { readonly providerId: string }) =>
          new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
            if (request.providerId === provider.id) settleDeepseek = resolve;
            else settleBeta = resolve;
          }),
      ),
    });
    renderProviders(actionSet);

    // Open both confirmations, then press both in one tick: the disabled state
    // the list paints while a write travels only applies to the render after it,
    // so both requests really do travel together here.
    const deepseekRow = await screen.findByTestId(`settings-main-provider-${provider.id}`);
    const betaRow = screen.getByTestId("settings-main-provider-beta");

    await user.click(within(deepseekRow).getByRole("button", { name: copy.disconnect }));
    await user.click(within(betaRow).getByRole("button", { name: copy.disconnect }));

    await act(async () => {
      fireEvent.click(within(deepseekRow).getByRole("button", { name: copy.disconnectConfirm }));
      fireEvent.click(within(betaRow).getByRole("button", { name: copy.disconnectConfirm }));
    });

    expect(actionSet.disconnectProvider).toHaveBeenCalledTimes(2);

    // The later-started write answers first, the earlier one last with the newest
    // catalogue. The section drops the answer its newer write replaced.
    await act(async () => {
      settleBeta?.(ok([provider, betaGone] as readonly ProviderRow[]));
    });
    await act(async () => {
      settleDeepseek?.(ok([deepseekGone, betaGone] as readonly ProviderRow[]));
    });

    expect(screen.getByTestId(`settings-main-provider-${provider.id}-state`)).toBeDefined();
    expect(
      screen.getByRole("button", { name: `${beta.displayName}: ${collapsedAction}` }),
    ).toBeDefined();
  });
});

describe("two settings panes at once", () => {
  it("never shares an id between the panes", async () => {
    const user = userEvent.setup();
    const actionSet = actions({ readProviders: vi.fn(async () => ok([unconfigured])) });
    const first = renderProviders(actionSet);
    const second = renderProviders(actionSet);

    const firstToggle = await within(first.container).findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });
    const secondToggle = within(second.container).getByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });

    expect(firstToggle.getAttribute("aria-controls")).not.toBe(
      secondToggle.getAttribute("aria-controls"),
    );

    // Expand both, so the field ids are in the document too.
    await user.click(firstToggle);
    await user.click(secondToggle);

    const ids = [
      ...first.container.querySelectorAll<HTMLElement>("[id]"),
      ...second.container.querySelectorAll<HTMLElement>("[id]"),
    ].map((element) => element.id);

    expect(new Set(ids).size).toBe(ids.length);

    // Each disclosure control resolves its own region inside its own pane.
    for (const [container, other, toggle] of [
      [first.container, second.container, firstToggle],
      [second.container, first.container, secondToggle],
    ] as const) {
      const controls = toggle.getAttribute("aria-controls")!;

      expect(container.querySelector(`[id="${controls}"]`)).not.toBeNull();
      expect(other.querySelector(`[id="${controls}"]`)).toBeNull();
    }
  });
});

describe("the list's open row", () => {
  it("closes the open form when a catalogue answer no longer lists its provider", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      readProviders: vi.fn(async () =>
        ok([provider, unconfigured, local] as readonly ProviderRow[]),
      ),
      disconnectProvider: vi.fn(async () => ok([unconfigured] as readonly ProviderRow[])),
    });
    renderProviders(actionSet);

    await user.click(
      await screen.findByRole("button", { name: `${local.displayName}: ${collapsedAction}` }),
    );
    expect(screen.getByTestId("settings-main-connect-form-local")).toBeDefined();

    // Disconnecting the stored provider answers with a catalogue that no longer
    // lists the open row. Keeping its id would silently reopen that form if the
    // provider came back as connectable later.
    await user.click(screen.getByRole("button", { name: copy.disconnect }));
    await user.click(screen.getByRole("button", { name: copy.disconnectConfirm }));

    await waitFor(() => {
      expect(screen.queryByTestId("settings-main-connect-form-local")).toBeNull();
    });
  });
});

describe("the provider section's layout scope", () => {
  it("marks the provider section for the compact row layout", async () => {
    renderProviders(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    const section = await screen.findByTestId("settings-main-providers");

    expect(section.classList.contains("hz-settings-main__section--provider-compact")).toBe(true);
  });

  it("puts the row's action at the end of a bounded readable measure", () => {
    // jsdom lays nothing out, so this pins the declarations and their scope, not
    // pixels. The measure keeps a wide settings card from stranding the action a
    // thousand pixels from the name it belongs to.
    const scoped =
      SETTINGS_MAIN_CSS.match(/\.hz-settings-main__section--provider-compact[^{]*\{[^}]*\}/g) ?? [];

    const controls = scoped.find(
      (rule) =>
        rule.includes(".hz-settings-main__row") &&
        rule.includes("> .hz-settings-main__value") &&
        rule.includes("> .hz-settings-main__controls"),
    );

    expect(controls).toBeDefined();
    expect(controls).toContain("justify-content: flex-end");

    const measure = scoped.find(
      (rule) => rule.includes(".hz-settings-main__row") && /max-width:\s*[0-9.]+rem/.test(rule),
    );

    expect(measure).toBeDefined();
  });
});
