/** @vitest-environment jsdom */
/**
 * The skill reading's first frame: the state a document draws before anything
 * changes, and after its consumer has been built again.
 *
 * What this file pins
 *   The host answers an announcement with the state it already holds, before it
 *   publishes the pair that state belongs to, and it posts again only when
 *   something changes. A store that dropped the state it could not draw yet, or
 *   emptied itself when its consumer released it, would leave `/skill list`
 *   saying "not stated yet" until an unrelated change arrived. The cases below
 *   state the first frame's value in both situations: a state that arrives
 *   before the document knows its pair, and a consumer that is mounted again
 *   over the same pair.
 *
 * What a case may go red on
 *   - a state that arrived before `watch`, which the watch must adopt instead
 *     of waiting for a change;
 *   - a drawing that a release threw away, which the next consumer cannot get
 *     back because the host does not repeat it;
 *   - a pair this document does not show, whose state must not be drawn under
 *     the pair on screen.
 *
 * The second half drives the real entry: `skills.state` goes in through the
 * document's early message listener before any identity, then the panel is
 * opened and `/skill list` reads the declaration the reader never repeated.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import {
  createSkillsStateView,
  UNSTATED_SKILLS_STATE,
  type SkillsStateSnapshot,
} from "../skills-state-view.js";

import { mountPanel, StubResizeObserver } from "./support/panel-document.js";

/** The binding every case below states unless it says otherwise. */
const BINDING = {
  agentId: "agent-alpha",
  conversationId: "conv-alpha",
  homeId: "home-default",
  connectionGeneration: "7",
} as const;

/** One row, in the shape the runtime states it. */
function row(id: string, name: string, description: string) {
  return { id, name, description, source: "project", path: `/skills/${id}.md` };
}

/** What one `skills.state` message may vary. */
interface StateOptions {
  readonly agentId?: string;
  readonly conversationId?: string;
  readonly homeId?: string | null;
  readonly connectionGeneration?: string | null;
  readonly seq?: number;
  readonly phase?: "unstated" | "declared" | "withdrawn" | "unreadable";
  readonly skills?: readonly unknown[];
  readonly repeated?: readonly string[];
  /** Overrides the declaration the message carries; `null` for "stated none". */
  readonly availableSkills?: unknown;
}

/**
 * One message, written the way the host's reader posts it.
 *
 * @param options the fields this case varies
 * @returns the message body
 */
function stateMessage(options: StateOptions = {}): Record<string, unknown> {
  const binding = {
    agentId: options.agentId ?? BINDING.agentId,
    conversationId: options.conversationId ?? BINDING.conversationId,
    homeId: options.homeId === undefined ? BINDING.homeId : options.homeId,
    connectionGeneration:
      options.connectionGeneration === undefined
        ? BINDING.connectionGeneration
        : options.connectionGeneration,
  };
  const phase = options.phase ?? "declared";
  const skills = options.skills ?? [row("alpha", "alpha", "the first skill")];
  const repeated = options.repeated ?? [];
  const target = { agentId: binding.agentId, conversationId: binding.conversationId };
  const declared = phase === "declared" ? { target, skills, repeated } : null;

  return {
    kind: "skills.state",
    agentId: binding.agentId,
    conversationId: binding.conversationId,
    homeId: binding.homeId,
    connectionGeneration: binding.connectionGeneration,
    seq: options.seq ?? 1,
    reading: {
      binding,
      phase,
      connection: 0,
      target: phase === "declared" ? target : null,
      skills: phase === "declared" ? skills : [],
      repeated: phase === "declared" ? repeated : [],
    },
    availableSkills: options.availableSkills === undefined ? declared : options.availableSkills,
  };
}

/** The row names a drawing shows, or `[]` when it shows no list. */
function names(snapshot: SkillsStateSnapshot): string[] {
  return snapshot.declaration?.skills.map((skill) => skill.name) ?? [];
}

describe("a state that arrives before the consumer is watching", () => {
  it("is drawn when watch names the pair it was filed under", () => {
    const view = createSkillsStateView();

    // The host answers the announcement before it publishes the pair: this is
    // the first state the document ever hears, and there is no later one.
    view.receive(stateMessage({ seq: 4, skills: [row("alpha", "alpha", "the first skill")] }));

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);

    view.watch(BINDING.agentId, BINDING.conversationId);

    expect(view.getSnapshot().phase).toBe("declared");
    expect(view.getSnapshot().binding).toEqual(BINDING);
    expect(names(view.getSnapshot())).toEqual(["alpha"]);
  });

  it("does not let a pair the document never shows leak into the one it does", () => {
    const view = createSkillsStateView();

    view.receive(stateMessage({ seq: 3, agentId: "agent-other", conversationId: "conv-other" }));

    view.watch(BINDING.agentId, BINDING.conversationId);

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);
  });

  it("adopts the newest held state for the pair it moves to", () => {
    const view = createSkillsStateView();

    view.watch(BINDING.agentId, BINDING.conversationId);
    view.receive(stateMessage({ seq: 1, skills: [row("alpha", "alpha", "first")] }));

    // A pair the document is not showing yet states a newer list. It must not
    // be drawn under the pair on screen, but it is the first frame of the pair
    // the next watch names.
    view.receive(
      stateMessage({
        seq: 2,
        agentId: "agent-beta",
        conversationId: "conv-beta",
        skills: [row("beta", "beta", "second")],
      }),
    );

    expect(names(view.getSnapshot())).toEqual(["alpha"]);

    view.watch("agent-beta", "conv-beta");

    expect(names(view.getSnapshot())).toEqual(["beta"]);
  });

  it("keeps the sequence floor of the state it adopted", () => {
    const view = createSkillsStateView();

    view.receive(stateMessage({ seq: 5, skills: [row("alpha", "alpha", "the fifth")] }));
    view.watch(BINDING.agentId, BINDING.conversationId);

    view.receive(stateMessage({ seq: 4, skills: [row("beta", "beta", "older")] }));

    expect(names(view.getSnapshot())).toEqual(["alpha"]);

    view.receive(stateMessage({ seq: 6, skills: [row("gamma", "gamma", "newer")] }));

    expect(names(view.getSnapshot())).toEqual(["gamma"]);
  });
});

describe("a consumer that is mounted again", () => {
  it("draws the accepted state as its first frame", () => {
    const view = createSkillsStateView();

    view.watch(BINDING.agentId, BINDING.conversationId);
    view.receive(stateMessage({ seq: 1, skills: [row("alpha", "alpha", "the first skill")] }));

    // The consumer unmounts: the drawing is released, and the host will not
    // state anything again because nothing changed.
    view.unwatch();

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);

    view.watch(BINDING.agentId, BINDING.conversationId);

    expect(view.getSnapshot().phase).toBe("declared");
    expect(names(view.getSnapshot())).toEqual(["alpha"]);
  });

  it("still starts from nothing stated when the pair moves", () => {
    const view = createSkillsStateView();

    view.watch(BINDING.agentId, BINDING.conversationId);
    view.receive(stateMessage({ seq: 1 }));
    view.unwatch();

    view.watch("agent-beta", "conv-beta");

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);
    expect(names(view.getSnapshot())).toEqual([]);
  });

  it("replays the state and not an older one that arrived while it was released", () => {
    const view = createSkillsStateView();

    view.watch(BINDING.agentId, BINDING.conversationId);
    view.receive(stateMessage({ seq: 5, skills: [row("alpha", "alpha", "the fifth")] }));
    view.unwatch();

    // Older news while the consumer is gone: the held state is the newest one,
    // and it is what the rebuilt consumer gets.
    view.receive(stateMessage({ seq: 4, skills: [row("beta", "beta", "older")] }));

    view.watch(BINDING.agentId, BINDING.conversationId);

    expect(names(view.getSnapshot())).toEqual(["alpha"]);
  });

  it("tells a reader that mounts again only when the first frame differs", () => {
    const view = createSkillsStateView();

    view.watch(BINDING.agentId, BINDING.conversationId);
    view.receive(stateMessage({ seq: 1 }));
    view.unwatch();

    let told = 0;

    view.subscribe(() => {
      told += 1;
    });

    // The store was empty after the release, so the replay is a change and the
    // new consumer must be told about it.
    view.watch(BINDING.agentId, BINDING.conversationId);

    expect(told).toBe(1);
  });
});

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the first frame through the real panel", () => {
  it("draws the declaration that arrived before the document knew its conversation", async () => {
    const panel = await mountPanel();

    // What the host does on the announcement: the held state goes first, the
    // pair it was filed under second. No later state is ever posted.
    panel.deliver(
      stateMessage({
        seq: 1,
        skills: [row("alpha", "alpha", "the first skill"), row("beta", "beta", "the second")],
      }),
    );

    await panel.open(BINDING.agentId, BINDING.conversationId);

    panel.type("/skill list");
    panel.submit();

    await waitFor(() => {
      const statuses = Array.from(panel.container.querySelectorAll('[role="status"]'));

      expect(statuses.at(-1)?.textContent).toBe("alpha · the first skill\nbeta · the second");
    });
  });
});
