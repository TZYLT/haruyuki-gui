// @vitest-environment jsdom
/**
 * The panel's reminder reading: what it asks, and what it hands the page.
 *
 * The wrapper is mounted over a stub page body that records the prop it received,
 * inside a transport provider that names the conversation. A fake
 * `acquireVsCodeApi` records the request the document posts, and the tests deliver
 * the host's answers as window messages, which is how the panel receives them.
 *
 * The facts pinned here are the ones the block depends on: a reading reaches the
 * page only when the host says the stored switch is on and the answer names the
 * pair on screen; the switch being off draws nothing; and an answer for the
 * conversation the panel left is dropped rather than painted on the new one.
 */

import { render, screen, act } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import {
  CONVERSATION_REMINDERS_ANSWER_KIND as HOST_ANSWER_KIND,
  CONVERSATION_REMINDERS_REQUEST_KIND as HOST_REQUEST_KIND,
} from "../host/conversation-reminders.js";
import {
  CONVERSATION_REMINDERS_ANSWER_KIND,
  CONVERSATION_REMINDERS_REQUEST_KIND,
  readConversationRemindersAnswer,
  withConversationSystemReminders,
  type ConversationReminderReading,
} from "./conversation-reminders.js";

/** Every message the document posted. */
const posted: unknown[] = [];

/** The pair this page draws. */
const PAIR = { agentId: "agent-a", conversationId: "conversation-a" };

// The document's API handle is acquired once per panel session, so it is installed
// before any mount and every test reads the same recorded messages.
beforeAll(() => {
  Object.assign(globalThis, {
    acquireVsCodeApi: () => ({
      postMessage: (message: unknown) => {
        posted.push(message);
      },
    }),
  });
});

/** The frame's page props. */
const PAGE_PROPS: PageProps = {
  instanceId: "conversation-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** What the stub body drew for the reminder prop. */
let drawn: readonly ConversationReminderReading[] | null = null;

// The stub's record is per test: an assertion that reads it must not see the
// previous test's mount.
beforeEach(() => {
  drawn = null;
  posted.length = 0;
});

/**
 * A page definition whose body records the reminder prop it received.
 */
function stubPage(): PageDefinition {
  function Body(
    props: PageProps & { readonly reminders?: readonly ConversationReminderReading[] },
  ) {
    drawn = props.reminders ?? null;

    return (
      <div data-testid="body" data-reminders={String(props.reminders?.length ?? -1)}>
        {props.reminders?.[0]?.text ?? "no reminder"}
      </div>
    );
  }

  return {
    id: "conversation",
    titleKey: "page.conversation.title",
    icon: "info",
    component: Body,
  };
}

/**
 * The wrapped definition, created once like the registry's own.
 *
 * One definition for the whole file is the production shape: the pair changes
 * under a mounted component, and the component identity staying still is what
 * keeps the panel from remounting when it moves.
 */
const PAGE = withConversationSystemReminders(stubPage());

/**
 * Mount the wrapped page over one conversation.
 *
 * @param conversationId the conversation the transport names
 * @returns the render result
 */
function mount(conversationId: string) {
  const Component = PAGE.component;

  const transport = {
    ...UNAVAILABLE_TRANSPORT,
    agentId: PAIR.agentId,
    conversationId,
  };

  return render(
    <ConversationTransportProvider value={transport}>
      <Component {...PAGE_PROPS} />
    </ConversationTransportProvider>,
  );
}

/**
 * Deliver one host answer to the document.
 *
 * @param answer the message the host posted
 */
function deliver(answer: Record<string, unknown>): void {
  act(() => {
    globalThis.dispatchEvent(new MessageEvent("message", { data: answer }));
  });
}

/**
 * The request the document posted, once it is there.
 *
 * @param index which request to read
 * @returns the message
 */
function requestAt(index = 0): Record<string, unknown> {
  const requests = posted.filter(
    (message): message is Record<string, unknown> =>
      typeof message === "object" &&
      message !== null &&
      (message as { readonly kind?: unknown }).kind === CONVERSATION_REMINDERS_REQUEST_KIND,
  );
  const found = requests[index];

  if (found === undefined) {
    throw new Error("the document posted no reminder request");
  }

  return found;
}

/** One host answer carrying the shape the panel reads. */
function answer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: CONVERSATION_REMINDERS_ANSWER_KIND,
    requestId: requestAt()["requestId"],
    enabled: true,
    agentId: PAIR.agentId,
    conversationId: PAIR.conversationId,
    reminders: [{ messageId: "m-1", text: "Environment: linux" }],
    error: null,
    ...overrides,
  };
}

describe("the message kinds", () => {
  it("are the same strings on both sides of the wire", () => {
    // The shell publishes no shared module for this family, so the two files
    // spell the constants; these two assertions are what keeps them equal.
    expect(CONVERSATION_REMINDERS_REQUEST_KIND).toBe(HOST_REQUEST_KIND);
    expect(CONVERSATION_REMINDERS_ANSWER_KIND).toBe(HOST_ANSWER_KIND);
    expect(CONVERSATION_REMINDERS_REQUEST_KIND).toBe("conversation.reminders.request");
    expect(CONVERSATION_REMINDERS_ANSWER_KIND).toBe("conversation.reminders.answer");
  });
});

describe("the reminder reading over the panel channel", () => {
  it("asks on mount, naming no pair, and hands the page what came back", () => {
    mount(PAIR.conversationId);

    expect(requestAt()).toEqual({
      kind: CONVERSATION_REMINDERS_REQUEST_KIND,
      requestId: expect.any(String) as unknown,
    });

    deliver(answer());

    expect(drawn).toEqual([{ messageId: "m-1", text: "Environment: linux" }]);
    expect(screen.getByTestId("body").textContent).toBe("Environment: linux");
  });

  it("draws nothing when the host says the switch is off", () => {
    mount(PAIR.conversationId);

    deliver(answer({ enabled: false, reminders: [{ messageId: "m-1", text: "leak" }] }));

    expect(drawn).toBeNull();
    expect(screen.getByTestId("body").textContent).toBe("no reminder");
  });

  it("draws nothing for a turn that carried no reminder or a refused read", () => {
    mount(PAIR.conversationId);
    deliver(answer({ reminders: [] }));

    expect(drawn).toBeNull();

    mount(PAIR.conversationId);
    deliver(answer({ error: "the reminders could not be read", reminders: [] }));

    expect(drawn).toBeNull();
  });

  it("drops an answer that names another conversation", () => {
    mount(PAIR.conversationId);

    // The host stamps every answer with its binding, and this one names another:
    // it is not this page's reading, whatever it carries.
    deliver(answer({ agentId: "agent-b", conversationId: "conversation-b" }));

    expect(drawn).toBeNull();
    expect(screen.getByTestId("body").textContent).toBe("no reminder");
  });

  it("drops the answer for the conversation the panel left", () => {
    const { rerender } = mount(PAIR.conversationId);
    const first = requestAt();

    rerender(
      <ConversationTransportProvider
        value={{
          ...UNAVAILABLE_TRANSPORT,
          agentId: PAIR.agentId,
          conversationId: "conversation-b",
        }}
      >
        <PAGE.component {...PAGE_PROPS} />
      </ConversationTransportProvider>,
    );

    // The first answer lands after the move, with an id the new effect is not
    // listening for; it must change nothing.
    deliver({
      ...answer(),
      requestId: first["requestId"],
      conversationId: PAIR.conversationId,
    });

    expect(drawn).toBeNull();

    // The new pair's own request is the second one the document posted.
    deliver({
      ...answer(),
      requestId: requestAt(1)["requestId"],
      conversationId: "conversation-b",
      reminders: [{ messageId: "m-9", text: "the new one" }],
    });

    expect(drawn).toEqual([{ messageId: "m-9", text: "the new one" }]);
  });

  it("draws nothing without a webview host to ask", () => {
    const api = Reflect.get(globalThis, "acquireVsCodeApi");

    Reflect.deleteProperty(globalThis, "acquireVsCodeApi");

    try {
      mount(PAIR.conversationId);

      expect(drawn).toBeNull();
    } finally {
      Object.assign(globalThis, { acquireVsCodeApi: api });
    }
  });
});

describe("readConversationRemindersAnswer", () => {
  const pair = { agentId: "agent-a", conversationId: "conversation-a" };

  it("refuses a message that is not this request's answer", () => {
    expect(readConversationRemindersAnswer(null, pair, "ask-1")).toBeNull();
    expect(readConversationRemindersAnswer({ kind: "other" }, pair, "ask-1")).toBeNull();
    expect(
      readConversationRemindersAnswer(
        {
          kind: CONVERSATION_REMINDERS_ANSWER_KIND,
          requestId: "ask-2",
          enabled: true,
        },
        pair,
        "ask-1",
      ),
    ).toBeNull();
  });

  it("answers one of the four draws for a readable message", () => {
    const base = {
      kind: CONVERSATION_REMINDERS_ANSWER_KIND,
      requestId: "ask-1",
      agentId: "agent-a",
      conversationId: "conversation-a",
      reminders: [{ messageId: "m-1", text: "context" }],
      error: null,
    };

    // Every draw carries the switch as well as the blocks: the panel's control is
    // painted from this load, so a draw that omitted the switch would leave the
    // control guessing. `known` is true here because an answer with no `known`
    // member is the store answering -- the old wire shape, read as stated.
    expect(readConversationRemindersAnswer({ ...base, enabled: false }, pair, "ask-1")).toEqual({
      kind: "disabled",
      reminders: [],
      show: false,
      known: true,
    });
    expect(readConversationRemindersAnswer({ ...base, enabled: true }, pair, "ask-1")).toEqual({
      kind: "reading",
      reminders: [{ messageId: "m-1", text: "context" }],
      show: true,
      known: true,
    });
    expect(
      readConversationRemindersAnswer({ ...base, enabled: true, reminders: [] }, pair, "ask-1"),
    ).toEqual({ kind: "empty", reminders: [], show: true, known: true });
    expect(
      readConversationRemindersAnswer({ ...base, enabled: true, error: "refused" }, pair, "ask-1"),
    ).toEqual({ kind: "failed", reminders: [], show: true, known: true });
    expect(
      readConversationRemindersAnswer(
        { ...base, enabled: true, conversationId: "conversation-b" },
        pair,
        "ask-1",
      ),
    ).toEqual({ kind: "dropped", reminders: [], show: true, known: true });
  });

  it("reads the store-answered answer as a stated switch, in both directions", () => {
    // The wire rule: `known` is OMITTED when the store answered, and present as
    // `false` only when the drawn value is the build's default. Absent and
    // `known: true` are not two spellings of the same answer -- the host never
    // sends the second, and reading it as the default would make every stored
    // "off" claim to be a default.
    const base = {
      kind: CONVERSATION_REMINDERS_ANSWER_KIND,
      requestId: "ask-1",
      agentId: "agent-a",
      conversationId: "conversation-a",
      reminders: [],
      error: null,
    };

    // Omitted: the store answered.
    const stated = readConversationRemindersAnswer({ ...base, enabled: false }, pair, "ask-1");

    expect(stated?.show).toBe(false);
    expect(stated?.known).toBe(true);

    // Present as `false`: nothing was ever stored, so this is the default.
    const defaulted = readConversationRemindersAnswer(
      { ...base, enabled: false, known: false },
      pair,
      "ask-1",
    );

    expect(defaulted?.show).toBe(false);
    expect(defaulted?.known).toBe(false);
  });

  it("refuses an answer that names no switch rather than reading it as off", () => {
    // A body with no boolean `enabled` states nothing about the switch, and `false`
    // is a claim. The reader refuses it, so the panel keeps drawing no control
    // rather than one pinned at a value the host never sent.
    expect(
      readConversationRemindersAnswer(
        {
          kind: CONVERSATION_REMINDERS_ANSWER_KIND,
          requestId: "ask-1",
          agentId: "agent-a",
          conversationId: "conversation-a",
          reminders: [],
          error: null,
        },
        pair,
        "ask-1",
      ),
    ).toBeNull();
  });
});
