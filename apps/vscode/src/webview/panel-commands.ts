/**
 * The page's half of the command channel: one action at a time, named.
 *
 * Why this is its own module
 *   `panel-transport-host.tsx` is the document's whole transport seam and it is
 *   close to the size this repository allows a file. This half has one job --
 *   send an action, wait for the answer that names it, drop the answers that are
 *   not its own -- and every branch of it is testable without a rendered page.
 *
 * Why every ask carries two names
 *   The per-ask nonce settles exactly one ask, so an answer cannot be handed to a
 *   later question about a different action. The binding nonce is minted for one
 *   (agent, conversation) pair and thrown away when the page rebinds: a reply that
 *   arrives after the reader moved on belongs to the operation that asked, not to
 *   the page looking at something else now, and writing it there would report an
 *   outcome for a command the reader did not run on this binding.
 *
 * Why a missing answer is `unknown` and not a refusal
 *   The host may never answer: the link can be disposed, the document replaced, or
 *   the engine silent past the budget. The action may still have run, so saying it
 *   did not would be the one claim a reader would act on. The budget resolves
 *   `unknown`, which the command surface already draws as "read the result back".
 */

import type { CommandReply } from "@haruyuki/core";
import type {
  CompactionTransport,
  ConversationCommandTransport,
  ReloadCommandResult,
} from "@haruyuki/ui";

import { classifyReloadReply } from "../shared/reload-result.js";
import {
  isPanelCommandPath,
  panelCommandRunMessage,
  readPanelCommandReply,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";

/**
 * How long this page waits for one action's answer.
 *
 * Shorter than the host's own command budget on purpose: the host answers a
 * command it can name with a refusal within that budget, so an answer that never
 * came is a lost link rather than a slow engine. Waiting as long as the pipe
 * would leave the reader's button spinning past anything useful.
 */
const SCRIPT_REPLY_WAIT_MS = 60_000;

/**
 * The canonical tree word whose availability is the host's proof, not this list.
 *
 * `/clear` is carried by the channel like any other path, but whether it may run
 * depends on the backend and the engine build -- facts only the host observes.
 * The host publishes the verdict on its status message and re-checks it before it
 * acts; this document never decides it, and an absent verdict is not permission.
 */
const CLEAR_PATH = "clear";

/** The last number this document gave a command run. */
let runSeq = 0;

/** The last number this session gave a binding. */
let bindingSeq = 0;

/**
 * Name one command run.
 *
 * @returns a name no earlier run in this session used
 */
function mintNonce(): string {
  runSeq += 1;

  return `panel-command-${String(runSeq)}`;
}

/**
 * Name one binding.
 *
 * @returns a name no earlier binding in this session used
 */
function mintBindingNonce(): string {
  bindingSeq += 1;

  return `panel-binding-${String(bindingSeq)}`;
}

/** What one ask is waiting for, and the timer that ends the wait. */
interface PendingRun {
  readonly resolve: (reply: CommandReply | null) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** The page's command channel, as the panel host hands it to a page. */
export interface PanelCommands {
  /** The transport a conversation page reads; `supports` and `run` are its verbs. */
  readonly transport: ConversationCommandTransport;
  readonly selectTopic: NonNullable<CompactionTransport["selectBlock"]>;
  /**
   * Offer one inbound message to this channel.
   *
   * Every message is offered: the reader refuses the kinds that are not this
   * family and the ones that name an ask this page is not waiting on.
   *
   * @param raw whatever the host posted
   */
  receive(raw: unknown): void;
  /** Settle every ask as unknown and ignore anything later. */
  dispose(): void;
}

/** What one channel needs from the page it serves. */
export interface PanelCommandsOptions {
  /** Post into the webview's channel; the caller owns the API handle. */
  readonly post: (message: unknown) => void;
  /** The binding this transport acts on; both facts are the host's, not the page's. */
  readonly scope: PanelCommandScope;
  readonly epoch?: number;
  /**
   * Whether the host published proof that `/clear` may run its own path.
   *
   * Absent is "the host said nothing", which is neither a refusal nor permission:
   * the command stays unavailable, and the reason a reader sees is the one the
   * shared table already carries for an unproven backend.
   */
  readonly clearSupported?: boolean;
}

/**
 * Build one binding's command channel.
 *
 * @param options the binding and the poster
 * @returns the channel, with its transport
 */
export function createPanelCommands(options: PanelCommandsOptions): PanelCommands {
  const bindingNonce = mintBindingNonce();
  const pending = new Map<string, PendingRun>();
  let disposed = false;

  /**
   * End one ask with the answer it was waiting for.
   *
   * @param nonce the ask to settle
   * @param result what it came to
   */
  function settle(nonce: string, result: CommandReply | null): void {
    const ask = pending.get(nonce);

    if (ask === undefined) return;

    pending.delete(nonce);
    clearTimeout(ask.timer);
    ask.resolve(result);
  }

  function request(path: string, args: string): Promise<CommandReply | null> {
    // A path outside the whitelist is refused here as well as on the host: the
    // page's menu should never offer one, and an ask that could only be refused
    // is not worth a round trip.
    if (!isPanelCommandPath(path)) {
      return Promise.resolve({
        ok: false,
        code: "COMMAND_UNKNOWN_CAPABILITY",
        detail: "this action is not carried by the panel's command channel",
      });
    }

    if (disposed) {
      return Promise.resolve(null);
    }

    return new Promise<CommandReply | null>((resolve) => {
      const nonce = mintNonce();
      const timer = setTimeout(() => {
        settle(nonce, null);
      }, SCRIPT_REPLY_WAIT_MS);

      // Registered before the ask leaves, so an answer that comes back in the
      // same tick already has its slot.
      pending.set(nonce, { resolve, timer });

      try {
        options.post(panelCommandRunMessage(options.scope, bindingNonce, nonce, path, args));
      } catch {
        settle(nonce, null);
      }
    });
  }

  async function run(path: string, args: string): Promise<ReloadCommandResult> {
    // A path whose availability is the host's proof is refused before the ask
    // when the proof is absent: a run the page already allowed can go stale
    // between the reading and the press, and sending it would ask the host to
    // decide something the page has not been told.
    if (path === CLEAR_PATH && options.clearSupported !== true) {
      return { kind: "refused", reason: null };
    }

    const reply = await request(path, args);
    return reply === null ? { kind: "unknown" } : classifyReloadReply(reply);
  }

  const transport: ConversationCommandTransport = {
    // The pair the transport is scoped by, in the shape the command store files
    // runs under. It changes when the binding does, which is what keeps two
    // bindings' receipts apart.
    scopeKey: JSON.stringify([
      options.scope.agentId,
      options.scope.conversationId,
      options.epoch ?? null,
    ]),
    supports: (path: string): boolean =>
      path === CLEAR_PATH ? options.clearSupported === true : isPanelCommandPath(path),
    run,
  };

  return {
    transport,
    async selectTopic(number) {
      const reply = await request("compact.select-topic", String(number));
      if (reply?.ok === false) return { ok: false, reason: reply.detail ?? reply.code };
      const data = reply?.completion === "answered" ? reply.data : null;
      if (
        typeof data === "object" &&
        data !== null &&
        "number" in data &&
        data.number === number &&
        "boundaryMessageId" in data &&
        typeof data.boundaryMessageId === "string" &&
        data.boundaryMessageId !== ""
      ) {
        return { ok: true, selection: { number, boundaryMessageId: data.boundaryMessageId } };
      }
      return { ok: false, reason: "The panel could not confirm the topic selection." };
    },
    receive(raw: unknown): void {
      if (disposed) return;

      const reply = readPanelCommandReply(raw);

      if (reply === null) return;

      // A reply for another binding is the previous document's answer, or the
      // answer to an ask made before this page rebound. It is dropped rather than
      // resolved, because the ask it names does not exist here.
      if (reply.bindingNonce !== bindingNonce) return;

      settle(reply.nonce, reply.reply);
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;

      // Every ask still waiting is unknown: the answer may arrive after this
      // document is gone, and a promise left open would keep a caller's button
      // spinning in a page nobody is looking at any more.
      for (const ask of pending.values()) {
        clearTimeout(ask.timer);
        ask.resolve(null);
      }

      pending.clear();
    },
  };
}
