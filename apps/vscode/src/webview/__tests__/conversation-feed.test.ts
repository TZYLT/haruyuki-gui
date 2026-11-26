/**
 * The conversation feed in the webview: messages in, requests out.
 *
 * The page is not mounted here. What this case covers is the store behind it,
 * because every claim is about what the panel asks and what it keeps, and a
 * rendered page would only re-assert the page layer's own states:
 *
 * - a request made before the host published an identity asks nothing and does
 *   not throw;
 * - the first page is asked for when an identity arrives, and every later request
 *   carries the cursor the previous answer returned;
 * - a second request while one is pending is refused, because the page's control
 *   can be clicked twice before it re-renders;
 * - an answer to a request the store is not waiting on is dropped, an engine
 *   error becomes the error state without losing the pages already loaded, and a
 *   reply that cannot be read becomes that same error arm rather than a control
 *   disabled forever;
 * - an identity published again unchanged does not restart the load, and an
 *   identity with no ids means "there is nothing to show".
 */

import { describe, expect, it } from "vitest";

import { resetWebviewApi, type VsCodeApi } from "../bridge.js";
import { createTransport, type WebviewTransport } from "../transport.js";

/** One session with a page handle and an event target it alone listens on. */
interface Session {
  readonly transport: WebviewTransport;
  readonly posted: Record<string, unknown>[];
  deliver(data: unknown): void;
}

/**
 * @returns the session and the messages it posted
 */
function createSession(): Session {
  resetWebviewApi();

  const posted: Record<string, unknown>[] = [];

  const api: VsCodeApi = {
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
  };

  const target = new EventTarget();

  const transport = createTransport({
    api,
    events: target as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
  });

  return {
    transport,
    posted,
    deliver(data: unknown): void {
      target.dispatchEvent(new MessageEvent("message", { data }));
    },
  };
}

/** The conversation identity the host publishes for a resolved engine. */
const IDENTITY = {
  kind: "conversation.identity",
  agentId: "a-first",
  conversationId: "default",
} as const;

/** The requests a session posted, in order. */
function requests(session: Session): Record<string, unknown>[] {
  return session.posted.filter((message) => message["kind"] === "conversation.history.request");
}

/**
 * @param session the session under test
 * @param requestId the id to answer
 * @param page the answer's fields
 */
function answerPage(
  session: Session,
  requestId: unknown,
  page: {
    readonly blocks?: readonly unknown[];
    readonly hasMore?: boolean;
    readonly cursor?: string | null;
    readonly error?: string | null;
  },
): void {
  session.deliver({
    kind: "conversation.history",
    requestId,
    blocks: page.blocks ?? [],
    hasMore: page.hasMore ?? false,
    cursor: page.cursor ?? null,
    error: page.error ?? null,
  });
}

/** A prose block the page would draw. */
const BLOCK = {
  id: "block-1",
  messageId: "m-1",
  runId: null,
  role: "assistant",
  type: "text",
  text: "the first page",
  flavor: "markdown",
  status: "complete",
} as const;

/** An older page's block. */
const OLDER_BLOCK = { ...BLOCK, id: "block-0", messageId: "m-0", text: "the older page" };

describe("the conversation feed store", () => {
  it("starts waiting and asks nothing before an identity arrives", async () => {
    const session = createSession();

    expect(session.transport.conversation.getSnapshot().status).toBe("loading");

    // The page's control does not exist yet, but the shell still hands the verb
    // to it: a request with nothing to name must be a no-op, not a throw.
    await expect(session.transport.conversation.loadOlder()).resolves.toBeUndefined();

    expect(requests(session)).toEqual([]);
    expect(session.transport.conversation.getSnapshot().status).toBe("loading");

    session.transport.dispose();
  });

  it("asks for the newest page when the identity arrives, then follows its cursor", async () => {
    const session = createSession();

    session.deliver(IDENTITY);

    expect(requests(session)).toHaveLength(1);
    expect(requests(session)[0]?.["before"]).toBeUndefined();

    answerPage(session, requests(session)[0]?.["requestId"], {
      blocks: [BLOCK],
      hasMore: true,
      cursor: "m-1",
    });

    const first = session.transport.conversation.getSnapshot();

    expect(first.status).toBe("ready");
    expect(first.hasMore).toBe(true);
    expect(first.blocks).toHaveLength(1);

    // The request settles when its answer arrives, so the caller is not awaited
    // before the answer is delivered.
    const older = session.transport.conversation.loadOlder();

    expect(requests(session)).toHaveLength(2);
    expect(requests(session)[1]?.["before"]).toBe("m-1");

    answerPage(session, requests(session)[1]?.["requestId"], {
      blocks: [OLDER_BLOCK],
      hasMore: false,
      cursor: null,
    });

    await older;

    const second = session.transport.conversation.getSnapshot();

    // The older page is prepended: the conversation reads oldest first, and the
    // page appends what it already had.
    expect(second.blocks.map((block) => (block.type === "text" ? block.text : block.type))).toEqual(
      ["the older page", "the first page"],
    );
    expect(second.hasMore).toBe(false);

    session.transport.dispose();
  });

  it("refuses a second request while one is pending", async () => {
    const session = createSession();

    session.deliver(IDENTITY);

    // Two clicks can arrive before React commits the page's disabled state, so
    // the store is the check that closes that window.
    await session.transport.conversation.loadOlder();
    await session.transport.conversation.loadOlder();

    expect(requests(session)).toHaveLength(1);

    session.transport.dispose();
  });

  it("drops an answer to a request it is not waiting on", async () => {
    const session = createSession();

    session.deliver(IDENTITY);

    answerPage(session, "some-other-request", { blocks: [BLOCK] });

    expect(session.transport.conversation.getSnapshot().status).toBe("loading");
    expect(session.transport.conversation.getSnapshot().blocks).toEqual([]);

    session.transport.dispose();
  });

  it("keeps the loaded pages when an older page fails", async () => {
    const session = createSession();

    session.deliver(IDENTITY);
    answerPage(session, requests(session)[0]?.["requestId"], {
      blocks: [BLOCK],
      hasMore: true,
      cursor: "m-1",
    });

    const older = session.transport.conversation.loadOlder();

    answerPage(session, requests(session)[1]?.["requestId"], { error: "the engine gave up" });

    await older;

    const state = session.transport.conversation.getSnapshot();

    expect(state.status).toBe("error");
    expect(state.error).toBe("the engine gave up");
    expect(state.blocks).toHaveLength(1);

    session.transport.dispose();
  });

  it("turns a reply it cannot read into the error state for the request it answers", async () => {
    const session = createSession();

    session.deliver(IDENTITY);
    session.deliver({
      kind: "conversation.history",
      requestId: requests(session)[0]?.["requestId"],
      blocks: "not an array",
      hasMore: false,
      cursor: null,
      error: null,
    });

    const state = session.transport.conversation.getSnapshot();

    expect(state.status).toBe("error");
    expect(state.error).toBe("the history reply could not be read");

    session.transport.dispose();
  });

  it("does not restart the load when the same identity is published again", () => {
    const session = createSession();

    session.deliver(IDENTITY);
    answerPage(session, requests(session)[0]?.["requestId"], { blocks: [BLOCK] });

    session.deliver(IDENTITY);

    expect(requests(session)).toHaveLength(1);
    expect(session.transport.conversation.getSnapshot().blocks).toHaveLength(1);

    session.transport.dispose();
  });

  it("drops half an identity instead of clearing the conversation", () => {
    const session = createSession();

    session.deliver(IDENTITY);
    answerPage(session, requests(session)[0]?.["requestId"], { blocks: [BLOCK] });

    // One id is not an identity, and completing it with a default would be a
    // second source of truth for a value the engine owns.
    session.deliver({ kind: "conversation.identity", agentId: "a-second" });

    const state = session.transport.conversation.getSnapshot();

    expect(state.status).toBe("ready");
    expect(state.blocks).toHaveLength(1);
    expect(requests(session)).toHaveLength(1);

    session.transport.dispose();
  });

  it("shows the page as unavailable when the host resolved no conversation", async () => {
    const session = createSession();

    session.deliver({ kind: "conversation.identity" });

    const state = session.transport.conversation.getSnapshot();

    expect(state.status).toBe("unavailable");
    expect(state.blocks).toEqual([]);

    await session.transport.conversation.loadOlder();

    expect(requests(session)).toEqual([]);

    session.transport.dispose();
  });

  it("asks for the newest page again on a reload and replaces the list", async () => {
    const session = createSession();

    session.deliver(IDENTITY);
    answerPage(session, requests(session)[0]?.["requestId"], {
      blocks: [BLOCK],
      hasMore: true,
      cursor: "m-1",
    });

    const reloaded = session.transport.conversation.reload();

    // A refresh is not a page walk: it carries no cursor, because asking for what
    // precedes the oldest message held would fetch history the reader has already
    // read on top of a list that is about to be replaced.
    expect(requests(session)).toHaveLength(2);
    expect(requests(session)[1]?.["before"]).toBeUndefined();

    // What is on screen stays until the answer arrives.
    expect(session.transport.conversation.getSnapshot().blocks).toHaveLength(1);

    answerPage(session, requests(session)[1]?.["requestId"], {
      blocks: [OLDER_BLOCK],
      hasMore: false,
      cursor: null,
    });

    await reloaded;

    const state = session.transport.conversation.getSnapshot();

    // Replaced, not prepended: the answer is the whole list.
    expect(state.blocks.map((block) => (block.type === "text" ? block.text : block.type))).toEqual([
      "the older page",
    ]);
    expect(state.hasMore).toBe(false);

    session.transport.dispose();
  });

  it("refuses a reload while another request is pending", async () => {
    const session = createSession();

    session.deliver(IDENTITY);
    answerPage(session, requests(session)[0]?.["requestId"], {
      blocks: [BLOCK],
      hasMore: true,
      cursor: "m-1",
    });

    const older = session.transport.conversation.loadOlder();

    // One request at a time, whichever verb asked: a refresh that ran beside a
    // page walk would answer with the same newest page and race the prepend.
    await expect(session.transport.conversation.reload()).resolves.toBeUndefined();

    expect(requests(session)).toHaveLength(2);

    answerPage(session, requests(session)[1]?.["requestId"], {
      blocks: [OLDER_BLOCK],
      hasMore: false,
      cursor: null,
    });

    await older;

    session.transport.dispose();
  });

  it("keeps the loaded page when a reload is refused", async () => {
    const session = createSession();

    session.deliver(IDENTITY);
    answerPage(session, requests(session)[0]?.["requestId"], { blocks: [BLOCK] });

    const reloaded = session.transport.conversation.reload();

    answerPage(session, requests(session)[1]?.["requestId"], { error: "the engine gave up" });

    await reloaded;

    const state = session.transport.conversation.getSnapshot();

    expect(state.status).toBe("error");
    expect(state.error).toBe("the engine gave up");
    // A failed refresh is not a reason to take the conversation away.
    expect(state.blocks).toHaveLength(1);

    session.transport.dispose();
  });

  it("does not post a reload before an identity arrives", async () => {
    const session = createSession();

    await expect(session.transport.conversation.reload()).resolves.toBeUndefined();

    expect(requests(session)).toEqual([]);

    session.transport.dispose();
  });
});
