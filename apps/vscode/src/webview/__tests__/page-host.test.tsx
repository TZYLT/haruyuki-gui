/** @vitest-environment jsdom */
/**
 * The page host: the five verbs a page is handed, and the box it is drawn in.
 *
 * The panel has no dock, so this component is the one place the page contract is
 * assembled. What these cases pin is that the verbs do what the contract says
 * rather than just existing: a title override reaches the injected callback, a
 * badge is stored where a host can read it, an opening is recorded and answered
 * with an id, a close reaches its callback, and one broken page does not take the
 * rest of the document with it.
 *
 * A probe page is registered into a registry of the test's own rather than the
 * panel's: the real pages are the shared layer's and testing them here would test
 * that layer. What is under test is the host's assembly.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, createPageRegistry, type PageProps } from "@haruyuki/ui";

import { PageHost, readBadge, readOpenedPages } from "../page-host.js";

/**
 * Mount a page host inside the providers a page needs.
 *
 * @param element the host element
 * @returns the render result
 */
function mount(element: ReactElement): ReturnType<typeof render> {
  return render(<LocaleProvider locale="en">{element}</LocaleProvider>);
}

/** A page that publishes every verb it was given as a button. */
function ProbePage(props: PageProps): ReactElement {
  const [title, setTitle] = useState("");

  return (
    <div>
      <output data-testid="instance">{props.instanceId}</output>
      <output data-testid="flags">{`${String(props.active)}/${String(props.visible)}`}</output>
      <output data-testid="param">{String(props.params["greeting"] ?? "")}</output>
      <output data-testid="title">{title}</output>
      <button
        type="button"
        onClick={() => {
          props.setTitle("renamed");
          setTitle("renamed");
        }}
      >
        rename
      </button>
      <button type="button" onClick={() => props.setBadge(3)}>
        badge
      </button>
      <button type="button" onClick={() => props.close()}>
        close
      </button>
      <button type="button" onClick={() => props.openPage("patterns")}>
        open
      </button>
    </div>
  );
}

/** A page that throws while rendering, so the boundary has something to catch. */
function ExplodingPage(): ReactElement {
  throw new Error("this page is broken");
}

/** @returns a registry holding the probe and a broken page */
function createTestRegistry(): ReturnType<typeof createPageRegistry> {
  const registry = createPageRegistry();

  registry.register({
    id: "probe",
    titleKey: "page.conversation.title",
    icon: "info",
    component: ProbePage,
  });
  registry.register({
    id: "exploding",
    titleKey: "page.conversation.title",
    icon: "info",
    component: ExplodingPage,
  });

  return registry;
}

afterEach(() => {
  // The boundary reports to the console, which is not a failure in itself but
  // would drown a real one; the assertion below is what proves the catch.
  vi.restoreAllMocks();
});

describe("PageHost", () => {
  it("assembles the page contract: identity, params, and both flags true", () => {
    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        params={{ greeting: "hello" }}
        registry={createTestRegistry()}
      />,
    );

    expect(screen.getByTestId("instance").textContent).toBe("panel-1");
    expect(screen.getByTestId("param").textContent).toBe("hello");

    // A webview is one page in one editor tab: on screen it is both the front
    // page of its container and visible, and when the panel is hidden nothing
    // runs at all.
    expect(screen.getByTestId("flags").textContent).toBe("true/true");
  });

  it("passes a title override to the injected callback", () => {
    const onTitle = vi.fn();

    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        registry={createTestRegistry()}
        onTitle={onTitle}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "rename" }));

    expect(onTitle).toHaveBeenCalledWith("renamed");
  });

  it("stores a badge where the host side can read it", () => {
    mount(<PageHost pageId="probe" instanceId="panel-badge" registry={createTestRegistry()} />);

    expect(readBadge("panel-badge")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "badge" }));

    // Stored, not drawn: the tab that shows a badge belongs to the extension
    // side, so what this build owes is the value being available.
    expect(readBadge("panel-badge")).toBe(3);
  });

  it("records an opening and answers with an id a page can keep", () => {
    const before = readOpenedPages().length;

    mount(<PageHost pageId="probe" instanceId="panel-1" registry={createTestRegistry()} />);

    fireEvent.click(screen.getByRole("button", { name: "open" }));

    const opened = readOpenedPages();

    expect(opened).toHaveLength(before + 1);
    expect(opened.at(-1)?.pageId).toBe("patterns");
    // A real id rather than an empty string: a page that opened a second one has
    // to be able to name it without inventing a value.
    expect(opened.at(-1)?.instanceId).not.toBe("");
  });

  it("prefers the injected opener so the host decides what 'open' means", () => {
    const onOpenPage = vi.fn(() => "panel-2");

    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        registry={createTestRegistry()}
        onOpenPage={onOpenPage}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "open" }));

    expect(onOpenPage).toHaveBeenCalledWith("patterns", undefined);
  });

  it("reaches the close callback it was given", () => {
    const onClose = vi.fn();

    mount(
      <PageHost
        pageId="probe"
        instanceId="panel-1"
        registry={createTestRegistry()}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "close" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps one broken page from taking the host down with it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { container } = mount(
      <PageHost pageId="exploding" instanceId="panel-1" registry={createTestRegistry()} />,
    );

    // The boundary's own surface replaces the page, and the host is still in the
    // document -- the failure is scoped to the one page.
    await waitFor(() => {
      expect(container.querySelector("[role='alert']")).not.toBeNull();
      expect(container.querySelector(".hz-panel-page")).not.toBeNull();
    });
  });

  it("draws the placeholder for an id it was never given a body for", () => {
    const { container } = mount(
      <PageHost pageId="no-such-page" instanceId="panel-1" registry={createTestRegistry()} />,
    );

    // A state rather than a thrown render: a panel opened from a newer build or
    // a stale link still has to open and say what it cannot show.
    expect(container.textContent).toContain("no-such-page");
    expect(container.querySelector(".hz-panel-page")).not.toBeNull();
  });
});
