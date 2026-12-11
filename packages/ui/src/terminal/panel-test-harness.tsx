/**
 * The harness the panel's tests share.
 *
 * Why this is a module and not a block in one test file
 *   The panel now has two test files -- the rendering and input behaviour, and the
 *   isolation and process-lifecycle behaviour -- and both need the same mounted
 *   panel driven by the same fake engine. A second copy would be a second answer
 *   to "how does a test take a panel live", which is exactly the kind of drift the
 *   production code avoids with one seam. Keeping the harness reachable from both
 *   files also keeps each of them below the file-size limit without deleting
 *   coverage.
 *
 * What the environment stubs are
 *   jsdom implements neither `matchMedia` nor `ResizeObserver`, and xterm calls
 *   both while opening. They are stubbed through `vi.stubGlobal`, so a test file
 *   calls {@link installPanelTestEnvironment} before each case and
 *   {@link resetPanelTestEnvironment} after it.
 *
 * This file is test support, not shipped source: it is imported only by
 * `*.test.tsx` files, and `vitest` picks tests up by their own extension.
 */

import { TerminalPanel } from "./panel.js";
import type { CommandSender, TerminalCommand } from "./commands.js";
import { TERMINAL_INPUT_CAPABILITY } from "./exit.js";
import { LocaleProvider } from "../i18n/index.js";
import { en } from "../i18n/locales/en.js";
import type { TerminalSignal } from "./state.js";
import { act, fireEvent, render, within } from "@testing-library/react";
import { vi } from "vitest";

/**
 * The rules the terminal host needs present.
 *
 * `.xterm-screen` makes the terminal its own positioned ancestor;
 * `.composition-view` is the overlay that falls into the document flow when the
 * sheet is missing.
 */
export const MINIMAL_STYLESHEET = `
.xterm-screen {
  position: relative;
}
.xterm .composition-view {
  display: none;
  position: absolute;
  white-space: nowrap;
  z-index: 1;
}
.xterm .composition-view.active {
  display: block;
}
.xterm canvas {
  display: block;
  position: absolute;
  top: 0;
  left: 0;
}
`;

/** What one rendered panel's sender saw, and how to drive the engine. */
export interface Harness {
  readonly commands: TerminalCommand[];
  readonly sender: CommandSender;
  /** The render container, for scoping queries when two panels share a feed. */
  readonly container: HTMLElement;
  /** Deliver an engine frame, as the host would. */
  readonly emit: (signal: TerminalSignal) => void;
  /** Take the panel live: a spawn was requested and the engine answered. */
  readonly run: () => void;
  /** Re-render with a different `active` flag, as a dock tab switch would. */
  readonly setActive: (active: boolean) => void;
  /** Re-render with a different readiness, as the runtime watch would. */
  readonly setEngineReady: (ready: boolean) => void;
  /** Remove the panel, as closing its tab would. */
  readonly unmount: () => void;
  /** The input payloads the sender saw, in order. */
  inputs(): string[];
}

/**
 * Render a panel whose engine the test drives directly.
 *
 * @param overrides props to override
 * @param bus the receivers to register on; pass one list to two panels to model
 *   the one feed every open terminal shares
 * @returns the recorded commands and the frame emitter
 */
export function renderPanel(
  overrides: Partial<Parameters<typeof TerminalPanel>[0]> = {},
  bus: ((signal: TerminalSignal) => void)[] = [],
): Harness {
  const commands: TerminalCommand[] = [];

  const sender: CommandSender = async (command) => {
    commands.push(command);

    return { ok: true };
  };

  const props: Parameters<typeof TerminalPanel>[0] = {
    terminalId: "t-1",
    css: MINIMAL_STYLESHEET,
    send: sender,
    engineReady: true,
    subscribe: (receive) => {
      bus.push(receive);

      return () => {
        const index = bus.indexOf(receive);

        if (index !== -1) bus.splice(index, 1);
      };
    },
    ...overrides,
  };

  const view = render(
    <LocaleProvider locale="en">
      <TerminalPanel {...props} />
    </LocaleProvider>,
  );

  const emit = (signal: TerminalSignal): void => {
    act(() => {
      for (const listener of [...bus]) listener(signal);
    });
  };

  return {
    commands,
    sender,
    container: view.container,
    emit,
    setActive(active: boolean): void {
      view.rerender(
        <LocaleProvider locale="en">
          <TerminalPanel {...props} active={active} />
        </LocaleProvider>,
      );
    },
    setEngineReady(engineReady: boolean): void {
      view.rerender(
        <LocaleProvider locale="en">
          <TerminalPanel {...props} engineReady={engineReady} />
        </LocaleProvider>,
      );
    },
    unmount(): void {
      view.unmount();
    },
    run(): void {
      emit({ kind: "spawn-requested" });
      emit({ kind: "spawned", terminalId: props.terminalId, pid: 4242 });
    },
    inputs(): string[] {
      // Spelled through the constant `exit.ts` exports rather than as a literal,
      // for the same reason `commands.ts` does it: this file only *filters* the
      // commands that left, it does not construct a payload, and reading the
      // capability from one place is what keeps "no second producer of the
      // payload" a property a scan can check instead of a claim to review.
      return commands
        .filter((command) => command.name === TERMINAL_INPUT_CAPABILITY)
        .map(
          (command) =>
            (command as Extract<TerminalCommand, { name: typeof TERMINAL_INPUT_CAPABILITY }>).args
              .data,
        );
    },
  };
}

/** The phase the panel is currently reporting, from its own attribute. */
export function phaseOf(): string | null {
  return document.querySelector<HTMLElement>(".ui-terminal")?.getAttribute("data-phase") ?? null;
}

/**
 * The phase of the panel inside one container.
 *
 * @param container one rendered panel's container
 * @returns the phase the panel reports
 */
export function phaseIn(container: HTMLElement): string | null {
  return container.querySelector<HTMLElement>(".ui-terminal")?.getAttribute("data-phase") ?? null;
}

/**
 * Let a deferred kill run.
 *
 * The panel schedules the kill one turn after unmounting so a development
 * double-mount can withdraw it, so a test has to wait a turn before it can read
 * the result.
 */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/**
 * The kill commands a harness saw.
 *
 * @param commands every command the panel sent
 * @returns the kills, in order
 */
export function kills(commands: readonly TerminalCommand[]): readonly TerminalCommand[] {
  return commands.filter((command) => command.name === "terminal.kill");
}

/**
 * Start one terminal on a shared feed.
 *
 * The request is local -- a click -- because that is the only way a panel asks
 * for a session; everything the engine answers is delivered to every panel on the
 * bus, which is the condition being tested.
 *
 * @param harness the panel to start
 * @param bus the shared receivers
 * @param terminalId the id the panel owns
 * @param pid the pid the engine answers with
 */
export function startOnFeed(
  harness: Harness,
  bus: ((signal: TerminalSignal) => void)[],
  terminalId: string,
  pid: number,
): void {
  fireEvent.click(within(harness.container).getByRole("button", { name: /reopen|start/i }));

  act(() => {
    for (const listener of [...bus]) listener({ kind: "spawned", terminalId, pid });
  });
}

/** The panel's screen element: the box the terminal paints into. */
export function screenElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".ui-terminal__screen");

  if (element === null) throw new Error("the panel rendered no screen element");

  return element;
}

/**
 * Dispatch a real paste event carrying `text`.
 *
 * @param text the clipboard text
 * @returns the event, so a test can assert it was stopped
 */
export function dispatchPaste(text: string): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });

  Object.defineProperty(event, "clipboardData", {
    value: { getData: (type: string) => (type === "text/plain" ? text : "") },
  });

  // Dispatched on the *textarea*, which is where the browser delivers a paste
  // and where xterm installs its own handler. Dispatching on the container
  // instead would make the container the event target, so the event would never
  // pass a descendant on the way down -- and a test written that way measures
  // nothing, which is how the first version of this file was wrong.
  const target = screenElement().querySelector("textarea");

  if (target === null) throw new Error("xterm rendered no textarea to paste into");

  target.dispatchEvent(event);

  return event;
}

/**
 * The live `ResizeObserver` callbacks, so a test can make the box change.
 *
 * The stub used to be inert, which made "a resize is reported" unassertable: the
 * panel subscribed to an observer that never called back, and every test passed
 * because nothing was driven rather than because the wiring worked. Recording the
 * callbacks is what turns that into a claim that can fail.
 */
let resizeCallbacks: (() => void)[] = [];

/** Install the two globals jsdom lacks, and reset the recorded resize callbacks. */
export function installPanelTestEnvironment(): void {
  // jsdom implements neither, and xterm calls both while opening.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));

  resizeCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

/** Remove the installed globals and forget the recorded callbacks. */
export function resetPanelTestEnvironment(): void {
  vi.unstubAllGlobals();
  resizeCallbacks = [];
}

/**
 * How many live `ResizeObserver` callbacks the panel installed.
 *
 * @returns the recorded count
 */
export function resizeCallbackCount(): number {
  return resizeCallbacks.length;
}

/**
 * Make the panel's box change, as a dock divider drag would.
 *
 * @returns nothing; the callbacks run synchronously
 */
export function resizeBox(): void {
  for (const callback of [...resizeCallbacks]) callback();
}
