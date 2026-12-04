/**
 * The wiring between one document's command runs and the draft they consumed.
 *
 * The cases go through the real draft mirror and the real consumption gate, and
 * differ only in when the answer lands and what else moved while it was in
 * flight: that is exactly the set of facts the host, not the page, has to get
 * right. The link in these cases is the same sequence of calls a page link makes
 * -- enter, type, begin, hear the answer, let the document go -- because the
 * claim being tested is that the sequence, not the decision alone, is safe.
 *
 * The neighbour's messages are asserted as well: a clear that the reader cannot
 * see leaves the composer showing a sentence the command consumed.
 */

import type { CommandReply, ConversationTarget } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createDraftPageChannel } from "../draft-page-channel.js";
import {
  createLinkDraftConsumption,
  type LinkDraftConsumption,
} from "../draft-consumption-wiring.js";
import { createPanelDraftSync, type DraftActivation, type PanelDraftSync } from "../draft-sync.js";
import type { PanelLink } from "../panel.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import {
  panelCommandRunMessage,
  type PanelCommandDispatch,
} from "../../shared/panel-command-messages.js";

/** The conversation every case starts on. */
const FIRST: ConversationTarget = { agentId: "agent-a", conversationId: "conversation-one" };

/** A second conversation, for the neighbour and focus cases. */
const SECOND: ConversationTarget = { agentId: "agent-a", conversationId: "conversation-two" };

/** A command that completed and answered. */
const ANSWERED: CommandReply = { ok: true, completion: "answered", data: { output: null } };

/** A command the engine refused. */
const REFUSED: CommandReply = { ok: false, code: "REJECTED", detail: "no" };

/** A command the channel accepted but nothing has completed yet. */
const ACCEPTED: CommandReply = { ok: true, completion: "accepted" };

/** One connected document and the messages it heard. */
interface Document {
  readonly instance: string;
  readonly reader: Parameters<PanelDraftSync["connect"]>[0];
  readonly posts: Array<Record<string, unknown>>;
}

/** One window: a draft mirror, a focus book host, and the activation it serves. */
function harness() {
  const storage = {
    load: vi.fn().mockResolvedValue(null),
    save: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const log = vi.fn();
  let activation: DraftActivation = { home: "/homes/one", generation: 4 };

  const sync = createPanelDraftSync(storage, log, { activation: () => activation });
  const host = {};
  const documents: Document[] = [];

  /**
   * Connect one document to the mirror.
   *
   * @param instance the panel host's instance key for it
   * @param target what it shows
   * @returns the document, with the messages it heard
   */
  function open(instance: string, target: ConversationTarget = FIRST): Document {
    const posts: Array<Record<string, unknown>> = [];
    const reader = {
      target: () => target,
      post: (message: unknown) => {
        posts.push(message as Record<string, unknown>);
      },
      instanceId: instance,
      activation: () => activation,
    };
    const document: Document = { instance, reader, posts };

    sync.connect(reader);
    documents.push(document);

    return document;
  }

  /** Type one draft as one document. */
  function type(document: Document, text: string): void {
    sync.update(FIRST, text, document.reader);
  }

  /** Wire one document's draft consumption the way its page link does. */
  function link(
    document: Document,
    options: { readonly active?: boolean; readonly target?: ConversationTarget | null } = {},
  ): LinkDraftConsumption {
    return createLinkDraftConsumption({
      host,
      instance: document.instance,
      sync,
      identity: () => (options.target === undefined ? FIRST : options.target),
      activation: () => activation,
      active: () => options.active !== false,
      log,
    });
  }

  return {
    storage,
    log,
    sync,
    open,
    type,
    link,
    host,
    /** Move the activation this host serves, as a child restart does. */
    restart(): void {
      activation = { ...activation, generation: activation.generation + 1 };
    },
    /** The live draft this window holds for one conversation. */
    text(target: ConversationTarget = FIRST): string | undefined {
      return sync.snapshot(target)?.text;
    },
  };
}

describe("the mirror verbs a clear depends on", () => {
  it("answers with the version and the whole text, and nothing when it holds none", async () => {
    const window = harness();
    const document = window.open("one");

    expect(window.sync.snapshot(FIRST)).toBeNull();

    window.type(document, "/new");

    const held = window.sync.snapshot(FIRST);

    expect(held?.text).toBe("/new");
    expect(typeof held?.version).toBe("number");

    await window.sync.close();
  });

  it("clears only the exact version and text it was handed", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");
    const held = window.sync.snapshot(FIRST);

    expect(held).not.toBeNull();

    if (held === null) return;

    expect(window.sync.clearIfUnchanged(FIRST, held.version, "/new")).toBe(true);
    expect(window.text()).toBe("");

    window.type(document, "/resume");
    const again = window.sync.snapshot(FIRST);

    expect(again).not.toBeNull();

    if (again === null) return;

    expect(window.sync.clearIfUnchanged(FIRST, again.version, "/new")).toBe(false);

    await window.sync.close();
  });

  it("mirrors the clear to the neighbours and persists it", async () => {
    const window = harness();
    const writer = window.open("one");
    const neighbour = window.open("two");

    window.type(writer, "/fork");

    const held = window.sync.snapshot(FIRST);

    expect(held).not.toBeNull();

    if (held === null) return;

    expect(window.sync.clearIfUnchanged(FIRST, held.version, "/fork")).toBe(true);

    expect(neighbour.posts.at(-1)).toMatchObject({ kind: "draft.snapshot", text: "" });
    expect(window.storage.save).toHaveBeenCalledWith(FIRST.conversationId, "", {
      home: "/homes/one",
      agentId: "agent-a",
    });

    await window.sync.close();
  });
});

describe("a successful navigation command consumes the line that carried it", () => {
  it.each(["new", "resume", "fork"] as const)(
    "clears the draft after /%s answered before the document was let go",
    async (path) => {
      const window = harness();
      const document = window.open("one");
      const neighbour = window.open("two");

      window.type(document, `/${path}`);

      const link = window.link(document);

      link.begin({ nonce: "ask-1", path });
      link.settle("ask-1", ANSWERED);
      await link.close();

      expect(window.text()).toBe("");
      expect(neighbour.posts.at(-1)).toMatchObject({ kind: "draft.snapshot", text: "" });
      expect(window.log).toHaveBeenCalledWith("PANEL_DRAFT_CONSUMED", { path });
      expect(window.storage.save).toHaveBeenLastCalledWith(FIRST.conversationId, "", {
        home: "/homes/one",
        agentId: "agent-a",
      });

      await window.sync.close();
    },
  );

  it("keeps the clear on the captured conversation after the window rebound", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");

    const link = window.link(document, { target: FIRST });

    link.begin({ nonce: "ask-1", path: "new" });
    link.settle("ask-1", ANSWERED);
    await link.close();

    expect(window.text(FIRST)).toBe("");
    expect(window.text(SECOND)).toBeUndefined();

    await window.sync.close();
  });

  it("does not consume the line of a command that keeps its document", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "session rename x");

    const link = window.link(document);

    link.begin({ nonce: "ask-1", path: "session rename" });
    link.settle("ask-1", ANSWERED);

    const report = await link.close();

    expect(report).toEqual({ consumed: 0, kept: [] });
    expect(window.text()).toBe("session rename x");

    await window.sync.close();
  });
});

describe("an answer that may not clear is kept", () => {
  it("keeps a success that arrives after the document was let go", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");

    const link = window.link(document);

    link.begin({ nonce: "ask-1", path: "new" });

    const closing = link.close();

    link.settle("ask-1", ANSWERED);

    const report = await closing;

    expect(report.consumed).toBe(0);
    expect(window.log).toHaveBeenCalledWith("PANEL_DRAFT_CONSUME_KEPT", {
      path: "new",
      reason: "late",
    });
    expect(window.text()).toBe("/new");

    await window.sync.close();
  });

  it("keeps the draft when the child the command was sent to is gone", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/resume");

    const link = window.link(document);

    link.begin({ nonce: "ask-1", path: "resume" });
    window.restart();
    link.settle("ask-1", ANSWERED);

    const report = await link.close();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "binding-changed" }]);
    expect(window.text()).toBe("/resume");

    await window.sync.close();
  });

  it("keeps the draft when nothing answered, and when the engine refused", async () => {
    for (const [reply, reason] of [
      [null, "unknown"],
      [ACCEPTED, "unknown"],
      [REFUSED, "refused"],
    ] as const) {
      const window = harness();
      const document = window.open("one");

      window.type(document, "/new");

      const link = window.link(document);

      link.begin({ nonce: "ask-1", path: "new" });
      link.settle("ask-1", reply);

      const report = await link.close();

      expect(report.kept).toEqual([{ nonce: "ask-1", reason }]);
      expect(window.text()).toBe("/new");

      await window.sync.close();
    }
  });

  it("keeps the draft when the reader typed again while the command ran", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");

    const link = window.link(document);

    link.begin({ nonce: "ask-1", path: "new" });
    window.type(document, "/new and something after it");
    link.settle("ask-1", ANSWERED);

    const report = await link.close();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "draft-changed" }]);
    expect(window.text()).toBe("/new and something after it");

    await window.sync.close();
  });

  it("keeps the draft when the page cleared it first, instead of clearing twice", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");

    const link = window.link(document);

    link.begin({ nonce: "ask-1", path: "new" });
    window.type(document, "");
    link.settle("ask-1", ANSWERED);

    const report = await link.close();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "draft-changed" }]);
    expect(window.text()).toBe("");

    await window.sync.close();
  });

  it("keeps the draft when no binding could be named, and when none was typed", async () => {
    const unbound = harness();
    const unboundDocument = unbound.open("one");

    unbound.type(unboundDocument, "/fork");

    const unboundLink = unbound.link(unboundDocument, { target: null });

    unboundLink.begin({ nonce: "ask-1", path: "fork" });
    unboundLink.settle("ask-1", ANSWERED);

    expect((await unboundLink.close()).kept).toEqual([{ nonce: "ask-1", reason: "no-binding" }]);
    expect(unbound.text()).toBe("/fork");

    await unbound.sync.close();

    const empty = harness();
    const emptyDocument = empty.open("one");
    const emptyLink = empty.link(emptyDocument);

    emptyLink.begin({ nonce: "ask-1", path: "new" });
    emptyLink.settle("ask-1", ANSWERED);

    expect((await emptyLink.close()).kept).toEqual([{ nonce: "ask-1", reason: "no-draft" }]);

    await empty.sync.close();
  });

  it("captures nothing for a command begun after the document was let go", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");

    const link = window.link(document);

    await link.close();
    link.begin({ nonce: "ask-1", path: "new" });
    link.settle("ask-1", ANSWERED);

    expect(window.text()).toBe("/new");

    await window.sync.close();
  });
});

describe("focus read back before a clear", () => {
  it("keeps the draft when the document in front shows the same conversation", async () => {
    const window = harness();
    const leaving = window.open("one");
    const successor = window.open("two");

    window.type(leaving, "/resume");

    // The successor is built before the document it replaces is let go, so the
    // closing document is not the one that has claimed the draft.
    const successorLink = window.link(successor, { active: true });
    const leavingLink = window.link(leaving, { active: false });

    leavingLink.begin({ nonce: "ask-1", path: "resume" });
    leavingLink.settle("ask-1", ANSWERED);

    const report = await leavingLink.close();

    expect(report.kept).toEqual([{ nonce: "ask-1", reason: "focus-holds" }]);
    expect(window.text()).toBe("/resume");

    await successorLink.close();
    await window.sync.close();
  });

  it("clears when the document in front shows another conversation", async () => {
    const window = harness();
    const leaving = window.open("one");
    const elsewhere = window.open("two", SECOND);

    window.type(leaving, "/new");

    const elsewhereLink = window.link(elsewhere, { active: true, target: SECOND });
    const leavingLink = window.link(leaving, { active: false });

    leavingLink.begin({ nonce: "ask-1", path: "new" });
    leavingLink.settle("ask-1", ANSWERED);

    const report = await leavingLink.close();

    expect(report).toEqual({ consumed: 1, kept: [] });
    expect(window.text()).toBe("");

    await elsewhereLink.close();
    await window.sync.close();
  });

  it("does not treat the closing document's own focus as a successor", async () => {
    const window = harness();
    const document = window.open("one");

    window.type(document, "/new");

    const link = window.link(document, { active: true });

    link.begin({ nonce: "ask-1", path: "new" });
    link.settle("ask-1", ANSWERED);

    expect(await link.close()).toEqual({ consumed: 1, kept: [] });
    expect(window.text()).toBe("");

    await window.sync.close();
  });
});

describe("the draft half of a page's chat vocabulary", () => {
  it("answers a read with the text the mirror holds, under the ask's own name", async () => {
    const window = harness();
    const document = window.open("one");
    const posts: Array<Record<string, unknown>> = [];

    window.type(document, "half a sentence");

    const channel = createDraftPageChannel({
      post: (message) => {
        posts.push(message as Record<string, unknown>);
      },
      closed: () => false,
      identity: () => FIRST,
      writable: () => true,
      draftSync: window.sync,
      draftReader: document.reader,
    });

    expect(channel.receive({ kind: "draft.read", requestId: "read-1" })).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(posts.at(-1)).toEqual({
      kind: "draft.read.result",
      requestId: "read-1",
      text: "half a sentence",
    });

    await window.sync.close();
  });

  it("answers a read it cannot name without text, so the page can ask again", async () => {
    const window = harness();
    const document = window.open("one");
    const posts: Array<Record<string, unknown>> = [];

    const channel = createDraftPageChannel({
      post: (message) => {
        posts.push(message as Record<string, unknown>);
      },
      closed: () => false,
      identity: () => FIRST,
      writable: () => true,
      draftSync: window.sync,
      draftReader: document.reader,
    });

    expect(channel.receive({ kind: "draft.read" })).toBe(true);
    expect(posts.at(-1)).toEqual({ kind: "draft.read.result" });

    await window.sync.close();
  });

  it("takes a write into the mirror while the document is in front, and refuses it otherwise", async () => {
    const window = harness();
    const document = window.open("one");
    const posts: Array<Record<string, unknown>> = [];
    let writable = true;

    const channel = createDraftPageChannel({
      post: (message) => {
        posts.push(message as Record<string, unknown>);
      },
      closed: () => false,
      identity: () => FIRST,
      writable: () => writable,
      draftSync: window.sync,
      draftReader: document.reader,
    });

    expect(channel.receive({ kind: "draft.write", text: "first version" })).toBe(true);
    expect(window.text()).toBe("first version");

    writable = false;

    expect(channel.receive({ kind: "draft.write", text: "typed behind" })).toBe(true);
    expect(window.text()).toBe("first version");

    expect(channel.receive({ kind: "conversation.stop" })).toBe(false);

    await window.sync.close();
  });
});

/** Let the link's promises, the dispatcher's and the disposal's all settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await Promise.resolve();
}

/** One window of real page links over one real draft mirror. */
function createLinkWindow() {
  const storage = {
    load: vi.fn().mockResolvedValue(null),
    save: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const events = vi.fn();
  const activation: DraftActivation = { home: "/homes/one", generation: 3 };
  const sync = createPanelDraftSync(storage, vi.fn(), { activation: () => activation });
  const links = new Map<"conversation", Map<string, PanelLink>>();
  const feed = {
    identity: FIRST,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;
  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: vi.fn(),
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  /**
   * Open one document the way the controller opens a conversation page.
   *
   * @param instanceKey the panel host's instance key for this document
   * @param options the dispatcher behind the page's commands, and its focus flag
   * @returns the link and the messages its page heard
   */
  function open(
    instanceKey: string,
    options: { readonly dispatch: PanelCommandDispatch; readonly writable?: boolean },
  ): { readonly link: PanelLink; readonly posts: Array<Record<string, unknown>> } {
    const posts: Array<Record<string, unknown>> = [];
    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          posts.push(message as Record<string, unknown>);
        },
      },
    } as unknown as Parameters<typeof createPageLink>[2];

    createPageLink(
      {
        core,
        conversation: feed,
        prefs: { set: () => undefined },
        log: { write: () => undefined, event: events } as never,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
        draftSync: sync,
        draftActivation: () => activation,
        writable: () => options.writable !== false,
        commands: options.dispatch,
        chat: {
          send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
          stop: () => undefined,
          readDraft: async () => null,
          writeDraft: async () => undefined,
        },
      },
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "conversation",
      instanceKey,
    );

    const link = links.get("conversation")?.get(instanceKey);

    if (link === undefined) throw new Error("the link did not register itself");

    posts.length = 0;

    return { link, posts };
  }

  return { sync, open, events, storage };
}

describe("a page link over the real mirror", () => {
  it("clears the line a successful /new consumed when the link is disposed, and shows it", async () => {
    const window = createLinkWindow();
    const neighbour = vi.fn();

    window.sync.connect({ target: () => FIRST, post: neighbour, instanceId: "neighbour" });

    const document = window.open("one", { dispatch: { run: async () => ANSWERED } });

    document.link.receive({ kind: "draft.write", text: "/new" });
    expect(window.sync.snapshot(FIRST)?.text).toBe("/new");

    document.link.receive(panelCommandRunMessage(FIRST, "bind-1", "run-1", "new", ""));
    await flush();

    document.link.dispose();
    await flush();

    expect(window.sync.snapshot(FIRST)?.text).toBe("");
    expect(document.posts.find((message) => message["kind"] === "command.run.reply")).toMatchObject(
      {
        nonce: "run-1",
        reply: ANSWERED,
      },
    );
    expect(neighbour).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "draft.snapshot", text: "" }),
    );

    await window.sync.close();
  });

  it("keeps the line when the success arrives after the link was disposed", async () => {
    const window = createLinkWindow();
    let answer: (reply: CommandReply) => void = () => undefined;

    const document = window.open("one", {
      dispatch: {
        run: () =>
          new Promise<CommandReply>((resolve) => {
            answer = resolve;
          }),
      },
    });

    document.link.receive({ kind: "draft.write", text: "/resume" });
    document.link.receive(panelCommandRunMessage(FIRST, "bind-1", "run-2", "resume", ""));
    await flush();

    document.link.dispose();
    answer(ANSWERED);
    await flush();

    expect(window.sync.snapshot(FIRST)?.text).toBe("/resume");
    expect(window.events).toHaveBeenCalledWith("PANEL_DRAFT_CONSUME_KEPT", {
      path: "resume",
      reason: "unsettled",
    });

    await window.sync.close();
  });

  it("keeps the line a refused /fork carried, and answers the page its refusal", async () => {
    const window = createLinkWindow();
    const document = window.open("one", { dispatch: { run: async () => REFUSED } });

    document.link.receive({ kind: "draft.write", text: "/fork" });
    document.link.receive(panelCommandRunMessage(FIRST, "bind-1", "run-3", "fork", ""));
    await flush();

    document.link.dispose();
    await flush();

    expect(window.sync.snapshot(FIRST)?.text).toBe("/fork");
    expect(document.posts.find((message) => message["kind"] === "command.run.reply")).toMatchObject(
      {
        nonce: "run-3",
        reply: REFUSED,
      },
    );

    await window.sync.close();
  });

  it("keeps the line the reader typed again while the command ran", async () => {
    const window = createLinkWindow();
    let answer: (reply: CommandReply) => void = () => undefined;

    const document = window.open("one", {
      dispatch: {
        run: () =>
          new Promise<CommandReply>((resolve) => {
            answer = resolve;
          }),
      },
    });

    document.link.receive({ kind: "draft.write", text: "/new" });
    document.link.receive(panelCommandRunMessage(FIRST, "bind-1", "run-4", "new", ""));
    await flush();

    // The reader keeps typing after pressing Enter: that sentence is theirs.
    document.link.receive({ kind: "draft.write", text: "/new and then some" });
    answer(ANSWERED);
    await flush();

    document.link.dispose();
    await flush();

    expect(window.sync.snapshot(FIRST)?.text).toBe("/new and then some");

    await window.sync.close();
  });
});
