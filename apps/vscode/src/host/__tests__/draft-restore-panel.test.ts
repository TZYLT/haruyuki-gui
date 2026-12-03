/**
 * The draft a restored panel brings back, through the real assembly.
 *
 * The mirror's own suite proves the store; what only this case can show is the
 * seam between a restore and the page's request: the editor hands the panel back,
 * the host adopts it, the engine is either there or not, and only a confirmed
 * target installs the link the document's `draft.read` is answered through.
 *
 * Three entries reach that same link, and all are exercised here because they
 * differ in what the reader waited through, or in whether the answer still
 * belongs to the panel that asked:
 *
 * - the serializer path, where the engine answers on the first check;
 * - the recovery path, where the first check fails, the document is told so, and
 *   the reader's reconnect re-checks the original target before it binds;
 * - a read that is still on the disk when the host moves to another home, whose
 *   answer must be dropped rather than handed to the panel that moved.
 *
 * The draft file is seeded with the scoped key the shell itself writes, so a
 * read that went to the bare conversation id, or that ran before the binding,
 * answers nothing and fails these cases.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { draftPath, type CommandReply } from "@haruyuki/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", async () => {
  const double = await import("./support/panel-panels.js");

  return double.createVscodeDouble();
});

import type { PageId } from "@haruyuki/ui";

import { COMMAND_RECONNECT } from "../../shared/channels.js";
import type { ConversationFeed } from "../conversation-feed.js";
import { createConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPanelDraftSync, type DraftActivation } from "../draft-sync.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import { PANEL_SHELL, createPanelDrafts, panelDraftKey } from "../panel-drafts.js";
import { createPanelHost, type PanelHost } from "../panel.js";
import {
  createPanelRestore,
  type EngineConnection,
  type RestoreTargetCheck,
} from "../panel-restore.js";
import type { PanelLink } from "../panel.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import {
  EXTENSION_ROOT,
  TEMPLATE,
  commands,
  editor,
  HOME,
  makePanel,
} from "./support/panel-panels.js";
import type { FakePanel } from "./support/panel-panels.js";

/** The pair the restored tab shows, in the engine's own words. */
const TARGET = { agentId: "agent-a", conversationId: "conv-a" };

/** The sentence the reader left in the box before the window was reloaded. */
const FIXTURE_DRAFT = "unsent fixture draft";

/** The reply a fake core gives any command; no command is sent by a draft read. */
const ANSWERED: CommandReply = { ok: true, completion: "answered", data: { output: "ok" } };

/** One activation the mirror files drafts under. */
const ACTIVATION: DraftActivation = { home: HOME, generation: 1 };

/** Temp roots a case created, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  editor.reset();
  commands.reset();
});

/**
 * @returns a fresh global-storage root this suite owns
 */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-draft-restore-"));

  roots.push(root);

  return root;
}

/**
 * Seed the file the shell itself writes, under the scoped key it writes.
 *
 * @param root the global-storage root
 * @param key the scoped key the draft belongs under
 * @returns the draft file's path
 */
function seedDraft(root: string, key: string): string {
  const file = draftPath(root, PANEL_SHELL);

  mkdirSync(join(root, "layout"), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({
      version: 1,
      drafts: { [key]: { text: FIXTURE_DRAFT, updatedAt: new Date().toISOString() } },
    })}\n`,
  );

  return file;
}

/**
 * Read one draft file back.
 *
 * @param file its path
 * @returns the parsed document
 */
function draftsOnDisk(file: string): { drafts: Record<string, { text: string }> } {
  return JSON.parse(readFileSync(file, "utf8")) as {
    drafts: Record<string, { text: string }>;
  };
}

/**
 * The messages one panel's document was handed.
 *
 * @param panel the editor's panel double
 * @param kind the message family to select
 * @returns the matching messages, in order
 */
function postedOf(panel: FakePanel, kind: string): Record<string, unknown>[] {
  return panel.posts.filter((message) => message["kind"] === kind);
}

/** The draft answers one document heard, in order. */
function draftAnswers(panel: FakePanel): unknown[] {
  return postedOf(panel, "draft.read.result").map((message) => message["text"]);
}

/** The names those answers carried back, in order. */
function draftAnswerNames(panel: FakePanel): unknown[] {
  return postedOf(panel, "draft.read.result").map((message) => message["requestId"]);
}

/** How many reads this file has asked under, so every name is fresh. */
let draftReadSeq = 0;

/**
 * Ask one document for its draft, under a name the answer has to carry back.
 *
 * @param panel the editor's panel double
 * @returns the name the ask was posted with
 */
function askDraftRead(panel: FakePanel): string {
  draftReadSeq += 1;

  const requestId = `read-${draftReadSeq}`;

  panel.fireMessage({ kind: "draft.read", requestId });

  return requestId;
}

/** The state a document would have kept for the restored conversation. */
function savedState(): Record<string, unknown> {
  return {
    version: 1,
    pageId: "conversation",
    home: HOME,
    target: TARGET,
    instanceId: "view-1",
  };
}

/**
 * The panel the fake editor hands the serializer.
 *
 * A restore never creates a panel, so this is the panel the editor already has:
 * a fresh double with no document and no listeners.
 *
 * @returns one fresh panel
 */
function makeRestoredPanel(): FakePanel {
  return makePanel() as FakePanel;
}

/** What a case can control about the world one restored panel sees. */
interface HarnessOptions {
  readonly engine?: (signal: AbortSignal, retry?: boolean) => Promise<EngineConnection>;
  readonly verify?: () => Promise<RestoreTargetCheck>;
  readonly onConnection?: (listener: () => void) => () => void;
  readonly activation?: () => DraftActivation | null;
  /** Make the file store fail the first read, as an unreadable file would. */
  readonly failFirstRead?: boolean;
  /** Hold every store read until this promise settles. */
  readonly holdLoad?: Promise<void>;
}

/**
 * One window: the host's real panel map, one real link per panel, the real draft
 * mirror over the real file store, and the serializer in front of it.
 *
 * @param root the global-storage root the draft file lives under
 * @param options the engine, target and storage answers a case controls
 * @returns the serializer, the host, the panels' feeds and the lines the window logged
 */
function harness(
  root: string,
  options: HarnessOptions = {},
): {
  readonly restore: ReturnType<typeof createPanelRestore>;
  readonly host: PanelHost;
  /** The conversation feed each built link reads its binding from. */
  readonly feeds: ConversationFeed[];
  readonly lines: string[];
} {
  const lines: string[] = [];
  const log = {
    write: (line: string): void => {
      lines.push(line);
    },
    event: (code: string): void => {
      lines.push(code);
    },
    failure: (code: string): void => {
      lines.push(code);
    },
    show: (): void => undefined,
    droppedLines: 0,
  };
  const activationOf = options.activation ?? ((): DraftActivation => ACTIVATION);

  const drafts = createPanelDrafts({ globalStorage: root, home: () => HOME, log: () => undefined });

  let failed = false;
  const storeLoad = drafts.load.bind(drafts);

  drafts.load = async (conversationId, scope) => {
    if (options.holdLoad !== undefined) await options.holdLoad;

    if (options.failFirstRead === true && !failed) {
      failed = true;

      throw new Error("the draft file could not be read");
    }

    return storeLoad(conversationId, scope);
  };

  const draftSync = createPanelDraftSync(drafts, () => undefined, { activation: activationOf });
  const links = new Map<PageId, Map<string, PanelLink>>();
  const feeds: ConversationFeed[] = [];

  /**
   * The page's own link, built the way the composition root builds it.
   *
   * @param concrete the panel this document lives in
   * @param pageId the page it draws
   * @param instanceKey the panel host's slot
   * @param params the binding the restore confirmed
   * @returns the link the panel's messages are answered through
   */
  function createLink(
    concrete: FakePanel,
    pageId: PageId,
    instanceKey: string | null,
    params: Readonly<Record<string, unknown>> = {},
  ): PanelLink {
    const feed: ConversationFeed = createConversationFeed({
      invoke: async () => ANSWERED,
      target: {
        agentId: typeof params["agentId"] === "string" ? params["agentId"] : TARGET.agentId,
        conversationId:
          typeof params["conversationId"] === "string"
            ? params["conversationId"]
            : TARGET.conversationId,
      },
    });

    feeds.push(feed);

    const webview = {
      postMessage(message: unknown): void {
        (concrete.webview as unknown as { postMessage(message: unknown): void }).postMessage(
          message,
        );
      },
    };

    return createPageLink(
      {
        core: {
          onFrame: () => () => undefined,
          onStatus: () => () => undefined,
          invoke: async () => ANSWERED,
          sessionRequest: () => false,
        } as unknown as CoreHost,
        conversation: feed,
        prefs: { set: () => undefined },
        log: log as never,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
        draftSync,
        // The same source the mirror reads, so a document's own binding decides
        // which home its read belongs to.
        draftActivation: activationOf,
        writable: () => true,
        chat: {
          send: async () => ({ kind: "accepted" }),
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
      { webview } as never,
      pageId,
      instanceKey,
    );
  }

  const host = createPanelHost({
    extensionUri: { fsPath: EXTENSION_ROOT } as never,
    language: "en",
    log: (code) => lines.push(code),
    readTemplate: () => TEMPLATE,
    createLink: createLink as never,
  });

  const restore = createPanelRestore({
    host,
    currentHome: async () => HOME,
    log: (code) => lines.push(code),
    waitForEngine:
      options.engine ?? (async (): Promise<EngineConnection> => ({ kind: "connected" })),
    verifyTarget: options.verify ?? (async () => ({ kind: "ok" })),
    ...(options.onConnection === undefined ? {} : { onConnectionChanged: options.onConnection }),
  });

  return { restore, host, feeds, lines };
}

describe("the draft a restored panel reads back", () => {
  const key = panelDraftKey({ home: HOME, agentId: TARGET.agentId }, TARGET.conversationId);

  it("answers the page's draft read with the scoped entry on the serializer path", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    const { restore, lines } = harness(root);
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    // The identity is what the page needs before it can ask for anything: a
    // read posted before it would name no conversation.
    expect(postedOf(panel, "panel.restoreIdentity")).toHaveLength(1);
    expect(postedOf(panel, "panel.restoreRefused")).toHaveLength(0);
    expect(lines).not.toContain("PANEL_LINK_FAILED");

    const ask = askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT]);
    });

    // The answer names the ask it belongs to, which is what lets the page keep
    // two reads apart.
    expect(draftAnswerNames(panel)).toEqual([ask]);

    // The read is a read: the file is byte-for-byte the entry it answered from.
    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("answers it after a refusal and the reader's reconnect", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    let attempt = 0;
    const { restore, lines } = harness(root, {
      engine: async (): Promise<EngineConnection> =>
        attempt++ === 0 ? { kind: "unavailable" } : { kind: "connected" },
    });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());
    await vi.waitFor(() => {
      expect(lines).toContain("PANEL_RESTORE_RETRY");
    });

    // The first start failed: the skeleton stays, nothing is bound and no
    // identity is claimed, so the page has no conversation to read a draft for.
    expect(postedOf(panel, "panel.restoreIdentity")).toHaveLength(0);
    expect(draftAnswers(panel)).toEqual([]);

    panel.fireMessage({ kind: "action", action: "reconnect" });

    await vi.waitFor(() => {
      expect(postedOf(panel, "panel.restoreIdentity")).toHaveLength(1);
    });

    // The reconnect reached the shell's own command, then the original target.
    expect(commands.calls.map((call) => call.command)).toContain(COMMAND_RECONNECT);

    askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT]);
    });

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("reads the same sentence again for a repeat restore, and never clears it", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    const { restore } = harness(root);
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT]);
    });

    panel.fireMessage({ kind: "ready" });
    askDraftRead(panel);

    // A `ready` re-sends the identity; it does not touch the stored draft.
    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT, FIXTURE_DRAFT]);
    });

    expect(postedOf(panel, "panel.restoreIdentity").length).toBeGreaterThanOrEqual(2);
    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("leaves the entry alone when this host serves a different home", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    const { restore } = harness(root, {
      // The mirror files drafts under the home this host serves. A window that
      // has moved on must not answer with the old home's entry, and the read
      // must not move it anywhere either.
      activation: () => ({ home: `${HOME}/other-home`, generation: 2 }),
    });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([null]);
    });

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("keeps the sentence through a history read on the same panel", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    const { restore } = harness(root);
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT]);
    });

    // History and the draft are two reads of one document; a page that read its
    // conversation first must still find the box it left behind.
    panel.fireMessage({ kind: "conversation.history.request", requestId: "h-1", before: null });
    askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT, FIXTURE_DRAFT]);
    });

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("keeps the sentence on disk when the first read fails", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    const { restore } = harness(root, { failFirstRead: true });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    const failedAsk = askDraftRead(panel);

    // The read reached the store and could not be answered. The file itself is
    // untouched: the sentence is still the reader's, and the next read hands it
    // back even though the first answer claimed nothing.
    await vi.waitFor(() => {
      expect(postedOf(panel, "draft.read.result")).toHaveLength(1);
    });

    // The failure is still this ask's answer, and still not a claim that the
    // conversation has no draft: no text, but the name it was asked under.
    expect(draftAnswers(panel)).toEqual([undefined]);
    expect(draftAnswerNames(panel)).toEqual([failedAsk]);

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);

    const retry = askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel).at(-1)).toBe(FIXTURE_DRAFT);
    });

    expect(draftAnswerNames(panel).at(-1)).toBe(retry);
  });

  it("drops a disk answer when the host moved to another home while reading", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    let home = HOME;
    let releaseLoad: () => void = () => undefined;
    const holdLoad = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const { restore } = harness(root, {
      activation: () => ({ home, generation: 1 }),
      holdLoad,
    });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    // The read starts under the home that owns the entry, and the window moves
    // before the store answers. The answer names the previous home, so it must
    // not settle into a document that now belongs to the new one -- the same
    // conversation id names a different conversation there.
    const ask = askDraftRead(panel);
    home = `${HOME}/other-home`;
    releaseLoad();

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([null]);
    });

    // The dropped answer is still this ask's answer, and still says nothing
    // against the disk: the page keeps its slot unread and can ask again.
    expect(draftAnswerNames(panel)).toEqual([ask]);

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("drops a disk answer when the panel re-binds to another agent while reading", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    let releaseLoad: () => void = () => undefined;
    const holdLoad = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const { restore, feeds } = harness(root, { holdLoad });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    const ask = askDraftRead(panel);

    // The panel moves to another agent's conversation while the store is busy.
    // The answer was keyed for the pair the read started on, so it belongs to a
    // binding this document no longer shows.
    feeds[0]?.adopt({ agentId: "agent-b", conversationId: TARGET.conversationId });
    releaseLoad();

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([null]);
    });

    expect(draftAnswerNames(panel)).toEqual([ask]);

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("fills the draft when only the generation moved, as a same-home restart does", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    let activation: DraftActivation = { home: HOME, generation: 1 };
    let releaseLoad: () => void = () => undefined;
    const holdLoad = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const { restore } = harness(root, {
      activation: () => activation,
      holdLoad,
    });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    const ask = askDraftRead(panel);

    // A child restart moves the generation inside the same home and leaves the
    // file alone: the read that outlived it is still this conversation's draft.
    activation = { home: HOME, generation: 2 };
    releaseLoad();

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT]);
    });

    expect(draftAnswerNames(panel)).toEqual([ask]);

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("answers no draft rather than a neighbour's when no activation is live", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    const { restore } = harness(root, { activation: () => null });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    const ask = askDraftRead(panel);

    await vi.waitFor(() => {
      expect(draftAnswers(panel)).toEqual([null]);
    });

    expect(draftAnswerNames(panel)).toEqual([ask]);

    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("names each answer when two reads are in flight at once", async () => {
    const root = makeRoot();
    const file = seedDraft(root, key);
    let releaseLoad: () => void = () => undefined;
    const holdLoad = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const { restore } = harness(root, { holdLoad });
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    // The page re-binds while its first read is still on the disk, so two asks
    // are in flight. The store answers both, and each answer has to name the ask
    // it belongs to: an answer the reader has already left must not be read as
    // the answer to the read that replaced it.
    const first = askDraftRead(panel);
    const second = askDraftRead(panel);

    releaseLoad();

    await vi.waitFor(() => {
      expect(postedOf(panel, "draft.read.result")).toHaveLength(2);
    });

    expect([...draftAnswerNames(panel)].sort()).toEqual([first, second].sort());
    expect(draftAnswers(panel)).toEqual([FIXTURE_DRAFT, FIXTURE_DRAFT]);
    expect(draftsOnDisk(file).drafts[key]?.text).toBe(FIXTURE_DRAFT);
  });

  it("answers a read that cannot name itself with the failure shape", async () => {
    const root = makeRoot();
    seedDraft(root, key);
    const { restore } = harness(root);
    const panel = makeRestoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, savedState());

    // A read with no name cannot be paired with anything the page is waiting on,
    // so the only honest answer is the failure shape: no text, which leaves the
    // page's slot unread and retriable rather than filled from nowhere.
    panel.fireMessage({ kind: "draft.read" });

    await vi.waitFor(() => {
      expect(postedOf(panel, "draft.read.result")).toHaveLength(1);
    });

    expect(draftAnswers(panel)).toEqual([undefined]);
    expect(draftAnswerNames(panel)).toEqual([undefined]);
  });
});
