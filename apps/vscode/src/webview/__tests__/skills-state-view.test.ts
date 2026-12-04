/** @vitest-environment jsdom */
/**
 * The skill reading the panel draws: the store's own rules, and the chain from
 * the host's message to the line a reader sees.
 *
 * What the first half pins
 *   One message family, four answers: nothing stated, a stated list, a stated
 *   zero and a replacement. Beside them, the two filters the store exists for --
 *   a state addressed to a pair this document has left, and a state whose
 *   sequence is not newer than the one already drawn -- and the window rule: a
 *   home switch or a restarted engine restates the list, and no row of the old
 *   window survives into the new one. A half-frame is a skew, so the last good
 *   reading stands rather than being cleared by a value nobody understood.
 *
 * What the second half pins
 *   The chain, driven the way the panel is mounted: the real entry, the real
 *   composer, the real command table and the real skill transport behind them.
 *   `skills.state` goes in through the window, the store reads it, the transport
 *   carries `availableSkills`, and `/skill list` draws the answer -- which is
 *   the only proof that the store's value reaches a reader at all.
 */

import { act, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import type { ConversationCommandTransport } from "@haruyuki/ui";

import {
  createSkillsStateView,
  UNSTATED_SKILLS_STATE,
  type SkillsDeclaration,
  type SkillsStatePhase,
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
  readonly phase?: SkillsStatePhase;
  readonly skills?: readonly unknown[];
  readonly repeated?: readonly string[];
  /** Overrides the declaration the message carries; `null` for "stated none". */
  readonly availableSkills?: unknown;
  /** Overrides the reading's own binding half; `null` is a released binding. */
  readonly filedBinding?: unknown;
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
      binding: options.filedBinding === undefined ? binding : options.filedBinding,
      phase,
      connection: 0,
      target: phase === "declared" ? target : null,
      skills: phase === "declared" ? skills : [],
      repeated: phase === "declared" ? repeated : [],
    },
    availableSkills: options.availableSkills === undefined ? declared : options.availableSkills,
  };
}

/** One state that reports a binding the host has released, as it posts it. */
function releasedClear(conversationId: string, seq: number): Record<string, unknown> {
  return {
    ...stateMessage({
      seq,
      conversationId,
      phase: "unstated",
      filedBinding: null,
    }),
    availableSkills: null,
  };
}

/** A view already following the binding every case states. */
function watching(): ReturnType<typeof createSkillsStateView> {
  const view = createSkillsStateView();

  view.watch(BINDING.agentId, BINDING.conversationId);

  return view;
}

/** The row names a snapshot draws, or `[]` when it draws no list. */
function names(snapshot: SkillsStateSnapshot): string[] {
  return snapshot.declaration?.skills.map((skill) => skill.name) ?? [];
}

describe("createSkillsStateView", () => {
  it("states nothing until the host says anything", () => {
    const view = createSkillsStateView();

    view.watch(BINDING.agentId, BINDING.conversationId);

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);
  });

  it("publishes the declaration the host states for the pair", () => {
    const view = watching();

    view.receive(stateMessage());

    expect(view.getSnapshot().phase).toBe("declared");
    expect(view.getSnapshot().binding).toEqual(BINDING);
    expect(names(view.getSnapshot())).toEqual(["alpha"]);
    expect(view.getSnapshot().declaration?.skills[0]?.description).toBe("the first skill");
  });

  it("tells a stated zero apart from no statement", () => {
    const view = watching();

    view.receive(stateMessage({ skills: [] }));

    const stated = view.getSnapshot();

    expect(stated.phase).toBe("declared");
    expect(stated.declaration).not.toBeNull();
    expect(stated.declaration?.skills).toEqual([]);
    expect(names(stated)).toEqual([]);
  });

  it("replaces the list rather than appending to it", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1, skills: [row("alpha", "alpha", "first")] }));
    view.receive(stateMessage({ seq: 2, skills: [row("beta", "beta", "second")] }));

    expect(names(view.getSnapshot())).toEqual(["beta"]);
    expect(view.getSnapshot().declaration?.skills).toHaveLength(1);
  });

  it("ignores a state addressed to a pair this document does not show", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1 }));

    // The other pair states a higher number, so accepting its state would be
    // wrong twice: its list on screen, and its number as this pair's floor.
    view.receive(stateMessage({ seq: 9, agentId: "agent-other" }));

    expect(names(view.getSnapshot())).toEqual(["alpha"]);

    // This pair's next state is still accepted, which proves the other pair's
    // number was never adopted as the floor.
    view.receive(stateMessage({ seq: 2, skills: [row("beta", "beta", "second")] }));

    expect(names(view.getSnapshot())).toEqual(["beta"]);
  });

  it("ignores the clear the host addresses to a binding it just released", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1 }));
    view.receive(releasedClear("conv-left", 2));

    expect(view.getSnapshot().phase).toBe("declared");
    expect(names(view.getSnapshot())).toEqual(["alpha"]);
  });

  it("drops a state whose sequence is not greater than the one drawn", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 5 }));
    view.receive(stateMessage({ seq: 5, skills: [row("beta", "beta", "second")] }));
    view.receive(stateMessage({ seq: 4, skills: [row("gamma", "gamma", "third")] }));

    expect(names(view.getSnapshot())).toEqual(["alpha"]);

    view.receive(stateMessage({ seq: 6, skills: [row("delta", "delta", "fourth")] }));

    expect(names(view.getSnapshot())).toEqual(["delta"]);
  });

  it("replaces the whole declaration when the window moves", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1, skills: [row("alpha", "alpha", "first")] }));
    // A home switch, or a restarted child: the same pair under a new activation.
    view.receive(
      stateMessage({
        seq: 2,
        homeId: "home-other",
        connectionGeneration: "1",
        skills: [row("beta", "beta", "second")],
      }),
    );

    expect(names(view.getSnapshot())).toEqual(["beta"]);
    expect(view.getSnapshot().binding?.homeId).toBe("home-other");
    expect(view.getSnapshot().binding?.connectionGeneration).toBe("1");
  });

  it("keeps the last good reading when the two halves of a message disagree", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1 }));

    // A declared reading with no declaration, a declaration on a withdrawn
    // reading, and a row that is not a row: all three are skews.
    view.receive(stateMessage({ seq: 2, availableSkills: null }));
    view.receive(
      stateMessage({
        seq: 3,
        phase: "withdrawn",
        availableSkills: {
          target: { agentId: BINDING.agentId, conversationId: BINDING.conversationId },
          skills: [row("beta", "beta", "second")],
          repeated: [],
        },
      }),
    );
    view.receive(stateMessage({ seq: 4, skills: [{ id: "beta" }] }));

    expect(names(view.getSnapshot())).toEqual(["alpha"]);
  });

  it("starts from nothing stated when the pair moves", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1 }));
    view.watch("agent-beta", "conv-beta");

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);

    // The old pair's next state is not news about the new one, however new its
    // sequence is.
    view.receive(stateMessage({ seq: 9, skills: [row("gamma", "gamma", "third")] }));

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);
  });

  it("clears on unwatch so a released subscription offers nothing", () => {
    const view = watching();

    view.receive(stateMessage({ seq: 1 }));
    view.unwatch();

    expect(view.getSnapshot()).toBe(UNSTATED_SKILLS_STATE);
  });

  it("does not tell its readers about a state it already draws", () => {
    const view = watching();
    let told = 0;

    view.subscribe(() => {
      told += 1;
    });

    view.receive(stateMessage({ seq: 1 }));
    view.receive(stateMessage({ seq: 2 }));

    expect(told).toBe(1);
  });

  it("hands the command surface the value its own transport field takes", () => {
    const view = watching();

    view.receive(stateMessage());

    const declared: ConversationCommandTransport["availableSkills"] =
      view.getSnapshot().declaration;

    expect(declared).toEqual<SkillsDeclaration>({
      target: { agentId: BINDING.agentId, conversationId: BINDING.conversationId },
      skills: [row("alpha", "alpha", "the first skill")],
      repeated: [],
    });
  });
});

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the skill reading in the panel", () => {
  it("carries a state to /skill list, and every one of its four answers", async () => {
    const panel = await mountPanel();

    await panel.open(BINDING.agentId, BINDING.conversationId);

    /**
     * The line the page draws for the command it just ran.
     *
     * The command receipt is the last status region the feedback component
     * mounts: the ones before it are the transcript's own empty state and the
     * reload receipt, neither of which this command touches.
     *
     * @returns the receipt text, or the empty string when none is drawn
     */
    function commandLine(): string {
      const statuses = Array.from(panel.container.querySelectorAll('[role="status"]'));

      return statuses.at(-1)?.textContent ?? "";
    }

    /**
     * Deliver one state, let the drawing settle, then ask the composer for the
     * listing and wait for the line it draws.
     *
     * The store is fed by a window message, so the page's copy of the transport
     * is one render behind until the update is flushed; `act` is that flush. The
     * receipt is read after the run settles, because the page draws its pending
     * line first and the answer on the next render.
     *
     * @param message the state the host posts
     * @param expected the line the reader should end up with
     */
    async function ask(message: unknown, expected: string): Promise<void> {
      await act(async () => {
        panel.deliver(message);
      });

      panel.type("/skill list");
      panel.submit();

      await waitFor(() => {
        expect(commandLine()).toBe(expected);
      });
    }

    // 1. Nothing stated: the runtime has not answered, which is not "none".
    await ask(
      stateMessage({ seq: 1, phase: "unstated" }),
      panel.t("page.composer.slashSkillsUnstated"),
    );

    // 2. A stated list: the rows the runtime declared, in its own order.
    await ask(stateMessage({ seq: 2, skills: [row("alpha", "alpha", "first")] }), "alpha · first");

    // 3. A replacement: the second declaration replaces the first whole.
    await ask(
      stateMessage({
        seq: 3,
        skills: [row("beta", "beta", "second"), row("gamma", "gamma", "third")],
      }),
      "beta · second\ngamma · third",
    );

    // 4. A stated zero: the runtime declared none, which is not "not stated".
    await ask(stateMessage({ seq: 4, skills: [] }), panel.t("page.composer.slashSkillsEmpty"));

    // The two filters, end to end: a state older than the one drawn, and a
    // clear addressed to a pair this panel does not show, are both dropped, so
    // the line the reader gets is still the one the drawn reading states.
    await ask(
      stateMessage({ seq: 2, skills: [row("delta", "delta", "fourth")] }),
      panel.t("page.composer.slashSkillsEmpty"),
    );
    await ask(releasedClear("conv-left", 9), panel.t("page.composer.slashSkillsEmpty"));
  });
});
