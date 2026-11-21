/** @vitest-environment jsdom */
/**
 * A fault does not take the page away.
 *
 * The rule this asserts is that a fault covers the status area and does not
 * replace the panel's page: the page is rendered either way, and it keeps
 * whatever it was showing. That distinction is the whole reason the fault page is
 * composed beside the page instead of being returned in its place -- a reconnect
 * that found an empty panel would be a shell that threw the user's content away
 * to show an error.
 *
 * Mounted through the real entry, so the page and its providers are the ones the
 * panel actually builds. A stand-in tree here would prove the composition in
 * something that never runs.
 */

import { waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

/** A no-op observer: jsdom never resizes anything, so nothing has to fire. */
class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

/** Teardown of every tree or container a case created, run in `afterEach`. */
const mounted: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of mounted.splice(0)) cleanup();
});

/**
 * Put a `#root` in the document, the way the HTML template does.
 *
 * @returns the container
 */
function createRootContainer(): HTMLElement {
  const container = document.createElement("div");

  container.id = "root";
  document.body.append(container);

  return container;
}

/**
 * Announce the shell, so the panel has a bridge to read a phase from.
 *
 * The entry mounts on import and the transport attaches its listener then, so the
 * handshake has to be dispatched after that; every case awaits the page first and
 * posts this second.
 */
async function announce(): Promise<void> {
  const { WEBVIEW_BRIDGE_VERSION } = await import("../bridge.js");

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        kind: "boot",
        appVersion: "1.0.0",
        bridgeVersion: WEBVIEW_BRIDGE_VERSION,
        frameProtocolVersion: 1,
      },
    }),
  );
}

/**
 * Report one status, as the host does.
 *
 * @param phase the phase to report
 * @param failure the failure to carry, when the phase is a refusal
 */
function report(phase: string, failure?: unknown): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: failure === undefined ? { kind: "status", phase } : { kind: "status", phase, failure },
    }),
  );
}

describe("the fault page and the panel", () => {
  it("keeps the page mounted while the fault is shown", async () => {
    const container = createRootContainer();

    // The entry mounts itself into this container on import and keeps no unmount
    // handle, so the container is what a later case can clean up.
    mounted.push(() => container.remove());

    await import("../main.js");

    // The page first: the mount is asynchronous, and the assertion below is
    // about both being present at once.
    await waitFor(() => {
      expect(container.querySelector(".hz-panel-page")).not.toBeNull();
    });

    await announce();
    report("failed", {
      kind: "missing-engine",
      detail: "no engine to start",
      searchedPaths: ["/opt/haruyuki"],
    });

    // Both at once: the fault says what is wrong and the page is still
    // underneath it, not replaced by the message.
    await waitFor(() => {
      expect(container.querySelector(".hz-panel-page")).not.toBeNull();
      expect(container.querySelector("[data-testid='shell-fault']")).not.toBeNull();
    });

    // And the page still carries its own surface, which is what "the page was
    // not taken away" means to a user.
    expect(container.querySelector(".hz-surface")).not.toBeNull();
  });

  it("shows no page while the shell is running", async () => {
    // `mountWebview` rather than the module's own bootstrap: the entry mounts
    // into `#root` on first import only, and a second case re-importing it would
    // find the cached module and an empty container. The extra root below is
    // there because that first import bootstraps and throws without one when
    // this case runs on its own.
    const bootRoot = createRootContainer();

    mounted.push(() => bootRoot.remove());

    const { mountWebview } = await import("../main.js");
    const container = createRootContainer();
    const unmount = mountWebview(container);

    mounted.push(() => {
      unmount();
      container.remove();
    });

    await waitFor(() => {
      expect(container.querySelector(".hz-panel-page")).not.toBeNull();
    });

    await announce();

    // The transport is a module singleton, so an earlier case may have left a
    // failure behind. Start from a running shell, then make this case's own
    // fault: asking only that no page is shown at the end would also pass when
    // no page could have been shown at all.
    report("ready");

    await waitFor(() => {
      expect(container.querySelector("[data-testid='shell-fault']")).toBeNull();
    });

    report("failed", { kind: "missing-engine", detail: "no engine to start" });

    await waitFor(() => {
      expect(container.querySelector("[data-testid='shell-fault']")).not.toBeNull();
    });

    report("ready");

    // A fault that stayed after the shell recovered would be a page nobody can
    // dismiss.
    await waitFor(() => {
      expect(container.querySelector("[data-testid='shell-fault']")).toBeNull();
    });
  });
});
