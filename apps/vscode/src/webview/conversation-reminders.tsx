/**
 * The conversation panel's reminder block: what the document asks for, and what
 * it may draw.
 *
 * ## Why the document asks at all
 *
 * The panel is a browser context. The display preference lives in the extension's
 * own state and the reminder text lives in the engine's answer, so neither is
 * reachable from the document: it asks its host one question, naming no pair, and
 * the host answers from the conversation the panel is bound to and the switch the
 * reader stored. The answer says whether that switch was on, which is why a
 * document can tell "the reader turned this off" from "this turn carried nothing"
 * without ever reading the preference itself.
 *
 * ## Why a late answer is dropped here as well as there
 *
 * The host drops a read whose binding or activation moved while it was in flight.
 * The document checks again, for its own facts: the pair this page draws can
 * change between the request and the answer (a re-bind, a restored panel), and an
 * answer whose stamp is no longer the pair on screen is not this page's answer.
 * The effect's own cleanup is the second guard: a request whose effect was torn
 * down is no longer listening, so its answer cannot land.
 *
 * ## Why the message kinds are spelled in two files
 *
 * The host side of this family lives in `host/conversation-reminders.ts`, and the
 * shell publishes no shared module for it. Both files spell the two constants and
 * both pin them with a test, so a change that lands on one side fails on the other
 * rather than silently posting a message nobody reads.
 */

import { useEffect, useRef, useState, type ComponentType, type ReactElement } from "react";

import { useConversationTransport, type PageDefinition, type PageProps } from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";

/** Document to host: read the reminders of the conversation this document shows. */
export const CONVERSATION_REMINDERS_REQUEST_KIND = "conversation.reminders.request";

/** Host to document: the reading, the switch, or the failure that replaced them. */
export const CONVERSATION_REMINDERS_ANSWER_KIND = "conversation.reminders.answer";

/** The pair one reading is made for. */
export interface ConversationRemindersScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One reminder, in the shape the shared block draws. */
export interface ConversationReminderReading {
  readonly messageId: string;
  readonly text: string;
}

/**
 * What one request produced.
 *
 * `disabled` is the reader's stored switch being off and `empty` is a page that
 * carried no reminder: both draw nothing, and keeping them apart is what the
 * panel needs if it ever wants to say which one it is. `dropped` is an answer
 * that belonged to the pair this page left.
 */
export interface ConversationRemindersLoad {
  readonly kind: "reading" | "empty" | "disabled" | "failed" | "dropped";
  /** The latest turn's reminders, in message order; empty for every other kind. */
  readonly reminders: readonly ConversationReminderReading[];
}

/** The load a page that has not asked yet holds. */
export const NO_CONVERSATION_REMINDERS_LOAD: ConversationRemindersLoad = Object.freeze({
  kind: "dropped",
  reminders: Object.freeze([]) as readonly ConversationReminderReading[],
});

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One answer's reminder, or `null` when it is not one this document may draw.
 *
 * @param value the raw element
 * @returns the reminder, or `null`
 */
function reminderOf(value: unknown): ConversationReminderReading | null {
  if (!isRecord(value)) return null;

  const messageId = value["messageId"];
  const text = value["text"];

  if (typeof messageId !== "string" || messageId === "") return null;
  if (typeof text !== "string") return null;

  return { messageId, text };
}

/**
 * Read one host answer against the pair this page is drawing.
 *
 * @param raw the untrusted answer
 * @param pair the pair the page draws, or `null` when it names none
 * @param requestId the id the request carried
 * @returns the load, or `null` when the message is not this request's answer
 */
export function readConversationRemindersAnswer(
  raw: unknown,
  pair: ConversationRemindersScope | null,
  requestId: string,
): ConversationRemindersLoad | null {
  if (!isRecord(raw)) return null;
  if (raw["kind"] !== CONVERSATION_REMINDERS_ANSWER_KIND) return null;
  if (raw["requestId"] !== requestId) return null;

  // The switch is the host's, and it is authoritative in both directions: an
  // answer that says off draws nothing whatever else it carries.
  if (raw["enabled"] === false) {
    return { kind: "disabled", reminders: [] };
  }

  if (raw["enabled"] !== true) return null;

  const error = raw["error"];

  if (typeof error === "string" && error !== "") {
    return { kind: "failed", reminders: [] };
  }

  const stampAgent = raw["agentId"];
  const stampConversation = raw["conversationId"];

  if (typeof stampAgent !== "string" || typeof stampConversation !== "string") {
    return { kind: "failed", reminders: [] };
  }

  // The stamp is the host's attribution; a reading that names another pair is not
  // this page's answer, whatever it says.
  if (pair === null || stampAgent !== pair.agentId || stampConversation !== pair.conversationId) {
    return { kind: "dropped", reminders: [] };
  }

  const rawReminders = raw["reminders"];

  if (!Array.isArray(rawReminders)) return { kind: "failed", reminders: [] };

  const reminders: ConversationReminderReading[] = [];

  for (const entry of rawReminders) {
    const reminder = reminderOf(entry);

    if (reminder === null) return { kind: "failed", reminders: [] };

    reminders.push(reminder);
  }

  return reminders.length === 0 ? { kind: "empty", reminders: [] } : { kind: "reading", reminders };
}

/**
 * Ask the host for this conversation's reminders, and keep the answer that is ours.
 *
 * @param pair the pair the page draws, or `null` when it names none
 * @returns the load the page draws from
 */
export function useConversationReminders(
  pair: ConversationRemindersScope | null,
): ConversationRemindersLoad {
  const agentId = pair?.agentId ?? null;
  const conversationId = pair?.conversationId ?? null;
  const [load, setLoad] = useState<ConversationRemindersLoad>(NO_CONVERSATION_REMINDERS_LOAD);
  const serial = useRef(0);

  useEffect(() => {
    if (agentId === null || conversationId === null) {
      setLoad(NO_CONVERSATION_REMINDERS_LOAD);

      return;
    }

    const api = webviewApi();

    if (api === null) {
      // A page drawn outside a webview (a test, a plain browser) has no host to
      // ask and no reading to draw; that is a state, not a failure to report.
      setLoad(NO_CONVERSATION_REMINDERS_LOAD);

      return;
    }

    serial.current += 1;
    const requestId = `conversation-reminders-${String(serial.current)}`;
    const requested: ConversationRemindersScope = { agentId, conversationId };
    let live = true;

    const onMessage = (event: MessageEvent): void => {
      if (!live) return;

      const answer = readConversationRemindersAnswer(event.data, requested, requestId);

      if (answer === null) return;

      live = false;
      setLoad(answer);
    };

    globalThis.addEventListener?.("message", onMessage);

    api.postMessage({
      kind: CONVERSATION_REMINDERS_REQUEST_KIND,
      requestId,
    });

    return () => {
      live = false;
      globalThis.removeEventListener?.("message", onMessage);
    };
  }, [agentId, conversationId]);

  return load;
}

/**
 * The shared conversation page's props plus the reminders this panel hands it.
 *
 * The page's declared extras are erased to the page contract by the shared
 * definition, so the one prop this wrapper contributes is named here rather than
 * inferred from a component type the package does not publish.
 */
type ReminderPageProps = PageProps & {
  readonly reminders?: readonly { readonly text: string }[];
};

/**
 * Wrap one conversation page definition with this panel's reminder reading.
 *
 * The shared body is unchanged: this only supplies the prop it draws the block
 * from, read for the conversation this panel is bound to and only when the host
 * says the reader's stored switch is on.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component supplies the reading
 */
export function withConversationSystemReminders(shared: PageDefinition): PageDefinition {
  const Body = shared.component as unknown as ComponentType<ReminderPageProps>;

  function ConversationSystemRemindersPage(props: PageProps): ReactElement {
    const transport = useConversationTransport();
    const agentId = transport.agentId ?? null;
    const conversationId = transport.conversationId ?? null;
    const pair = agentId === null || conversationId === null ? null : { agentId, conversationId };
    const load = useConversationReminders(pair);

    return <Body {...props} {...(load.kind === "reading" ? { reminders: load.reminders } : {})} />;
  }

  return { ...shared, component: ConversationSystemRemindersPage };
}
