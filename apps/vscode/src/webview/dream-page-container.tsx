/**
 * The dream page's webview half: host readings in, dream verbs out.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/dream` draws one `DreamPageProps` and
 * owns no transport: it asks for a status, a settings reading, a note queue and
 * the three writes through the verbs it is handed, and draws the states it is
 * given. This module is the half inside a panel document. It holds the host's
 * statement of which pair this page may read, posts one request per verb, and
 * answers the page from the matching answer.
 *
 * ## Why the scope is stated by the host, never guessed here
 *
 * The document cannot see which conversation the extension host confirmed for
 * this panel, so it does not try: the first message the host posts is the pair
 * every later answer is read under, or the statement that it has none. Until
 * that statement arrives -- and whenever the host states none -- the page's
 * verbs answer the host's missing-binding sentence locally and no request is
 * posted, because a request sent without a scope is a request for a dream state
 * nobody named. A stated pair mounts the page under a new scope key, so the
 * body starts over instead of carrying one pair's draft and queue into another.
 *
 * ## Why an answer carries the scope it was read under
 *
 * A panel's conversation can be replaced while a request is in flight. The pair
 * travels with every answer, and an answer for a pair this document has left is
 * dropped rather than handed to the page under the current one: the reader
 * would otherwise see one Agent's queue under another Agent's heading for as
 * long as the new read takes.
 *
 * ## Why an answer names its request
 *
 * A page can have a second request of the same kind in flight -- a retry
 * pressed twice, or a save followed by its confirming read. An answer for any
 * other id is not news about what the page is waiting for, so it is dropped.
 *
 * ## Why it refuses to read an engine payload
 *
 * A status, a settings reading and a note row arrive already in the shared view
 * shapes; this module checks their members and forwards them untouched.
 * Rebuilding one from an engine payload would be a second decoder with a second
 * idea of what a note or a run is.
 *
 * ## Why the run verb is absent
 *
 * The manual run is not registered as a capability in this build, so no verb is
 * passed. The page's own contract turns that into "This host does not provide a
 * manual dream run", which is the true state rather than a button that fails on
 * press.
 *
 * ## Where the body comes from
 *
 * The body, its contract and its copy come from the `@haruyuki/ui` page entry,
 * the same place the page definitions and the rest of the shell's vocabulary
 * come from. A deep path into the renderer package's source would couple this
 * panel to a file layout rather than to a contract.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import {
  DreamPage,
  type DreamFailureKind,
  type DreamFailureView,
  type DreamNoteView,
  type DreamOutcome,
  type DreamPageActions,
  type DreamSettingsPatch,
  type DreamSettingsView,
  type DreamStatusView,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";

/* ------------------------------------------------------------------------- */
/* The messages this document speaks                                         */
/* ------------------------------------------------------------------------- */

/** The two ids a dream request is scoped by; the host's confirmed pair. */
export interface DreamPageScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The three readings this page may ask for. */
export type DreamPageReading = "status" | "settings" | "notes";

/** One finished read, in the shape the body draws. */
export type DreamPageReadingValue =
  | { readonly reading: "status"; readonly value: DreamStatusView }
  | { readonly reading: "settings"; readonly value: DreamSettingsView }
  | { readonly reading: "notes"; readonly notes: readonly DreamNoteView[] };

/** One confirmed write, answered from the read that followed it. */
export type DreamPageWriteValue =
  | { readonly write: "settings"; readonly value: DreamSettingsView }
  | { readonly write: "note-added"; readonly note: DreamNoteView }
  | { readonly write: "note-removed"; readonly deleted: boolean };

/** Every message this document posts, as one closed union. */
export type DreamPageRequestMessage =
  | {
      readonly kind: "dream.page.read";
      readonly requestId: string;
      readonly reading: DreamPageReading;
    }
  | {
      readonly kind: "dream.page.write-settings";
      readonly requestId: string;
      readonly patch: DreamSettingsPatch;
    }
  | {
      readonly kind: "dream.page.add-note";
      readonly requestId: string;
      readonly text: string;
      readonly queuedNotes: number | null;
    }
  | {
      readonly kind: "dream.page.remove-note";
      readonly requestId: string;
      readonly noteId: string;
    };

/** Every message this document accepts, as one closed union. */
export type DreamPageInboundMessage =
  | {
      readonly kind: "dream.page.binding";
      readonly scope: DreamPageScope | null;
      readonly reason?: string;
    }
  | {
      readonly kind: "dream.page.reading";
      readonly requestId: string;
      readonly scope: DreamPageScope;
      readonly result: DreamPageReadingValue;
    }
  | {
      readonly kind: "dream.page.written";
      readonly requestId: string;
      readonly scope: DreamPageScope;
      readonly result: DreamPageWriteValue;
    }
  | {
      readonly kind: "dream.page.failed";
      readonly requestId: string;
      readonly scope: DreamPageScope | null;
      readonly failure: DreamFailureView;
    };

/* ------------------------------------------------------------------------- */
/* The channel                                                               */
/* ------------------------------------------------------------------------- */

/** The panel channel this page needs: one send, one subscription. */
export interface DreamPagePort {
  /** Hand one request to the extension host. */
  post(message: DreamPageRequestMessage): void;
  /**
   * Listen for the host's statements and answers.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  subscribe(listener: (message: unknown) => void): () => void;
}

/**
 * The panel's own channel.
 *
 * A document without a host handle posts nothing and hears nothing, which is
 * the honest state for a plain browser: there is no host behind it to answer.
 *
 * @returns the channel backed by the panel bridge
 */
export function createWebviewDreamPagePort(): DreamPagePort {
  return {
    post(message: DreamPageRequestMessage): void {
      webviewApi()?.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      const onMessage = (event: MessageEvent): void => {
        listener(event.data);
      };

      globalThis.addEventListener?.("message", onMessage);

      return () => {
        globalThis.removeEventListener?.("message", onMessage);
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Reading the host's frames                                                 */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the finite number, or `null` */
function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns the pair, or `null` when it is not one */
function readScope(value: unknown): DreamPageScope | null {
  const record = readRecord(value);

  if (record === null) return null;

  const agentId = readText(record["agentId"]);
  const conversationId = readText(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** @param value any value @returns the switches record, or `null` */
function readSwitches(value: unknown): Record<string, boolean> | null {
  const record = readRecord(value);

  if (record === null) return null;

  const switches: Record<string, boolean> = {};

  for (const [key, on] of Object.entries(record)) {
    if (typeof on !== "boolean") return null;

    switches[key] = on;
  }

  return switches;
}

/** @param value any value @returns the status reading, or `null` */
function readStatusView(value: unknown): DreamStatusView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const enabled = record["enabled"];
  const nextEligibleAt = record["nextEligibleAt"];
  const runningRaw = record["running"];
  const lastRunRaw = record["lastRun"];

  if (typeof enabled !== "boolean" || nextEligibleAt === undefined) return null;
  if (runningRaw === undefined || lastRunRaw === undefined) return null;
  if (nextEligibleAt !== null && typeof nextEligibleAt !== "string") return null;

  let running: DreamStatusView["running"] = null;

  if (runningRaw !== null) {
    const run = readRecord(runningRaw);

    if (run === null) return null;

    const runId = readText(run["runId"]);
    const startedAt = readFiniteNumber(run["startedAt"]);
    const spentTokens = readFiniteNumber(run["spentTokens"]);
    const budgetTokens = readFiniteNumber(run["budgetTokens"]);
    const tier = run["tier"];

    if (runId === null || startedAt === null || spentTokens === null) return null;
    if (budgetTokens === null || (tier !== null && typeof tier !== "string")) return null;

    running = { runId, startedAt, spentTokens, budgetTokens, tier: tier === null ? null : tier };
  }

  let lastRun: DreamStatusView["lastRun"] = null;

  if (lastRunRaw !== null) {
    const last = readRecord(lastRunRaw);

    if (last === null) return null;

    const runId = readText(last["runId"]);
    const status = readText(last["status"]);
    const triggerSource = readText(last["triggerSource"]);
    const startedAt = readFiniteNumber(last["startedAt"]);
    const endedAt = last["endedAt"];

    if (runId === null || status === null || triggerSource === null || startedAt === null)
      return null;
    if (endedAt !== null && readFiniteNumber(endedAt) === null) return null;

    lastRun = {
      runId,
      status,
      triggerSource,
      startedAt,
      endedAt: endedAt === null ? null : readFiniteNumber(endedAt),
    };
  }

  return { enabled, running, nextEligibleAt, lastRun };
}

/** @param value any value @returns the settings reading, or `null` */
function readSettingsView(value: unknown): DreamSettingsView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const enabled = record["enabled"];
  const maxPerRun = readFiniteNumber(record["maxPerRun"]);
  const tiers = readSwitches(record["tiers"]);

  return typeof enabled === "boolean" && maxPerRun !== null && tiers !== null
    ? { enabled, maxPerRun, tiers }
    : null;
}

/** @param value any value @returns the note row, or `null` */
function readNoteView(value: unknown): DreamNoteView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const id = readText(record["id"]);
  const text = record["text"];
  const author = readText(record["author"]);
  const createdAt = readFiniteNumber(record["createdAt"]);
  const lastOutcome = record["lastOutcome"];

  if (id === null || typeof text !== "string" || author === null || createdAt === null) return null;
  if (lastOutcome !== undefined && lastOutcome !== null && typeof lastOutcome !== "string") {
    return null;
  }

  return {
    id,
    text,
    author,
    createdAt,
    lastOutcome: lastOutcome === undefined || lastOutcome === null ? null : lastOutcome,
  };
}

/** @param value any value @returns the note rows, or `null` */
function readNoteViews(value: unknown): readonly DreamNoteView[] | null {
  if (!Array.isArray(value)) return null;

  const rows: DreamNoteView[] = [];

  for (const entry of value) {
    const row = readNoteView(entry);

    if (row === null) return null;

    rows.push(row);
  }

  return rows;
}

/** The failure classes the page branches on. */
const FAILURE_KINDS: readonly DreamFailureKind[] = [
  "refused",
  "transport",
  "permission",
  "engine",
  "invalid",
  "malformed",
];

/** @param value any value @returns the failure, or `null` */
function readFailure(value: unknown): DreamFailureView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const kind = record["kind"];
  const message = record["message"];
  const engineText = record["engineText"];

  if (typeof kind !== "string" || !FAILURE_KINDS.includes(kind as DreamFailureKind)) return null;
  if (typeof message !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { kind: kind as DreamFailureKind, message, engineText: engineText ?? null };
}

/** @param value any value @returns the reading value, or `null` */
function readReadingValue(value: unknown): DreamPageReadingValue | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["reading"] === "status") {
    const reading = readStatusView(record["value"]);

    return reading === null ? null : { reading: "status", value: reading };
  }

  if (record["reading"] === "settings") {
    const reading = readSettingsView(record["value"]);

    return reading === null ? null : { reading: "settings", value: reading };
  }

  if (record["reading"] !== "notes") return null;

  const notes = readNoteViews(record["notes"]);

  return notes === null ? null : { reading: "notes", notes };
}

/** @param value any value @returns the write value, or `null` */
function readWriteValue(value: unknown): DreamPageWriteValue | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["write"] === "settings") {
    const reading = readSettingsView(record["value"]);

    return reading === null ? null : { write: "settings", value: reading };
  }

  if (record["write"] === "note-added") {
    const note = readNoteView(record["note"]);

    return note === null ? null : { write: "note-added", note };
  }

  if (record["write"] !== "note-removed") return null;

  const deleted = record["deleted"];

  return typeof deleted === "boolean" ? { write: "note-removed", deleted } : null;
}

/**
 * Narrow one window message to a statement or an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the message, or `null` when this message is not one of the family
 */
export function readDreamPageMessage(raw: unknown): DreamPageInboundMessage | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const kind = record["kind"];

  if (kind === "dream.page.binding") {
    const reason = record["reason"];

    if (reason !== undefined && typeof reason !== "string") return null;

    if (record["scope"] === null) {
      return reason === undefined
        ? { kind: "dream.page.binding", scope: null }
        : { kind: "dream.page.binding", scope: null, reason };
    }

    const scope = readScope(record["scope"]);

    return scope === null ? null : { kind: "dream.page.binding", scope };
  }

  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  if (kind === "dream.page.reading") {
    const scope = readScope(record["scope"]);
    const result = readReadingValue(record["result"]);

    return scope === null || result === null ? null : { kind, requestId, scope, result };
  }

  if (kind === "dream.page.written") {
    const scope = readScope(record["scope"]);
    const result = readWriteValue(record["result"]);

    return scope === null || result === null ? null : { kind, requestId, scope, result };
  }

  if (kind !== "dream.page.failed") return null;

  const failure = readFailure(record["failure"]);
  const scope = record["scope"] === null ? null : readScope(record["scope"]);

  return failure === null ? null : { kind, requestId, scope, failure };
}

/* ------------------------------------------------------------------------- */
/* The container                                                             */
/* ------------------------------------------------------------------------- */

/** The sentence a page draws when this document has no host to ask. */
const NO_HOST_TEXT = "This dream page has no host to read it from.";

/** The sentence a page draws when the host confirmed no conversation. */
const NO_BINDING_TEXT = "This dream page has no confirmed conversation, so nothing was read.";

/** The sentence for an answer this document could not read. */
const UNREADABLE_TEXT = "The dream answer could not be read.";

/** The sentence for an answer that belongs to a pair this document has left. */
const STALE_TEXT = "The dream page's confirmed conversation changed before the answer arrived.";

/** The scope key a page with no confirmed pair draws under. */
const NO_SCOPE_KEY = "dream:no-binding";

/**
 * The key one pair is drawn under.
 *
 * The page resets when this changes, so it must name every fact that makes an
 * answer belong to another panel session: both ids of the pair.
 *
 * @param scope the pair @returns the key
 */
function scopeKeyOf(scope: DreamPageScope): string {
  return `dream:${scope.agentId}:${scope.conversationId}`;
}

/** What this document knows about the host's pair. */
interface DreamPageBinding {
  /** The confirmed pair, or `null` while the host has none. */
  readonly scope: DreamPageScope | null;
  /** Why no pair is confirmed, when the host said why. */
  readonly reason: string | null;
  /** Whether the host has stated anything at all yet. */
  readonly stated: boolean;
}

/** The state a document starts in: no statement has arrived. */
const INITIAL_BINDING: DreamPageBinding = { scope: null, reason: null, stated: false };

/** One request this document is waiting for the host to answer. */
interface PendingRequest {
  /** The scope key the request was posted under. */
  readonly scopeKey: string;
  /** @param message the answer that arrived */
  readonly resolve: (message: DreamPageInboundMessage | null) => void;
}

/**
 * Turn one answer into an outcome, or the failure that prevented one.
 *
 * @param answer the answer, or `null` when nothing was posted
 * @param unavailable the failure a page with no host or no pair draws
 * @param decide the outcome when the answer is the one this verb asked for
 * @returns the page's outcome
 */
function outcomeOf<T>(
  answer: DreamPageInboundMessage | null,
  unavailable: DreamFailureView,
  decide: (message: DreamPageInboundMessage) => DreamOutcome<T> | null,
): DreamOutcome<T> {
  if (answer === null) return { ok: false, failure: unavailable };

  return (
    decide(answer) ?? {
      ok: false,
      failure: { kind: "malformed", message: UNREADABLE_TEXT, engineText: null },
    }
  );
}

/** The container's props. */
export interface DreamPageContainerProps {
  /** The channel to use, when a document or a test supplies its own. */
  readonly port?: DreamPagePort;
}

/**
 * The dream page inside a panel document.
 *
 * @param props the optional channel a test supplies
 * @returns the shared body drawing this document's state
 */
export function DreamPageContainer({ port }: DreamPageContainerProps): ReactElement {
  const channel = useMemo<DreamPagePort>(() => port ?? createWebviewDreamPagePort(), [port]);

  /**
   * Whether this document has a host to answer it.
   *
   * A supplied channel is a host by definition. The panel's own channel is one
   * only once the editor installed its handle; in a plain browser it posts into
   * nothing, so asking would draw a wait nobody can end.
   */
  const connected = useMemo<boolean>(() => port !== undefined || webviewApi() !== null, [port]);

  const [binding, setBinding] = useState<DreamPageBinding>(INITIAL_BINDING);

  /** The binding the async paths read, so a callback sees the committed state. */
  const bindingRef = useRef(binding);

  bindingRef.current = binding;

  /** The requests in flight, by the id they were posted under. */
  const waiting = useRef(new Map<string, PendingRequest>());

  /** The sequence the next request id is taken from; page-local is enough. */
  const sequence = useRef(0);

  /** The failure a page with no host or no pair draws instead of a reading. */
  const unavailable = useCallback((): DreamFailureView => {
    if (!connected) return { kind: "transport", message: NO_HOST_TEXT, engineText: null };

    return {
      kind: "transport",
      message: bindingRef.current.reason ?? NO_BINDING_TEXT,
      engineText: null,
    };
  }, [connected]);

  /**
   * Post one request and wait for the answer that names it.
   *
   * A document with no host, or one the host has not bound, answers locally and
   * posts nothing. A request whose scope was replaced before its answer arrived
   * is answered with the missing-binding failure rather than with a reading of
   * another pair; the page drops it by generation either way.
   *
   * @param request the request, with the id it will be answered under
   * @returns the answer, or `null` when nothing was posted
   */
  const ask = useCallback(
    (request: DreamPageRequestMessage): Promise<DreamPageInboundMessage | null> => {
      const current = bindingRef.current;
      const scope = current.scope;

      if (!connected || scope === null) return Promise.resolve(null);

      return new Promise<DreamPageInboundMessage | null>((resolve) => {
        waiting.current.set(request.requestId, { scopeKey: scopeKeyOf(scope), resolve });
        channel.post(request);
      });
    },
    [channel, connected],
  );

  /**
   * Take one inbound frame: a binding statement moves the page's scope, and an
   * answer settles the request it names if this document still wants it.
   *
   * @param message the narrowed message
   */
  const accept = useCallback((message: DreamPageInboundMessage): void => {
    if (message.kind === "dream.page.binding") {
      setBinding((current) => {
        if (message.scope === null) {
          const reason = message.reason ?? null;

          if (current.scope === null) {
            if (current.stated && current.reason === reason) return current;

            return { scope: null, reason, stated: true };
          }

          return { scope: null, reason, stated: true };
        }

        if (current.scope !== null && scopeKeyOf(current.scope) === scopeKeyOf(message.scope)) {
          return current;
        }

        return { scope: message.scope, reason: null, stated: true };
      });

      return;
    }

    const pending = waiting.current.get(message.requestId);

    if (pending === undefined) return;

    waiting.current.delete(message.requestId);

    const current = bindingRef.current.scope;
    const currentKey = current === null ? null : scopeKeyOf(current);
    const answerKey = message.scope === null ? null : scopeKeyOf(message.scope);

    // An answer read for a pair this document has left is not news about what is
    // on screen; it settles as a failure the page discards with its scope.
    if (currentKey === null || currentKey !== pending.scopeKey || answerKey !== pending.scopeKey) {
      pending.resolve({
        kind: "dream.page.failed",
        requestId: message.requestId,
        scope: current,
        failure: { kind: "transport", message: STALE_TEXT, engineText: null },
      });

      return;
    }

    pending.resolve(message);
  }, []);

  // The answer channel is installed before the first request is posted: a host
  // that states its pair in the same turn would otherwise answer a request that
  // no listener has been installed for yet.
  useEffect(
    () =>
      channel.subscribe((raw: unknown): void => {
        const message = readDreamPageMessage(raw);

        if (message === null) return;

        accept(message);
      }),
    [accept, channel],
  );

  const actions = useMemo<DreamPageActions>(() => {
    /**
     * Read the host's failure out of an answer, or `null` when it is not one.
     *
     * @param answer the answer @returns the failure, or `null`
     */
    const failureIn = (answer: DreamPageInboundMessage): DreamFailureView | null =>
      answer.kind === "dream.page.failed" ? answer.failure : null;

    return {
      readStatus: async (): Promise<DreamOutcome<DreamStatusView>> => {
        const answer = await ask({
          kind: "dream.page.read",
          requestId: nextId(sequence, "status"),
          reading: "status",
        });

        return outcomeOf(answer, unavailable(), (message) => {
          if (message.kind === "dream.page.failed") return { ok: false, failure: message.failure };
          if (message.kind !== "dream.page.reading") return null;
          if (message.result.reading !== "status") return null;

          return { ok: true, value: message.result.value };
        });
      },

      readSettings: async (): Promise<DreamOutcome<DreamSettingsView>> => {
        const answer = await ask({
          kind: "dream.page.read",
          requestId: nextId(sequence, "settings"),
          reading: "settings",
        });

        return outcomeOf(answer, unavailable(), (message) => {
          if (message.kind === "dream.page.failed") return { ok: false, failure: message.failure };
          if (message.kind !== "dream.page.reading") return null;
          if (message.result.reading !== "settings") return null;

          return { ok: true, value: message.result.value };
        });
      },

      readNotes: async (): Promise<DreamOutcome<readonly DreamNoteView[]>> => {
        const answer = await ask({
          kind: "dream.page.read",
          requestId: nextId(sequence, "notes"),
          reading: "notes",
        });

        return outcomeOf(answer, unavailable(), (message) => {
          if (message.kind === "dream.page.failed") return { ok: false, failure: message.failure };
          if (message.kind !== "dream.page.reading") return null;
          if (message.result.reading !== "notes") return null;

          return { ok: true, value: message.result.notes };
        });
      },

      writeSettings: async (patch): Promise<DreamOutcome<DreamSettingsView>> => {
        const answer = await ask({
          kind: "dream.page.write-settings",
          requestId: nextId(sequence, "write-settings"),
          patch,
        });

        return outcomeOf(answer, unavailable(), (message) => {
          const failure = failureIn(message);

          if (failure !== null) return { ok: false, failure };
          if (message.kind !== "dream.page.written") return null;
          if (message.result.write !== "settings") return null;

          return { ok: true, value: message.result.value };
        });
      },

      addNote: async (text, queuedNotes): Promise<DreamOutcome<DreamNoteView>> => {
        const answer = await ask({
          kind: "dream.page.add-note",
          requestId: nextId(sequence, "add-note"),
          text,
          queuedNotes,
        });

        return outcomeOf(answer, unavailable(), (message) => {
          const failure = failureIn(message);

          if (failure !== null) return { ok: false, failure };
          if (message.kind !== "dream.page.written") return null;
          if (message.result.write !== "note-added") return null;

          return { ok: true, value: message.result.note };
        });
      },

      removeNote: async (noteId): Promise<DreamOutcome<{ readonly deleted: boolean }>> => {
        const answer = await ask({
          kind: "dream.page.remove-note",
          requestId: nextId(sequence, "remove-note"),
          noteId,
        });

        return outcomeOf(answer, unavailable(), (message) => {
          const failure = failureIn(message);

          if (failure !== null) return { ok: false, failure };
          if (message.kind !== "dream.page.written") return null;
          if (message.result.write !== "note-removed") return null;

          return { ok: true, value: { deleted: message.result.deleted } };
        });
      },
    };
  }, [ask, unavailable]);

  const scopeKey = binding.scope === null ? NO_SCOPE_KEY : scopeKeyOf(binding.scope);

  return <DreamPage actions={actions} scopeKey={scopeKey} />;
}

/**
 * The next request id for one verb's family.
 *
 * Page-local is enough: the id only has to be unique within this document's
 * lifetime, which is what lets an answer be matched to the request that asked.
 *
 * @param sequence the counter @param family the verb's name @returns the id
 */
function nextId(sequence: { current: number }, family: string): string {
  sequence.current += 1;

  return `${family}-${String(sequence.current)}`;
}

/**
 * Wrap the shared page definition so the panel draws this document's container.
 *
 * Registration is the host's call; this wrapper is the one line it calls, the
 * same shape the memory and topics pages use. The shared definition still
 * supplies the id, title, icon and instance rule.
 *
 * The translator is left to the shared body's English defaults: the page's copy
 * sheet is its own and the ui entry publishes no dream translator factory yet,
 * so a shell that resolved only catalogue keys would half-translate one page.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's container
 */
export function withDreamPageContainer(shared: PageDefinition): PageDefinition {
  function DreamPageHost(_props: PageProps): ReactElement {
    return <DreamPageContainer />;
  }

  return { ...shared, component: DreamPageHost };
}
