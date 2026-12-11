// @vitest-environment jsdom
/**
 * The workspace window's rail wiring: the shortcuts, the reset, the widths and
 * the one rule that ties a card move to a rail's visibility.
 *
 * What is mounted and what is faked
 *   The window is mounted whole -- its keyboard listener, its preference hook,
 *   its layout writer and the real `WorkspaceRail` and `WorkspaceRailResize`
 *   are all production code -- on top of a minimal frame that calls the rail
 *   slots the way `AppFrame` does. Everything the window would ask the host for
 *   (the engine's posture, the agent directory, the page hosts) is a fake with a
 *   switchable answer, so a case controls what the reads report and records what
 *   the window wrote.
 *
 * Why the window and not the rails
 *   The rails decide a drop; the window is what turns that drop into a layout
 *   write and, for the structure card only, a visibility change. Neither half is
 *   reachable from the rail's own tests: the rule lives in the window's
 *   `onLayoutChange`, and the shortcuts live in a `document` listener only the
 *   window installs. The structure card crossing into a hidden rail is therefore
 *   dragged for real, and the info-card half is driven through a one-button
 *   rail fixture that reports the same layout change the real rail would.
 *
 * Why the resize cases are here
 *   A rail's width is stored in the layout document by this window's `onResize`,
 *   so the 200-280 clamp is worth checking where the value is written and where
 *   a stored value is read back, not only inside the component.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import type { LayoutDoc } from "@haruyuki/protocol";
import { en, type AppFrameProps } from "@haruyuki/ui";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { DEFAULT_RAIL_VISIBILITY } from "../../shared/channels/settings.js";
import { DEFAULT_LAYOUT } from "../default-layout.js";
import {
  STRUCTURE_CARD_ID,
  WORKSPACE_RAIL_EXTRAS_KEY,
  defaultWorkspaceRailLayout,
  moveWorkspaceRailCard,
  serializeWorkspaceRailLayout,
  type WorkspaceRailLayout,
} from "../workspace-rail-layout.js";
import type { WorkspaceRailProps } from "../workspace-rails.js";
import { WorkspaceWindow } from "../workspace-window.js";

/* ------------------------------------------------------------- the fakes -- */

/** The bridge the window installs, recorded instead of spoken to. */
const wire = vi.hoisted(() => {
  /** One routing function per test, so a case can swap the answers it needs. */
  type Answer = (channel: string, payload: unknown) => Promise<unknown>;

  const calls: { readonly channel: string; readonly payload: unknown }[] = [];
  const refusal: Answer = () => Promise.resolve({ ok: false, reason: "the test wired no answer" });
  let answer: Answer = refusal;

  return {
    calls,
    /** @param next the routing function every later call goes through */
    setAnswer(next: Answer): void {
      answer = next;
    },
    reset(): void {
      calls.length = 0;
      answer = refusal;
    },
    /** @param channel the channel to filter by @returns its payloads, oldest first */
    payloads(channel: string): unknown[] {
      return calls.filter((call) => call.channel === channel).map((call) => call.payload);
    },
    bridge: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        calls.push({ channel, payload });
        return answer(channel, payload);
      },
      on(): () => void {
        return () => undefined;
      },
    },
  };
});

/** The engine's posture: a settled workspace, so no first-run dialog opens. */
const gate = vi.hoisted(() => {
  const snapshot = { workspace: { phase: "ready" } };

  return {
    runtimeGate: {
      subscribe: () => () => undefined,
      get: () => snapshot,
      retryFirstRun: () => undefined,
      setFailure: () => undefined,
      clearFailure: () => undefined,
    },
  };
});

/** The agent rail's own state, reduced to what the window passes through. */
const nav = vi.hoisted(() => ({
  agentId: "agent-alpha",
  creating: false,
  snapshot: { state: { status: "idle" }, currentAgentId: null },
  create: () => Promise.resolve(),
  render: () => null,
  select: () => undefined,
  refreshAgents: () => undefined,
}));

/**
 * The rail fixture.
 *
 * `null` mounts the production rail; a function replaces it for one case. The
 * window's content carries no info cards, so the "an info card landing on a
 * hidden rail must not reveal it" half cannot be produced through the real rail;
 * the fixture reports the layout change the real rail would and leaves the rule
 * under test untouched.
 */
/** A stand-in for one rail: it reports the layout change the real rail would. */
type RailFixture = (props: WorkspaceRailProps) => ReactElement;

const rails = vi.hoisted(() => ({ fixture: null as RailFixture | null }));

/**
 * The minimal frame the window's rail slots are rendered into.
 *
 * `AppFrame` is the only thing replaced: it is the dock and the page chrome, and
 * none of the behaviour under test lives there. The window still supplies the
 * two rail nodes through the same `workspace` callback the real frame calls, so
 * what is mounted below it is the production window and the production rail.
 */
const host = vi.hoisted(() => ({
  appFrame: undefined as unknown as (props: AppFrameProps) => ReactElement,
}));

vi.mock("../boot.js", () => ({ shellBridge: wire.bridge }));
vi.mock("../runtime-wiring.js", () => ({
  runtimeGate: gate.runtimeGate,
  engineReady: { subscribe: () => () => undefined, get: () => true },
}));
vi.mock("../workspace-navigation.js", () => ({ useWorkspaceNavigation: () => nav }));
vi.mock("../workspace-agent-header.js", () => ({ WorkspaceAgentSwitcher: () => null }));
vi.mock("../settings-page-host.js", () => ({
  openConversationPage: () => undefined,
  openSettingsPage: () => undefined,
}));
vi.mock("../about-page.js", () => ({ AboutPage: () => null }));
vi.mock("../boundaries.js", () => ({
  DraftShareBoundary: (props: { readonly children: ReactElement }): ReactElement => props.children,
  DesktopPageScope: (props: { readonly children: ReactElement }): ReactElement => props.children,
}));
vi.mock("../workspace-overlays.js", () => ({ WorkspaceOverlays: () => null }));
vi.mock("../frame-registry.js", () => ({ frameRegistry: { get: () => undefined } }));
vi.mock("../workspace-rails.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../workspace-rails.js")>();
  const react = await import("react");

  return {
    ...actual,
    WorkspaceRail: (props: WorkspaceRailProps): unknown => {
      const fixture = rails.fixture;
      return fixture !== null && props.side === "left"
        ? fixture(props)
        : react.createElement(actual.WorkspaceRail, props);
    },
  };
});
vi.mock("@haruyuki/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@haruyuki/ui")>();

  return { ...actual, AppFrame: (props: AppFrameProps) => host.appFrame(props) };
});

host.appFrame = (props: AppFrameProps): ReactElement => {
  const slots = props.workspace;
  const actions = {
    openConversation: () => undefined,
    isConversationOpen: () => false,
    openPage: () => undefined,
  };

  return (
    <div data-testid="frame-host">
      {slots?.renderRail("left", actions)}
      <div data-testid="workspace-rails-center" />
      {slots?.renderRail("right", actions)}
    </div>
  );
};

/* ------------------------------------------------------------ the fixture -- */

/** The page area, as the rail drag measures it: two 256px slots either end. */
const LEFT_SLOT = { left: 0, top: 0, width: 256, height: 600 };
const RIGHT_SLOT = { left: 744, top: 0, width: 256, height: 600 };

/** Where a drag is released for "the right rail". */
const OVER_RIGHT = { x: 900, y: 300 };
/** Where a drag is released for "the left rail". */
const OVER_LEFT = { x: 100, y: 300 };

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** @param element the element to give a box @param box the box to report */
function stubBox(element: Element, box: Box): void {
  element.getBoundingClientRect = () =>
    ({
      ...box,
      right: box.left + box.width,
      bottom: box.top + box.height,
      x: box.left,
      y: box.top,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** Give the mounted rails and their cards the boxes jsdom does not report. */
function stubGeometry(): void {
  stubBox(screen.getByTestId("workspace-rails-slot-left"), LEFT_SLOT);
  stubBox(screen.getByTestId("workspace-rails-slot-right"), RIGHT_SLOT);

  for (const side of ["left", "right"] as const) {
    const rail = screen.getByTestId(`workspace-rails-rail-${side}`);
    const cards = within(rail).queryAllByRole("article");
    cards.forEach((card, position) => {
      stubBox(card, {
        left: side === "left" ? 8 : 752,
        top: 20 + position * 120,
        width: 240,
        height: 100,
      });
    });
  }
}

/**
 * Dispatch a drag event carrying a pointer position.
 *
 * `fireEvent` builds the event from jsdom's shims, which drop `clientX`/
 * `clientY`; the production handlers read them from the native event, so the
 * event is built here and the coordinates are put on it directly.
 *
 * @param type the drag event to dispatch
 * @param x the pointer's viewport x
 * @param y the pointer's viewport y
 */
function dispatchDrag(type: "dragover" | "drop", x: number, y: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });

  act(() => {
    document.body.dispatchEvent(event);
  });
}

/** Dispatch a pointer event carrying the fields the resize handler reads. */
function dispatchPointer(
  element: Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  x: number,
): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: 100 });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "button", { value: 0 });

  act(() => {
    element.dispatchEvent(event);
  });
}

/** Let every settled promise and the React update it queued land. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** @param side a side name @returns the rail element for it */
function rail(side: "left" | "right"): HTMLElement {
  return screen.getByTestId(`workspace-rails-rail-${side}`);
}

/** @param side a side name @returns whether the rail is drawn */
function railVisible(side: "left" | "right"): boolean {
  return rail(side).getAttribute("data-visible") === "true";
}

/** @param calls the recorded layout writes @returns the extras of the last one */
function lastExtras(calls: readonly { readonly doc: LayoutDoc }[]): Record<string, unknown> {
  const call = calls[calls.length - 1];
  if (call === undefined) throw new Error("the window wrote no layout");

  return call.doc.extras ?? {};
}

/** @param extras a layout document's extras bag @returns it with a rail layout */
function withRails(
  layout: WorkspaceRailLayout,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ...extra, [WORKSPACE_RAIL_EXTRAS_KEY]: serializeWorkspaceRailLayout(layout) };
}

/** @param extras the document's extras bag @returns a document holding them */
function documentWith(extras: Record<string, unknown>): LayoutDoc {
  return { ...DEFAULT_LAYOUT, extras };
}

/** The documents the window asked the shell to save, oldest first. */
interface SaveLog {
  readonly calls: { readonly doc: LayoutDoc }[];
}

/** @returns an empty save log */
function saveLog(): SaveLog {
  return { calls: [] };
}

/**
 * The shell's half of the window: it owns the document and re-renders with each
 * one the window saves, the way the layout store does in production.
 *
 * Without that round trip the window is a controlled view of a document that
 * never changes, and a value the window writes -- a rail width, a moved card --
 * would never reach the render.
 */
function Harness(props: { readonly initial: LayoutDoc; readonly log: SaveLog }): ReactElement {
  const [doc, setDoc] = useState(props.initial);

  return (
    <WorkspaceWindow
      doc={doc}
      revision={1}
      initialAgentId="agent-alpha"
      startRequest={null}
      save={(next) => {
        props.log.calls.push({ doc: next });
        setDoc(next);
        return Promise.resolve(true);
      }}
      retrySave={() => Promise.resolve(false)}
      saveFailed={false}
      loadConversations={async () => ({ ok: true as const, rows: [], next: null })}
    />
  );
}

/**
 * Mount the window over a document.
 *
 * @param doc the layout document the window is handed
 * @param log the save log the harness writes into
 * @returns the mounted container
 */
function mount(doc: LayoutDoc, log: SaveLog): ReturnType<typeof render> {
  return render(<Harness initial={doc} log={log} />);
}

/** The preferences this window boots from: the left rail shown, the right hidden. */
const STORED = { leftHidden: false, rightHidden: true };

/** Answer every preference read with one value and let the write succeed. */
function answerPrefs(value = STORED): void {
  wire.setAnswer((channel, payload) => {
    void payload;
    if (channel === BRIDGE_CHANNEL_NAMES.prefsState)
      return Promise.resolve({ ok: true, rails: value });
    if (channel === BRIDGE_CHANNEL_NAMES.prefsSave) return Promise.resolve({ ok: true });
    return Promise.resolve({ ok: false, reason: "not wired" });
  });
}

/** @returns the rails the bridge was asked to save, oldest first */
function savedRails(): unknown[] {
  return wire.payloads(BRIDGE_CHANNEL_NAMES.prefsSave).map((payload) => {
    return (payload as { readonly rails?: unknown }).rails;
  });
}

/**
 * @param log the window's save log
 * @param side the rail to read
 * @returns the card ids the last written document has on that side
 */
function writtenSide(log: SaveLog, side: "left" | "right"): string[] {
  const extras = lastExtras(log.calls);
  const stored = extras[WORKSPACE_RAIL_EXTRAS_KEY] as
    | {
        readonly left?: readonly { readonly id: string }[];
        readonly right?: readonly { readonly id: string }[];
      }
    | undefined;

  return (stored?.[side] ?? []).map((card) => card.id);
}

/**
 * Mount one window and keep its save log reachable from the assertions.
 *
 * @param doc the document to mount with
 * @returns the recorded writes
 */
async function mountFor(doc: LayoutDoc): Promise<SaveLog> {
  const log = saveLog();
  answerPrefs();
  mount(doc, log);
  await flush();

  return log;
}

const READ = BRIDGE_CHANNEL_NAMES.prefsState;
const SAVE = BRIDGE_CHANNEL_NAMES.prefsSave;

/* ------------------------------------------------------------- the cases -- */

describe("WorkspaceWindow rails", () => {
  beforeEach(() => {
    wire.reset();
    rails.fixture = null;
    // jsdom has no pointer capture; the resize handle asks for it on press.
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
      configurable: true,
      value: () => undefined,
    });
  });

  it("boots from the stored visibility and shows the rail it names", async () => {
    await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));

    expect(wire.payloads(READ)).toEqual([{ rails: true, agentId: "agent-alpha" }]);
    expect(railVisible("left")).toBe(true);
    expect(railVisible("right")).toBe(false);
    expect(savedRails()).toEqual([]);
  });

  it("writes the layout and reveals the hidden rail when the structure card is dropped on it", async () => {
    // The structure group starts on the left and the right rail is hidden. A
    // release over the right rail moves the card; leaving the rail hidden would
    // take the whole navigation off screen with it.
    const log = await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    stubGeometry();

    fireEvent.dragStart(screen.getByTestId(`workspace-rails-grip-${STRUCTURE_CARD_ID}`));
    dispatchDrag("dragover", OVER_RIGHT.x, OVER_RIGHT.y);
    dispatchDrag("drop", OVER_RIGHT.x, OVER_RIGHT.y);
    await flush();

    expect(writtenSide(log, "right")).toEqual(["files", STRUCTURE_CARD_ID]);
    expect(writtenSide(log, "left")).toEqual(["context", "memory", "concurrency"]);
    expect(savedRails()).toEqual([{ ...DEFAULT_RAIL_VISIBILITY, rightHidden: false }]);
    expect(railVisible("right")).toBe(true);
    expect(railVisible("left")).toBe(true);
    expect(screen.getByTestId(`workspace-rails-card-${STRUCTURE_CARD_ID}`)).toBeDefined();
    expect(log.calls).toHaveLength(1);
  });

  it("writes the layout but leaves a visible rail visible when the structure card lands there", async () => {
    await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    stubGeometry();

    // The left rail is already visible: moving within it is a reorder, not a
    // reason to write a preference at all.
    fireEvent.dragStart(screen.getByTestId(`workspace-rails-grip-${STRUCTURE_CARD_ID}`));
    dispatchDrag("drop", OVER_LEFT.x, OVER_LEFT.y);
    await flush();

    expect(savedRails()).toEqual([]);
  });

  it("leaves a hidden rail hidden when an info card lands on it", async () => {
    // Production passes `infoCards: []`, so the only way an info card can reach
    // this rule is a fixture reporting the move. The rule is the window's.
    const layout = defaultWorkspaceRailLayout(["usage"]);
    rails.fixture = (props: WorkspaceRailProps): ReactElement => (
      <button
        type="button"
        data-testid="rail-fixture-move-usage"
        onClick={() => {
          props.onLayoutChange(moveWorkspaceRailCard(props.layout, "usage", "right"));
        }}
      />
    );

    const log = await mountFor(documentWith(withRails(layout)));
    await userEvent.setup().click(screen.getByTestId("rail-fixture-move-usage"));
    await flush();

    expect(writtenSide(log, "right")).toEqual(["files", "usage"]);
    expect(savedRails()).toEqual([]);
    expect(railVisible("right")).toBe(false);
  });

  it("hides the left rail on Ctrl+B and shows it again on Ctrl+B", async () => {
    await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));

    fireEvent.keyDown(document, { key: "b", ctrlKey: true });
    await flush();

    expect(savedRails()).toEqual([{ ...STORED, leftHidden: true }]);
    expect(railVisible("left")).toBe(false);

    fireEvent.keyDown(document, { key: "b", ctrlKey: true });
    await flush();

    expect(savedRails()).toEqual([
      { ...STORED, leftHidden: true },
      { ...STORED, leftHidden: false },
    ]);
    expect(railVisible("left")).toBe(true);
  });

  it("toggles the right rail on Ctrl+Shift+B and leaves the left alone", async () => {
    await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    expect(railVisible("right")).toBe(false);

    fireEvent.keyDown(document, { key: "B", ctrlKey: true, shiftKey: true });
    await flush();

    expect(savedRails()).toEqual([{ ...STORED, rightHidden: false }]);
    expect(railVisible("right")).toBe(true);
    expect(railVisible("left")).toBe(true);
  });

  it("ignores the rail shortcut without a modifier and with Alt held", async () => {
    await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));

    fireEvent.keyDown(document, { key: "b" });
    fireEvent.keyDown(document, { key: "b", ctrlKey: true, altKey: true });
    fireEvent.keyDown(document, { key: "b", ctrlKey: true, repeat: true });
    await flush();

    expect(savedRails()).toEqual([]);
    expect(railVisible("left")).toBe(true);
  });

  it("resets the rail layout and the rail visibility together", async () => {
    const log = await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: en["page.workspace.more"] }));
    await user.click(screen.getByRole("menuitem", { name: en["page.topbar.resetLayout"] }));
    await user.click(await screen.findByRole("button", { name: en["page.topbar.resetConfirm"] }));
    await flush();

    // The stored rail layout is dropped, so the next read falls back to the
    // default arrangement rather than rewriting what the person had.
    expect(lastExtras(log.calls)[WORKSPACE_RAIL_EXTRAS_KEY]).toBeUndefined();
    expect(savedRails()).toEqual([{ ...DEFAULT_RAIL_VISIBILITY }]);
  });

  it("clamps a dragged rail width into 200-280 and writes the clamped value", async () => {
    const log = await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    const handle = screen.getByRole("separator", {
      name: `${en["page.workspace.resizeSidebar"]}: ${en["page.frame.sideRail.left"]}`,
    });
    expect(handle.getAttribute("aria-valuenow")).toBe("240");

    // The left rail grows to the right: +200px would be 440, so the maximum wins.
    dispatchPointer(handle, "pointerdown", 400);
    dispatchPointer(handle, "pointermove", 600);
    expect(handle.getAttribute("aria-valuenow")).toBe("280");
    dispatchPointer(handle, "pointerup", 600);
    await flush();

    // `serializeWorkspaceRailLayout` spreads the layout's extras into the stored
    // value, so the width is a field of it rather than a nested bag.
    const written = lastExtras(log.calls)[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>;
    expect(written["leftWidth"]).toBe(280);
    expect(rail("left").getAttribute("data-width")).toBe("280");
  });

  it("clamps a rail dragged below its minimum to 200", async () => {
    const log = await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    const handle = screen.getByRole("separator", {
      name: `${en["page.workspace.resizeSidebar"]}: ${en["page.frame.sideRail.left"]}`,
    });

    dispatchPointer(handle, "pointerdown", 400);
    dispatchPointer(handle, "pointermove", 0);
    expect(handle.getAttribute("aria-valuenow")).toBe("200");
    dispatchPointer(handle, "pointerup", 0);
    await flush();

    const written = lastExtras(log.calls)[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>;
    expect(written["leftWidth"]).toBe(200);
  });

  it("moves the width by eight pixels on an arrow key, and to the limits on Home and End", async () => {
    const log = await mountFor(documentWith(withRails(defaultWorkspaceRailLayout())));
    const handle = screen.getByRole("separator", {
      name: `${en["page.workspace.resizeSidebar"]}: ${en["page.frame.sideRail.left"]}`,
    });

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    await flush();
    expect(
      (lastExtras(log.calls)[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>)["leftWidth"],
    ).toBe(248);

    const end = screen.getByRole("separator", {
      name: `${en["page.workspace.resizeSidebar"]}: ${en["page.frame.sideRail.left"]}`,
    });
    fireEvent.keyDown(end, { key: "End" });
    await flush();
    expect(
      (lastExtras(log.calls)[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>)["leftWidth"],
    ).toBe(280);

    fireEvent.keyDown(end, { key: "Home" });
    await flush();
    expect(
      (lastExtras(log.calls)[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>)["leftWidth"],
    ).toBe(200);
  });

  it("reads a stored width back through the same clamp", async () => {
    const tooWide = defaultWorkspaceRailLayout();
    await mountFor(documentWith(withRails({ ...tooWide, extras: { leftWidth: 500 } })));

    expect(rail("left").getAttribute("data-width")).toBe("280");
  });

  it("reads a stored width below the minimum back through the same clamp", async () => {
    const tooNarrow = defaultWorkspaceRailLayout();
    await mountFor(documentWith(withRails({ ...tooNarrow, extras: { leftWidth: 40 } })));

    expect(rail("left").getAttribute("data-width")).toBe("200");
  });
});
