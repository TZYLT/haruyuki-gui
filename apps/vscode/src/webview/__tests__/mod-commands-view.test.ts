/**
 * Tests for the panel's mod declaration store.
 *
 * What this suite pins
 *   The three answers a page acts on: `null` before anything was stated, the
 *   declared words, and the empty list. A frame for another instance, another
 *   epoch or an older revision is dropped rather than applied, and an unreadable
 *   value is a skew that leaves the last good reading standing.
 */

import { describe, expect, it } from "vitest";

import { createModCommandsView } from "../mod-commands-view.js";

const NAMESPACE = "panel";
const INSTANCE = "mods";

interface FrameOptions {
  readonly selector?: string;
  readonly instanceId?: string;
  readonly revision?: number;
  readonly epoch?: number;
  readonly value?: unknown;
}

function frameOf(options: FrameOptions = {}): string {
  return JSON.stringify({
    t: "session.view",
    body: {
      instanceId: `${NAMESPACE}:${options.instanceId ?? INSTANCE}`,
      selector: options.selector ?? "view.modCommands",
      revision: options.revision ?? 1,
      epoch: options.epoch ?? 0,
      value: options.value ?? {
        target: { agentId: "a", conversationId: "c" },
        connection: 0,
        commands: [{ id: "lab-out", description: "output", usage: "[text]" }],
        blocked: [],
        repeated: [],
      },
    },
  });
}

function viewWithWords() {
  const view = createModCommandsView({ namespace: NAMESPACE });

  view.watch(INSTANCE, "a", "c");

  return view;
}

describe("createModCommandsView", () => {
  it("states nothing until an answer arrives, then publishes the words", () => {
    const view = viewWithWords();

    expect(view.getSnapshot()).toBeNull();

    view.receive(frameOf({}));

    expect(view.getSnapshot()).toEqual([{ id: "lab-out", description: "output", usage: "[text]" }]);
  });

  it("tells an empty declaration apart from no answer", () => {
    const view = viewWithWords();

    view.receive(
      frameOf({ value: { target: {}, connection: 0, commands: [], blocked: [], repeated: [] } }),
    );

    expect(view.getSnapshot()).toEqual([]);
  });

  it("ignores a frame for another instance", () => {
    const view = viewWithWords();

    view.receive(frameOf({ instanceId: "other" }));

    expect(view.getSnapshot()).toBeNull();
  });

  it("ignores another selector and a non-view frame", () => {
    const view = viewWithWords();

    view.receive(frameOf({ selector: "view.tabActivity" }));
    view.receive(JSON.stringify({ t: "content.update", payload: "x" }));

    expect(view.getSnapshot()).toBeNull();
  });

  it("drops an older epoch and an older revision within one epoch", () => {
    const view = viewWithWords();

    view.receive(frameOf({ epoch: 2, revision: 3 }));
    view.receive(frameOf({ epoch: 1, revision: 9 }));
    view.receive(frameOf({ epoch: 2, revision: 2 }));

    expect(view.getSnapshot()?.map((word) => word.id)).toEqual(["lab-out"]);
  });

  it("keeps the last good reading when a value is unreadable", () => {
    const view = viewWithWords();

    view.receive(frameOf({}));
    view.receive(frameOf({ value: { commands: "not-a-list" } }));

    expect(view.getSnapshot()?.map((word) => word.id)).toEqual(["lab-out"]);
  });

  it("clears on unwatch so a released subscription offers nothing", () => {
    const view = viewWithWords();

    view.receive(frameOf({}));
    view.unwatch(INSTANCE);

    expect(view.getSnapshot()).toBeNull();
  });
});
