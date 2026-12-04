// @vitest-environment jsdom
/**
 * The skills section a conversation page's command slot carries.
 *
 * What this file is about
 *   The store beside it already proves how a frame is read. This case proves the
 *   shell's half: the section the composition helper spreads into the command
 *   slot must carry the declaration as the shared listing takes it, an absence
 *   must arrive as `null` rather than as an empty list, and a binding change must
 *   empty the section before the new subscription answers.
 *
 * What a case may go red on
 *   - a page that draws "no skills" for a runtime that never stated a list;
 *   - a page that draws the previous conversation's list after a rebind;
 *   - a subtree mounted without the provider that reads another window's reading.
 *
 * The frames below are synthetic `session.view` answers, shaped exactly as the
 * core child emits one; the store and the section are the shipped ones.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { useConversationTransport } from "@haruyuki/ui";

import type { ConversationHistoryReply } from "../../shared/bridge.js";
import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  AvailableSkillsProvider,
  useAvailableSkillsSection,
  withAvailableSkills,
  type AvailableSkillsSection,
} from "../available-skills-transport.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";
import type { SessionCommandPorts } from "../workspace-session-command-transport.js";
import {
  createWorkspaceAvailableSkills,
  type AvailableSkillsBinding,
  type WorkspaceAvailableSkills,
} from "../workspace-available-skills.js";

/** The conversation this pane shows. */
const CONVERSATION = "conversation-1";

/** The owner the window settled on. */
const OWNER = "agent-alpha";

/** The home and activation the window bound. */
const DRAFT_HOME = { home: "dh-0123456789abcdef", generation: 2 };

/** The binding the pane's reading is filed under. */
const BINDING: AvailableSkillsBinding = {
  agentId: OWNER,
  conversationId: CONVERSATION,
  homeId: DRAFT_HOME.home,
  connectionGeneration: String(DRAFT_HOME.generation),
};

/** One declaration a runtime could state. */
const DECLARED = [
  {
    id: "release-notes",
    name: "Release notes",
    description: "Draft a release note from the change log.",
    source: "project",
    path: "/skills/release-notes/SKILL.md",
  },
] as const;

/**
 * The `session.view` frame text the core child would emit for one subscription.
 *
 * @param instanceId the subscription the answer belongs to
 * @param value fields to restate on the selector's answer, or `null` to withdraw
 * @param revision the store revision the answer was stated at
 * @returns the serialized frame
 */
function viewFrame(instanceId: string, value: unknown = {}, revision = 1): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId,
      selector: "view.availableSkills",
      epoch: 0,
      revision,
      value:
        value === null
          ? null
          : {
              connection: 0,
              target: { agentId: OWNER, conversationId: CONVERSATION },
              skills: DECLARED,
              repeated: [],
              ...(value as Record<string, unknown>),
            },
    },
    reqId: "synthetic-1",
  });
}

/** What one mounted subtree read. */
interface Received {
  section: AvailableSkillsSection | undefined;
}

/** A page stub that records the section its slot takes. */
function Probe({ sink }: { readonly sink: Received }): ReactElement {
  sink.section = useAvailableSkillsSection();

  return <span>probe</span>;
}

/**
 * Mount one probe, inside the provider when a store is given.
 *
 * @param store the pane's skill reading, or `null` for a bare subtree
 * @returns the sink the case reads
 */
async function mount(store: WorkspaceAvailableSkills | null): Promise<Received> {
  const sink: Received = { section: undefined };

  render(
    store === null ? (
      <Probe sink={sink} />
    ) : (
      <AvailableSkillsProvider wiring={store}>
        <Probe sink={sink} />
      </AvailableSkillsProvider>
    ),
  );

  await act(async () => {
    await Promise.resolve();
  });

  return sink;
}

/**
 * Build one pane's store over a bridge that records the frames it submits.
 *
 * @returns the store, the instance id it subscribes with and what it submitted
 */
function makeStore(): {
  readonly store: WorkspaceAvailableSkills;
  readonly instanceId: string;
  readonly frames: string[];
} {
  const frames: string[] = [];
  const instanceId = "pane-available-skills";

  const store = createWorkspaceAvailableSkills({
    invoke: (channel: string, payload?: unknown) => {
      if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit && typeof payload === "string") {
        frames.push(payload);
      }

      return Promise.resolve({ ok: true });
    },
    instanceId,
    log: () => undefined,
  });

  return { store, instanceId, frames };
}

/** The subscription id the last submit frame named, failing a case when absent. */
function subscribedId(frames: readonly string[]): string {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = JSON.parse(frames[index] ?? "{}") as {
      t?: unknown;
      body?: { instanceId?: unknown };
    };

    if (frame.t === "session.subscribe" && typeof frame.body?.instanceId === "string") {
      return frame.body.instanceId;
    }
  }

  throw new Error("the store submitted no subscription");
}

describe("the skills section a page's command slot takes", () => {
  it("offers null until the runtime states a list", async () => {
    // Red when: a page that never heard an answer draws "no skills installed".
    const { store } = makeStore();
    const sink = await mount(store);

    expect(sink.section?.availableSkills).toBeNull();
  });

  it("carries the stated list as the shared listing takes it", async () => {
    // Red when: the section needs a translation this shell cannot give, which is
    // how a page ends up drawing a second, differently spelled list.
    const { store, instanceId } = makeStore();
    const sink = await mount(store);

    await act(async () => {
      store.watch(BINDING);
    });

    await act(async () => {
      store.receive(viewFrame(instanceId));
    });

    expect(sink.section?.availableSkills).toEqual({
      target: { agentId: OWNER, conversationId: CONVERSATION },
      skills: DECLARED,
      repeated: [],
    });
  });

  it("keeps 'stated none' a declaration and a withdrawal an absence", async () => {
    // Red when: the two are drawn the same way on the command slot.
    const { store, instanceId } = makeStore();
    const sink = await mount(store);

    await act(async () => {
      store.watch(BINDING);
    });

    await act(async () => {
      store.receive(viewFrame(instanceId, { skills: [] }));
    });

    expect(sink.section?.availableSkills).toEqual({
      target: { agentId: OWNER, conversationId: CONVERSATION },
      skills: [],
      repeated: [],
    });

    await act(async () => {
      store.receive(viewFrame(instanceId, null, 2));
    });

    expect(sink.section?.availableSkills).toBeNull();
  });

  it("empties the section before another binding's subscription answers", async () => {
    // Red when: the previous conversation's list stays on screen after a rebind.
    const { store, instanceId, frames } = makeStore();
    const sink = await mount(store);

    await act(async () => {
      store.watch(BINDING);
    });

    await act(async () => {
      store.receive(viewFrame(instanceId));
    });

    expect(sink.section?.availableSkills).not.toBeNull();

    const other: AvailableSkillsBinding = { ...BINDING, conversationId: "conversation-2" };

    await act(async () => {
      store.watch(other);
    });

    expect(JSON.parse(frames.at(-1) ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: { params: { agentId: OWNER, conversationId: "conversation-2" } },
    });
    expect(sink.section?.availableSkills).toBeNull();

    // A frame the previous binding's subscription was answered with is not this
    // binding's answer.
    await act(async () => {
      store.receive(viewFrame(instanceId));
    });

    expect(sink.section?.availableSkills).toBeNull();
  });

  it("offers null to a subtree mounted without the provider", async () => {
    // Red when: a bare page reads a reading nobody provided it.
    const sink = await mount(null);

    expect(sink.section?.availableSkills).toBeNull();
  });
});

describe("the slot a host builds", () => {
  it("stamps the field even when there is no declaration", () => {
    // Red when: an unwired build and a runtime that stated nothing become the
    // same thing for a caller reading the slot.
    const slot = withAvailableSkills(
      { scopeKey: "k", supports: () => true, run: () => Promise.resolve({ kind: "unknown" }) },
      null,
    );

    expect(slot).toHaveProperty("availableSkills", null);
    expect(slot.supports("skill list")).toBe(true);
  });
});

/** A bridge that issues one pane claim and answers nothing else useful. */
function makeBridge(): TransportBridge {
  return {
    invoke: vi.fn(async (channel: string) =>
      channel === BRIDGE_CHANNEL_NAMES.conversationBind
        ? { ok: true, token: "claim-token-1" }
        : { ok: false, code: "NOT_READY" },
    ),
  };
}

/** The window's session verbs, minimal but shaped as the host expects. */
function makeSessionCommands(): SessionCommandPorts {
  return {
    create: () =>
      Promise.resolve({
        status: "created",
        agentId: OWNER,
        conversationId: "conversation-2",
        reused: false,
      }),
    resume: () =>
      Promise.resolve({
        status: "resolved",
        target: { agentId: OWNER, conversationId: "conversation-2" },
        title: null,
      }),
    open: () => undefined,
    readHistory: (): Promise<ConversationHistoryReply> =>
      Promise.resolve({ blocks: [], hasMore: false, cursor: null, error: null }),
    currentAgentId: () => OWNER,
  };
}

/** The commands the mounted host handed the page. */
interface TransportReceived {
  commands: ReturnType<typeof useConversationTransport>["commands"];
}

/** A page stub that records the command slot its transport carries. */
function TransportProbe({ sink }: { readonly sink: TransportReceived }): ReactElement {
  const transport = useConversationTransport();

  sink.commands = transport.commands;

  return <span>transport</span>;
}

/**
 * Mount the real transport host over one probe, inside the skill provider.
 *
 * @param store the pane's skill reading
 * @returns the sink a case reads
 */
async function mountHost(store: WorkspaceAvailableSkills): Promise<TransportReceived> {
  const sink: TransportReceived = { commands: undefined };

  render(
    <AvailableSkillsProvider wiring={store}>
      <ConversationTransportHost
        bridge={makeBridge()}
        conversationId={CONVERSATION}
        agentId={OWNER}
        draftHome={DRAFT_HOME}
        sessionCommands={makeSessionCommands()}
      >
        <TransportProbe sink={sink} />
      </ConversationTransportHost>
    </AvailableSkillsProvider>,
  );

  await act(async () => {
    await Promise.resolve();
  });

  return sink;
}

describe("the declaration the real transport host hands the page", () => {
  it("puts the stated list on the page's command slot", async () => {
    // Red when: the section reaches the slot's builder but not the slot.
    const { store, instanceId } = makeStore();
    const sink = await mountHost(store);

    expect(sink.commands?.availableSkills ?? null).toBeNull();

    await act(async () => {
      store.watch(BINDING);
    });

    await act(async () => {
      store.receive(viewFrame(instanceId));
    });

    expect(sink.commands?.availableSkills).toEqual({
      target: { agentId: OWNER, conversationId: CONVERSATION },
      skills: DECLARED,
      repeated: [],
    });
  });

  it("empties the slot before another binding's subscription answers", async () => {
    // Red when: the previous conversation's list stays on the page's slot.
    const { store, instanceId } = makeStore();
    const sink = await mountHost(store);

    await act(async () => {
      store.watch(BINDING);
    });

    await act(async () => {
      store.receive(viewFrame(instanceId));
    });

    expect(sink.commands?.availableSkills).not.toBeNull();

    await act(async () => {
      store.watch({ ...BINDING, conversationId: "conversation-2" });
    });

    expect(sink.commands?.availableSkills ?? null).toBeNull();
  });
});
