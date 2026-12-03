/**
 * Tests for the two provider presentations the settings body can draw.
 *
 * The default one is the contract: a host that passes nothing gets exactly the
 * surface this body has always drawn -- one credential form per connectable
 * provider, all open, with the required sentence in view from the first render.
 * The compact one is the desktop's opt-in: one disclosure row per connectable
 * provider, one form open at a time, and the required sentence only after the
 * reader has acted. Both are proved here because a presentation switch that
 * quietly changes the default is the failure the opt-in exists to prevent.
 *
 * The compact tests also pin the three async rules the list has to keep: a
 * connect in flight owns the open row until it answers, a catalogue a newer
 * submission already replaced is dropped, and two settings panes never share an
 * id. The ordering rule is the list's alone: the default presentation keeps
 * drawing every catalogue when it lands, exactly as it did before this option.
 */

// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import {
  SettingsPage,
  SettingsPageProvider,
  type SettingsPageInjection,
} from "../settings/index.js";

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

/** The body exactly as the editor webview mounts it: no presentation passed. */
function renderDefaultBody(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody actions={actionSet} copy={copy} scope={null} generation={1} />
    </LocaleProvider>,
  );
}

/** The body as the desktop mounts it. */
function renderCompactBody(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsBody
        actions={actionSet}
        copy={copy}
        scope={null}
        generation={1}
        providerPresentation="compact"
      />
    </LocaleProvider>,
  );
}

/** The assembled shared page, with no presentation chosen by the host. */
function renderDefaultPage(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return renderPage({ actions: { main: actionSet }, scope: null, generation: 1 });
}

/** The assembled shared page with the desktop's choice. */
function renderCompactPage(actionSet: SettingsMainActions): ReturnType<typeof render> {
  return renderPage({
    actions: { main: actionSet },
    scope: null,
    generation: 1,
    providerPresentation: "compact",
  });
}

function renderPage(value: SettingsPageInjection): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <SettingsPageProvider value={value}>
        <SettingsPage />
      </SettingsPageProvider>
    </LocaleProvider>,
  );
}

/** The collapsed and opened disclosure labels, as the fixture copy words them. */
const collapsedAction = copy.connect;
const openedAction = copy.cancel;

describe("the default provider presentation", () => {
  it("opens a credential form for every connectable provider", async () => {
    renderDefaultBody(actions({ readProviders: vi.fn(async () => ok([unconfigured, local])) }));

    expect(await screen.findByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
    expect(screen.getByTestId("settings-main-connect-form-local")).toBeDefined();

    // No disclosure control: every form is simply open.
    expect(
      screen.queryByRole("button", { name: `${unconfigured.displayName}: ${collapsedAction}` }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: `${local.displayName}: ${collapsedAction}` }),
    ).toBeNull();
  });

  it("shows the required sentence from the first render", async () => {
    renderDefaultBody(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    await screen.findByTestId("settings-main-connect-form-openai-compatible");

    expect(screen.getByTestId("settings-main-connect-incomplete")).toBeDefined();
    // A default form's action stays unavailable until the form is complete.
    expect(screen.getByRole("button", { name: "Connect" }).hasAttribute("disabled")).toBe(true);
  });

  it("is what the shared page draws when the host chooses nothing", async () => {
    renderDefaultPage(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    expect(await screen.findByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: `${unconfigured.displayName}: ${collapsedAction}` }),
    ).toBeNull();
  });
});

describe("the compact provider presentation", () => {
  it("draws one collapsed row per connectable provider and no form", async () => {
    renderCompactBody(actions({ readProviders: vi.fn(async () => ok([unconfigured, local])) }));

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

  it("opens the pressed provider and closes it on a second press", async () => {
    const user = userEvent.setup();
    renderCompactBody(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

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
    renderCompactBody(actions({ readProviders: vi.fn(async () => ok([unconfigured, local])) }));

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
    renderCompactBody(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    const toggle = await screen.findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });

    toggle.focus();
    await user.keyboard("{Enter}");

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("settings-main-connect-form-openai-compatible")).toBeDefined();
  });

  it("draws stored connections before the connectable rows", async () => {
    renderCompactBody(actions({ readProviders: vi.fn(async () => ok([unconfigured, provider])) }));

    const stored = await screen.findByTestId("settings-main-provider-deepseek-state");
    const collapsed = screen.getByTestId("settings-main-provider-openai-compatible");

    expect(
      stored.compareDocumentPosition(collapsed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("waits for the reader to act before it calls the opened form incomplete", async () => {
    const user = userEvent.setup();
    const actionSet = actions({ readProviders: vi.fn(async () => ok([unconfigured])) });
    renderCompactBody(actionSet);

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
    renderCompactBody(actionSet);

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
    renderCompactBody(actionSet);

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
    renderCompactBody(actionSet);

    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Disconnect now" }));

    const toggle = await screen.findByRole("button", {
      name: `${provider.displayName}: ${collapsedAction}`,
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("settings-main-connect-form-deepseek")).toBeNull();
  });

  it("is what the shared page draws when the host chooses it", async () => {
    renderCompactPage(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));

    const toggle = await screen.findByRole("button", {
      name: `${unconfigured.displayName}: ${collapsedAction}`,
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("settings-main-connect-form-openai-compatible")).toBeNull();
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
    renderCompactBody(actionSet);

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
    renderCompactBody(actionSet);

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
  it("draws the default presentation's catalogues in arrival order, as it always has", async () => {
    const user = userEvent.setup();
    const openaiConfigured: ProviderRow = { ...unconfigured, configured: true };
    const localConfigured: ProviderRow = { ...local, configured: true };
    let settleFirst: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;
    let settleSecond: ((value: Settled<readonly ProviderRow[]>) => void) | null = null;

    const connectProvider = vi.fn((request: ProviderConnectRequest) => {
      return new Promise<Settled<readonly ProviderRow[]>>((resolve) => {
        if (request.providerId === unconfigured.id) settleFirst = resolve;
        else settleSecond = resolve;
      });
    });

    renderDefaultBody(
      actions({
        readProviders: vi.fn(async () => ok([unconfigured, local])),
        connectProvider,
      }),
    );

    const baseUrls = await screen.findAllByLabelText("Base URL");
    const connects = screen.getAllByRole("button", { name: "Connect" });

    // Submit the first provider, then the second, before either answers.
    await user.type(baseUrls[0]!, "https://first.invalid");
    await user.click(connects[0]!);
    await user.type(baseUrls[1]!, "https://second.invalid");
    await user.click(screen.getByRole("button", { name: "Connect" }));

    // The newer submission answers first, then the older one arrives.
    await act(async () => {
      settleSecond?.(ok([unconfigured, localConfigured] as readonly ProviderRow[]));
    });
    await act(async () => {
      settleFirst?.(ok([openaiConfigured, local] as readonly ProviderRow[]));
    });

    // The default presentation keeps the rule it has always had: the catalogue
    // that lands last is the one drawn, whoever started it. Nothing here is
    // reordered, because a host that passes no presentation must get the surface
    // it already had.
    expect(
      await screen.findByTestId("settings-main-provider-openai-compatible-state"),
    ).toBeDefined();
    expect(screen.getByTestId("settings-main-connect-form-local")).toBeDefined();
    expect(screen.queryByTestId("settings-main-provider-local-state")).toBeNull();
  });

  it("orders the compact list's catalogues by the write that started last", async () => {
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
    renderCompactBody(actionSet);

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
    // catalogue. The compact list drops the answer its newer write replaced.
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
    const first = renderCompactBody(actionSet);
    const second = renderCompactBody(actionSet);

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

describe("the compact list's open row", () => {
  it("closes the open form when a catalogue answer no longer lists its provider", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      readProviders: vi.fn(async () =>
        ok([provider, unconfigured, local] as readonly ProviderRow[]),
      ),
      disconnectProvider: vi.fn(async () => ok([unconfigured] as readonly ProviderRow[])),
    });
    renderCompactBody(actionSet);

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

describe("the compact presentation's layout scope", () => {
  it("marks the provider section only for the compact presentation", async () => {
    const compact = renderCompactBody(
      actions({ readProviders: vi.fn(async () => ok([unconfigured])) }),
    );
    const compactSection = await screen.findByTestId("settings-main-providers");

    expect(compactSection.classList.contains("hz-settings-main__section--provider-compact")).toBe(
      true,
    );

    compact.unmount();

    renderDefaultBody(actions({ readProviders: vi.fn(async () => ok([unconfigured])) }));
    const defaultSection = await screen.findByTestId("settings-main-providers");

    expect(defaultSection.classList.contains("hz-settings-main__section--provider-compact")).toBe(
      false,
    );
  });

  it("puts the compact row's action at the end of a bounded readable measure", () => {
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

  it("leaves the base controls rule unaligned, so the forms presentation keeps its layout", () => {
    const base = SETTINGS_MAIN_CSS.match(/(^|\n)\.hz-settings-main__controls \{[^}]*\}/);

    expect(base).not.toBeNull();
    expect(base?.[0]).not.toContain("justify-content");
    expect(base?.[0]).not.toContain("margin-inline-start");
  });
});
