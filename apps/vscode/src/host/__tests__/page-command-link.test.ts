/**
 * The command action family over a real page link.
 *
 * The page is a browser context, so the binding it names is a claim. These cases
 * pin the order this link checks before any dispatcher is reached -- the trusted
 * pair, the action whitelist, one answer per nonce -- and the two ends of a run's
 * life: an answer posted on the ask's own names, and silence after the document
 * is gone.
 */

import type { CommandReply } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPageLink } from "../page-link.js";
import { createPagePosters } from "../page-posters.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";

const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

const OK: CommandReply = { ok: true, completion: "answered", data: { output: "renamed" } };

/** One document over the host, and what it posted. */
interface Document {
  readonly posted: Array<Record<string, unknown>>;
  readonly link: PanelLink;
}

/** One ask, in the shape the page posts it. */
function runMessage(
  options: {
    readonly nonce?: string;
    readonly bindingNonce?: string;
    readonly agentId?: string;
    readonly conversationId?: string;
    readonly path?: string;
    readonly args?: string;
  } = {},
): Record<string, unknown> {
  return {
    kind: "command.run",
    nonce: options.nonce ?? "panel-command-1",
    bindingNonce: options.bindingNonce ?? "panel-binding-1",
    agentId: options.agentId ?? PAIR.agentId,
    conversationId: options.conversationId ?? PAIR.conversationId,
    path: options.path ?? "session rename",
    args: options.args ?? "a new title",
  };
}

/** Let a dispatcher's promise settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 4; round += 1) await Promise.resolve();
}

/**
 * Open one document over a host whose feed resolved `identity`.
 *
 * @param options the dispatcher, the identity, and a way to settle later
 * @returns the document
 */
function open(options: {
  readonly identity?: { readonly agentId: string; readonly conversationId: string } | null;
  readonly run?: (scope: PanelCommandScope, path: string, args: string) => Promise<CommandReply>;
}): Document {
  const posted: Array<Record<string, unknown>> = [];
  const links = new Map<"conversation", Map<string, PanelLink>>();

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke: vi.fn(() => Promise.resolve(OK)),
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  const feed = {
    identity: options.identity === undefined ? PAIR : options.identity,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const concrete = {
    webview: {
      postMessage(message: unknown): void {
        posted.push(message as Record<string, unknown>);
      },
    },
  } as unknown as Parameters<typeof createPageLink>[2];

  const link = createPageLink(
    {
      core,
      conversation: feed,
      prefs: { set: () => undefined },
      log: { write: () => undefined, event: () => undefined } as never,
      statusPosters: createPagePosters<StatusMessage>(),
      prefsPosters: createPagePosters<DisplayPrefsPublished>(),
      links,
      publishDisplayPrefs: () => undefined,
      lastStatus: () => null,
      rememberStatus: () => undefined,
      handleAction: () => undefined,
      chat: {
        send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
        stop: () => undefined,
        readDraft: async () => null,
        writeDraft: async () => undefined,
      },
      ...(options.run === undefined
        ? {}
        : {
            commands: {
              run: (scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> =>
                options.run === undefined ? Promise.resolve(OK) : options.run(scope, path, args),
            },
          }),
    },
    {
      announcementOf: () => null,
      applyDisplayPrefsChange: () => undefined,
      actionOf: () => null,
    },
    concrete,
    "conversation",
    null,
  );

  return { posted, link };
}

/** The replies one document heard, in order. */
function replies(document: Document): Array<Record<string, unknown>> {
  return document.posted.filter((message) => message["kind"] === "command.run.reply");
}

describe("the panel's command family on the host", () => {
  it("runs a whitelisted action on the binding this link resolved", async () => {
    const run = vi.fn(() => Promise.resolve(OK));
    const document = open({ run });

    document.link.receive(runMessage());

    expect(run).toHaveBeenCalledWith(
      { agentId: PAIR.agentId, conversationId: PAIR.conversationId },
      "session rename",
      "a new title",
    );

    await flush();

    expect(replies(document)).toEqual([
      {
        kind: "command.run.reply",
        nonce: "panel-command-1",
        bindingNonce: "panel-binding-1",
        reply: OK,
      },
    ]);
  });

  it("refuses an action outside the whitelist without reaching the dispatcher", async () => {
    const run = vi.fn(() => Promise.resolve(OK));
    const document = open({ run });

    document.link.receive(runMessage({ path: "reload" }));

    expect(run).not.toHaveBeenCalled();
    expect(replies(document)).toHaveLength(1);
    expect(replies(document)[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "REJECTED",
    });

    await flush();
  });

  it("refuses a run that names a conversation this document is not showing", async () => {
    const run = vi.fn(() => Promise.resolve(OK));
    const document = open({ run });

    document.link.receive(runMessage({ conversationId: "conv-2" }));

    expect(run).not.toHaveBeenCalled();
    expect(replies(document)[0]?.["reply"]).toMatchObject({ ok: false, code: "REJECTED" });

    await flush();
  });

  it("refuses a run while the shell has no confirmed binding", async () => {
    const run = vi.fn(() => Promise.resolve(OK));
    const document = open({ run, identity: null });

    document.link.receive(runMessage());

    expect(run).not.toHaveBeenCalled();
    expect(replies(document)[0]?.["reply"]).toMatchObject({ ok: false, code: "REJECTED" });

    await flush();
  });

  it("answers one refusal per nonce, so a repeated id cannot run the action twice", async () => {
    let finish: ((reply: CommandReply) => void) | undefined;
    const run = vi.fn(
      () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    );
    const document = open({ run });

    document.link.receive(runMessage());
    document.link.receive(runMessage());

    expect(run).toHaveBeenCalledTimes(1);

    const refused = replies(document).find(
      (message) => (message["reply"] as { code?: unknown }).code === "REJECTED",
    );

    expect(refused).toBeDefined();

    finish?.(OK);
    await flush();

    // One answer for the ask that ran, and one refusal for the duplicate.
    expect(replies(document)).toHaveLength(2);
  });

  it("turns a dispatcher that throws into a failure arm rather than a wait", async () => {
    const document = open({
      run: () => {
        throw new Error("the session store is gone");
      },
    });

    document.link.receive(runMessage());
    await flush();

    expect(replies(document)[0]?.["reply"]).toMatchObject({
      ok: false,
      code: "NOT_CONNECTED",
      detail: "the session store is gone",
    });
  });

  it("drops the answer of a run whose document was closed while it ran", async () => {
    let finish: ((reply: CommandReply) => void) | undefined;
    const run = vi.fn(
      () =>
        new Promise<CommandReply>((resolve) => {
          finish = resolve;
        }),
    );
    const document = open({ run });

    document.link.receive(runMessage());
    document.link.dispose();

    finish?.(OK);
    await flush();

    expect(replies(document)).toHaveLength(0);
  });

  it("leaves a message of another family to the rest of the link", () => {
    const run = vi.fn(() => Promise.resolve(OK));
    const document = open({ run });

    document.link.receive({ kind: "conversation.stop" });

    expect(run).not.toHaveBeenCalled();
    expect(replies(document)).toHaveLength(0);
  });
});
