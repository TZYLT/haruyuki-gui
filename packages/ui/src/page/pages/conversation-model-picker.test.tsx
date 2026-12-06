// @vitest-environment jsdom
/**
 * The composer's model control at the level a reader meets it.
 *
 * Every case mounts the real conversation page and drives the control the page
 * itself draws: the trigger in the toolbar under the box, the panel behind it and
 * the engine transport the host hands the page. A component-mounted case here
 * would prove only what the component does with props, and the question these
 * cases answer is what the reader sees after the page has been away and come
 * back.
 *
 * What each group protects:
 *
 * - the trigger reads the engine, not the picker's own draft, so a model picked
 *   in one mount is still there when the page is mounted again;
 * - a late answer to a read for an earlier mount cannot paint the current one;
 * - a disagreement message belongs to one read generation: a successful newer
 *   read clears a leftover, while a genuine mismatch names the engine's value.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { PageProps } from "../types.js";
import type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelTransport,
  ModelEffort,
} from "../conversation-model.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

/** The page as the host mounts it. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/** The props every page needs; the control does not drive a host verb. */
const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** A live store with nothing arriving. */
function quiet(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

/** The ready feed every case mounts with no history. */
const READY: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** One row of the engine's catalogue, at the effort that row fixes. */
function option(
  id: string,
  handle: string,
  label: string,
  effort: ModelEffort | null,
): ConversationModelOption {
  return { id, handle, label, effort, effortOverrides: [], isDefault: true };
}

/** The first model the engine offers, at its fixed effort. */
const ALPHA = option("alpha-low", "provider/alpha", "Alpha", "low");

/** The second model the engine offers, at its fixed effort. */
const BETA = option("beta-high", "provider/beta", "Beta", "high");

/** The third model, which the engine may report without the catalogue listing it. */
const THIRD = option("third-max", "provider/third", "Third", "max");

/** What the engine holds, as a reading returns it. */
function reading(handle: string | null, effort: ModelEffort | null): ConversationModel {
  return { handle, effort, scope: "conversation" };
}

/**
 * Mount the page over one model transport.
 *
 * @param model the transport the host hands the page
 * @returns the view, so a case can unmount it
 */
function mount(model: ConversationModelTransport): ReturnType<typeof render> {
  const transport: ConversationTransport = {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    model,
  };

  return render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={READY}>
          <LiveFeedProvider value={quiet()}>
            <Page {...PAGE_PROPS} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

/** Pick one catalogue row through the panel the page draws. */
async function pick(target: ConversationModelOption): Promise<void> {
  fireEvent.click(screen.getByTitle("Model & reasoning"));

  const select = await screen.findByLabelText("Model");

  fireEvent.change(select, { target: { value: target.handle } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
}

describe("the composer's model control shows what the engine holds", () => {
  it("keeps the picked model on the trigger after the page is mounted again", async () => {
    // The engine's own state, which every read and write answers from. The page
    // is handed a transport that reads it, exactly as a shell's host does.
    let held = reading(ALPHA.handle, ALPHA.effort);
    const writes = vi.fn<ConversationModelTransport["write"]>(async (selection) => {
      held = reading(selection.model_handle, selection.reasoning_effort ?? null);

      return { ok: true, value: held };
    });
    const model: ConversationModelTransport = {
      read: async () => ({ ok: true, value: held }),
      list: async () => ({ ok: true, value: [ALPHA, BETA] }),
      write: writes,
      subscribe: () => () => undefined,
      isWriting: () => false,
    };

    const first = mount(model);
    const trigger = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(trigger.textContent).toContain(ALPHA.handle));

    await pick(BETA);
    await waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    // The catalogue the panel read is still in hand, so the trigger says the
    // engine's label rather than its handle.
    await waitFor(() => expect(trigger.textContent).toContain(BETA.label));

    // Away and back: the page is unmounted and mounted again for the same
    // conversation. Only the engine's reading is left to answer with.
    first.unmount();
    mount(model);

    const reopened = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(reopened.textContent).toContain(BETA.handle));
  });

  it("shows the engine's selection in the panel when the reading lands after it opens", async () => {
    // The reader reopens the page and presses the control before the engine's
    // reading has arrived. The panel therefore opened holding no selection; when
    // the reading lands it must take its place, or the control shows nothing the
    // engine holds and its apply stays inert.
    let release!: (value: ConversationModel) => void;
    const held = new Promise<ConversationModel>((resolve) => {
      release = resolve;
    });
    const model: ConversationModelTransport = {
      read: () => held.then((value) => ({ ok: true as const, value })),
      list: async () => ({ ok: true, value: [ALPHA, BETA] }),
      write: async () => ({ ok: true, value: reading(BETA.handle, BETA.effort) }),
      subscribe: () => () => undefined,
      isWriting: () => false,
    };

    mount(model);

    fireEvent.click(screen.getByTitle("Model & reasoning"));

    const select = (await screen.findByLabelText("Model")) as HTMLSelectElement;
    const effort = screen.getByLabelText("Reasoning effort") as HTMLSelectElement;
    const apply = screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;

    // Nothing is claimed before the engine answers.
    expect(select.value).toBe("");

    release(reading(ALPHA.handle, ALPHA.effort));

    await waitFor(() => expect(select.value).toBe(ALPHA.handle));
    expect(effort.value).toBe(ALPHA.effort);
    expect(apply.disabled).toBe(false);
  });

  it("does not let a reading that began before the write replace its answer", async () => {
    // A host notification starts a second reading; it is still in flight when the
    // reader picks. The engine then answers the write with the model it now holds.
    // The older reading must not overturn that answer when it finally arrives.
    const listeners = new Set<() => void>();
    let reads = 0;
    let release!: (value: ConversationModel) => void;
    const engine = reading(ALPHA.handle, ALPHA.effort);
    const model: ConversationModelTransport = {
      read: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve({ ok: true as const, value: engine });

        return new Promise((resolve) => {
          release = (value) => resolve({ ok: true as const, value });
        });
      },
      list: async () => ({ ok: true, value: [ALPHA, BETA] }),
      write: async () => ({ ok: true, value: reading(BETA.handle, BETA.effort) }),
      subscribe: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
      isWriting: () => false,
    };

    mount(model);

    const trigger = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(trigger.textContent).toContain(ALPHA.handle));

    act(() => {
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(reads).toBe(2));

    await pick(BETA);
    await waitFor(() => expect(trigger.textContent).toContain(BETA.label));

    // The reading that began before the write answers with what the engine held
    // then, not with what the write since established.
    release(reading(ALPHA.handle, ALPHA.effort));
    await act(async () => {
      await Promise.resolve();
    });

    expect(trigger.textContent).toContain(BETA.label);
    expect(trigger.textContent).not.toContain(ALPHA.label);
  });

  it("does not let an earlier mount's late read paint the remounted control", async () => {
    // The first mount's read is held. The page goes away, comes back for another
    // conversation, and only then does the earlier answer arrive.
    let release!: () => void;
    const heldRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    let conversation = 0;
    const model: ConversationModelTransport = {
      read: async () => {
        if (conversation === 0) {
          await heldRead;

          return { ok: true, value: reading(ALPHA.handle, ALPHA.effort) };
        }

        return { ok: true, value: reading(BETA.handle, BETA.effort) };
      },
      list: async () => ({ ok: true, value: [ALPHA, BETA] }),
      write: async () => ({ ok: true, value: reading(BETA.handle, BETA.effort) }),
      subscribe: () => () => undefined,
      isWriting: () => false,
    };

    const first = mount(model);
    const before = await screen.findByTitle("Model & reasoning");

    expect(before.textContent).not.toContain(ALPHA.handle);

    first.unmount();
    conversation = 1;
    mount(model);

    const after = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(after.textContent).toContain(BETA.handle));
    release();
    await Promise.resolve();
    await Promise.resolve();

    expect(after.textContent).toContain(BETA.handle);
    expect(after.textContent).not.toContain(ALPHA.handle);
  });
});

describe("a disagreement between the pick and the engine's reading", () => {
  it("clears a leftover disagreement once a newer reading holds the pick", async () => {
    // The write's answer names the model the engine still held, so the control
    // says the two disagree. A later reading reports the pick in force; the
    // sentence is now a leftover about an engine state that has passed and must
    // not stay on screen.
    const listeners = new Set<() => void>();
    let held = reading(ALPHA.handle, ALPHA.effort);
    const model: ConversationModelTransport = {
      read: async () => ({ ok: true, value: held }),
      list: async () => ({ ok: true, value: [ALPHA, BETA] }),
      write: async () => ({ ok: true, value: reading(ALPHA.handle, ALPHA.effort) }),
      subscribe: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
      isWriting: () => false,
    };

    const first = mount(model);

    const trigger = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(trigger.textContent).toContain(ALPHA.handle));

    await pick(BETA);

    expect(await screen.findByRole("alert")).toBeDefined();

    held = reading(BETA.handle, BETA.effort);
    act(() => {
      for (const listener of listeners) listener();
    });

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(trigger.textContent).toContain(BETA.label);

    // Reopening the page must not bring the retired sentence back. The
    // disagreement belonged to the mount that learned it, so a remount reads the
    // engine again and draws no warning about a state that has passed.
    first.unmount();
    mount(model);

    const reopened = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(reopened.textContent).toContain(BETA.handle));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the model the engine really holds when its answer disagrees", async () => {
    // The engine answered the write with a model the pick did not name. The
    // sentence has to say which model that is; a generic warning leaves the
    // reader unable to tell what is in force.
    const model: ConversationModelTransport = {
      read: async () => ({ ok: true, value: reading(ALPHA.handle, ALPHA.effort) }),
      list: async () => ({ ok: true, value: [ALPHA, BETA] }),
      write: async () => ({ ok: true, value: reading(THIRD.handle, THIRD.effort) }),
      subscribe: () => () => undefined,
      isWriting: () => false,
    };

    mount(model);

    const trigger = await screen.findByTitle("Model & reasoning");

    await waitFor(() => expect(trigger.textContent).toContain(ALPHA.handle));

    await pick(BETA);

    const message = await screen.findByRole("alert");

    expect(message.textContent).toContain(THIRD.handle);
    expect(message.textContent).toContain("Maximum");
  });
});
