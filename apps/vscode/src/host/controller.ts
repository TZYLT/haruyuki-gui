/**
 * The composition root: the one place the parts in this directory are assembled
 * into a running shell.
 *
 * Every other module in `host/` takes its collaborators as injected arguments,
 * which is what makes each of them testable and none of them runnable alone.
 * This file supplies the arguments. It adds no capability of its own; its whole
 * value is the order things are created in, and one step of that order is a hard
 * constraint rather than a preference.
 *
 * The order, and why only this one works
 *
 *   1. The panel exists -- it owns the only message sink this host has.
 *   2. The outbox is bound to that panel's `postMessage`.
 *   3. The frame forwarder subscribes to the core's frames THROUGH the outbox.
 *   4. The command path is created over the same core and outbox.
 *   5. Only now is the child started.
 *
 *   Step 3 before step 5 is the constraint. The core subscribes to its engine and
 *   emits its first frame batch while it starts, before it answers `ready`; a
 *   forwarder installed afterwards therefore loses that batch, and the symptom is
 *   a panel that reports itself connected and then renders nothing. It was
 *   measured, not reasoned about, so a test here records the call order rather
 *   than the end state -- an end-state assertion cannot see this mistake.
 *
 * Lazy, then exactly once
 *
 *   `open()` starts the child at most once per activation, and a second call only
 *   reveals the panel that is already open. This is what keeps a window where
 *   nobody opened the panel free of a forked process and a spawned engine, which
 *   is the cost the lazy-activation design exists to avoid; a second start would
 *   also be a second engine over the same user data.
 *
 * Refusals are shown in the panel, never announced
 *
 *   A shell that cannot find an engine, has no tested build of one, or has no
 *   workspace folder still opens its panel and says so there. The editor's
 *   notification surface is deliberately unused: a toast that appears once and
 *   cannot be reopened is a worse home for "pick an engine directory" than a page
 *   that stays.
 *
 *   The wire message is `status`, which the panel already reads, and its phase
 *   word is the one the status bar rendered -- after that render it is the single
 *   spelling of the state in this process, so no second table here decides how a
 *   phase is named.
 *
 * What this file does not own
 *
 *   - Teardown order and the shutdown budget: `./lifecycle.ts`.
 *   - The editor's API: `../extension.ts` builds this assembly and passes the
 *     answers in, so nothing here imports `vscode`.
 *   - The engine's argv and environment: `./host-port.ts`.
 */

import { join } from "node:path";
import { listConversationPage, type ConversationTarget } from "@haruyuki/core";

import { createPageLink } from "./page-link.js";
import { createPagePosters } from "./page-posters.js";
import { createConversationChannel } from "./conversation-channel.js";
import { createConversationFeed } from "./conversation-feed.js";
import { abortPanelTurn } from "./panel-abort.js";
import { createPanelChat, type PanelChat } from "./panel-chat.js";
import { createPanelDrafts } from "./panel-drafts.js";
import { createPanelSender, type PanelCommandInvoker } from "./conversation-send.js";
import {
  CoreProcessHost,
  type CoreHost,
  type LogListener,
  type StatusListener,
} from "./core-host.js";
import { createPanelDraftSync } from "./draft-sync.js";
import { createPanelReloadSync } from "./reload-sync.js";
import { homeRefusalOf } from "./engine-failure.js";
import { isHomeClaimed } from "./home-claim.js";
import { createVSCodeHostPort } from "./host-port.js";
import {
  actionOf,
  applyDisplayPrefsChange,
  bridgeAnnouncementOf,
  storedDisplayPrefs,
  type DisplayPrefsPublished,
  type ReportedFailure,
  type StatusMessage,
} from "./panel-messages.js";
import type { PageId } from "@haruyuki/ui";

import type { Controller, ControllerOptions } from "./controller-contract.js";
import { createControllerStart } from "./controller-start.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "./panel.js";
import { createPanelPrefsStore } from "./prefs.js";
import { createSecureInboundAnswerer } from "./secrets.js";

export type { Controller, ControllerEditor, ControllerOptions } from "./controller-contract.js";

/** Where the built core child sits, relative to the installed extension root. */
const CORE_ENTRY_RELATIVE = join("dist", "core.mjs");

/** Where the assembly is in its own lifecycle. */
type Phase = "idle" | "started" | "closed";

/**
 * Build the assembly.
 *
 * Nothing is started here: this returns a handle whose `open` does the work, so
 * an activation that merely installs it pays for a closure and nothing else.
 *
 * @param options the injected shell answers
 * @returns the handle the entry installs
 */
export function createController(options: ControllerOptions): Controller {
  const { log } = options;

  // The port is built once: it holds the secret store and the shutdown callbacks
  // for the whole session, and a second one would be a second store.
  const port = createVSCodeHostPort({
    secrets: options.secrets,
    storageRoot: options.storageRoot,
    ensureDirectory: options.ensureDirectory,
    toFileUri: options.toFileUri,
    log: (line) => {
      log.write(line);
    },
  });

  // The panel's display choices live in their own file under the same storage
  // root, never in a layout document: this shell keeps no layout, so a choice
  // made in the panel has nowhere else to go. Built once per activation and
  // loaded once; a second store over the same path would be a second writer.
  const prefs = createPanelPrefsStore({
    globalStorage: options.storageRoot,
    log: (code, detail) => {
      log.event(code, detail);
    },
  });

  // The child's secret requests are answered from the same store the host's own
  // `secure` calls reach, so the two directions cannot disagree about a value.
  const answerSecret = createSecureInboundAnswerer({
    store: port.secure,
    log: (line) => {
      log.write(line);
    },
  });

  const core: CoreHost =
    options.core ??
    new CoreProcessHost({
      entryPath: join(options.extensionPath, CORE_ENTRY_RELATIVE),
      secureInbound: answerSecret,
    });

  // Which conversation the panel shows: one resolution per ready child.
  const conversation = createConversationFeed({
    invoke: (call) => core.invoke(call),
    log: (code, detail) => log.event(code, detail),
  });

  // The drafts live under the extension's global storage, beside the display
  // preferences and for the same reason: they have to outlive the panel.
  const drafts = createPanelDrafts({
    globalStorage: options.storageRoot,
    log: (code, detail) => log.event(code, detail),
  });

  const draftSync = createPanelDraftSync(drafts, (code) => log.event(code, {}));

  // The reload state, one per conversation for the whole window. Kept beside the
  // drafts because it is the same problem in a different vocabulary: two documents
  // showing one conversation have to agree, and this process is where they meet.
  const reloadSync = createPanelReloadSync((code) => log.event(code, {}));

  function makeChat(target: ConversationTarget | null): PanelChat {
    return createPanelChat({
      sender: createPanelSender({ invoke: (call) => core.invoke(call) }),
      knownPair: () => target ?? conversation.identity,
      ...(target !== null ? {} : { adopt: conversation.adopt }),
      abort: (conversationId, agentId) =>
        abortPanelTurn(
          (call: Parameters<PanelCommandInvoker>[0]) => core.invoke(call),
          conversationId,
          (code, detail) => log.event(code, detail),
          agentId,
        ),
      drafts,
      log: (code, detail) => log.event(code, detail),
    });
  }

  let primaryChat = makeChat(null);
  const selectedChats = new Map<string, PanelChat>();

  function chatFor(target: ConversationTarget | null): PanelChat {
    const primary = conversation.identity;
    if (
      target === null ||
      (target.agentId === primary?.agentId && target.conversationId === primary.conversationId)
    ) {
      return primaryChat;
    }

    const key = JSON.stringify([target.agentId, target.conversationId]);
    const chat = selectedChats.get(key) ?? makeChat(target);
    selectedChats.set(key, chat);
    return chat;
  }

  let phase: Phase = "idle";
  let starting: Promise<void> | null = null;

  /**
   * Whether teardown has run.
   *
   * A function rather than a comparison because the answer can change during an
   * `await`: this file closes asynchronously, and a start that is waiting for a
   * child may be in flight while it does. Reading the variable directly twice
   * would be narrowed by the compiler to "the same as the first read", which is
   * the opposite of what has to be checked.
   *
   * @returns whether the assembly is closed
   */
  function isClosed(): boolean {
    return phase === "closed";
  }

  /** The panel host, built on the first open and kept for the session. */
  let panel: PanelHost | null = null;

  /**
   * Every open page's poster, one family per message kind.
   *
   * Families rather than slots: the host can show several pages at once, and a
   * slot would mean only the page opened last ever heard a status. The first tab
   * would then be a connected document showing whatever it saw at mount, with no
   * way to learn that the engine had since become ready or failed.
   */
  const statusPosters = createPagePosters<StatusMessage>();
  const prefsPosters = createPagePosters<DisplayPrefsPublished>();

  /** Tell every open page's document; nothing happens while none is open. */
  const postStatus = (message: StatusMessage): void => {
    lastStatus = message;
    statusPosters.post(message);
  };

  /**
   * Tell the panel that is open what display preference is stored.
   *
   * A panel is a fresh document on every open and every reload, so this is the
   * only message that carries a choice from an earlier session. Posted when a
   * document announces itself -- the one moment it is certainly listening -- and
   * again when the store's load settles, because that load starts with the
   * assembly and a panel opened first can speak before the file is read.
   */
  function publishDisplayPrefs(): void {
    prefsPosters.post(storedDisplayPrefs((key) => prefs.get(key)));
  }

  void prefs.ready.then(publishDisplayPrefs);

  /** Subscriptions this file installed, unwound by `close`. */
  const installed: { dispose(): void }[] = [];

  /**
   * The open panels' directions, one per page and one per instance of it.
   *
   * Keyed rather than singular because the panel host can show several pages at
   * once, and keyed by instance as well because it can now show two documents of
   * one page. A single slot per page would let the second document's link replace
   * the first's, and the first tab would then be a connected document nobody was
   * posting to -- it would sit on a stale status forever.
   */
  const links = new Map<PageId, Map<string, PanelLink>>();

  /**
   * The last status this host told any panel.
   *
   * A closed panel is not a stopped core: the child keeps running and the
   * status bar keeps its word, so a panel that is opened again is a new document
   * looking at a phase nobody will re-report. Without this replay the reopened
   * panel would show a frame and no status until the next unrelated change --
   * which for a refused start is never.
   */
  let lastStatus: StatusMessage | null = null;

  const start = createControllerStart({
    options,
    core,
    conversation,
    paths: port.paths,
    capabilities: port.capabilities,
    log,
    isClosed,
    postStatus,
    lastStatus: () => lastStatus,
  });

  function startForEntry(retry = false): Promise<void> {
    if (phase === "closed") return Promise.resolve();
    if (starting !== null) return starting;
    if (phase === "started" && (!retry || options.status.state !== "failed")) {
      return Promise.resolve();
    }

    phase = "started";
    log.event("HOST_START_BEGIN", {});
    starting = start.startOnce().finally(() => {
      starting = null;
    });
    return starting;
  }

  /** The two directions for one page's panel, installed the moment it exists. */
  const link: PanelLinkFactory = (concrete, pageId, instanceKey, params): PanelLink => {
    const agentId = params?.["agentId"];
    const conversationId = params?.["conversationId"];
    const target =
      typeof agentId === "string" &&
      agentId !== "" &&
      typeof conversationId === "string" &&
      conversationId !== ""
        ? { agentId, conversationId }
        : null;
    const feed =
      target === null
        ? conversation
        : createConversationFeed({
            target,
            invoke: (call) => core.invoke(call),
            log: (code, detail) => log.event(code, detail),
          });
    return createPageLink(
      {
        core,
        conversation: feed,
        prefs,
        log,
        statusPosters,
        prefsPosters,
        links,
        publishDisplayPrefs,
        lastStatus: () => lastStatus,
        rememberStatus: (message) => {
          // The shared replay cell is what a page opened later is told on
          // arrival. The last page to speak wins, which is what "the status
          // bar's word" means.
          lastStatus = message;
        },
        handleAction: start.handleAction,
        ...(pageId !== "conversation"
          ? {}
          : {
              draftSync,
              reloadSync,
              writable: () => concrete.active !== false,
            }),
        chat: {
          send: (text) => chatFor(target).send(text),
          stop: () => chatFor(target).stop(),
          readDraft: () => chatFor(target).readDraft(),
          writeDraft: (text) => chatFor(target).writeDraft(text),
        },
      },
      { announcementOf: bridgeAnnouncementOf, applyDisplayPrefsChange, actionOf },
      concrete as never,
      pageId,
      instanceKey,
    );
  };

  /** One status snapshot from the child, to both sinks. */
  const onStatus: StatusListener = (snapshot) => {
    if (snapshot.phase === "failed") {
      primaryChat = makeChat(null);
      selectedChats.clear();
    }

    // Every command waiting on the child that just ended is now unanswerable, and
    // the panels must stop showing it as running. A settled result is left alone:
    // it is a fact about a process that already answered, not a request.
    if (snapshot.phase === "failed" || snapshot.phase === "stopped") reloadSync.failAll();

    // The status bar owns the phase-to-word mapping, so nothing here repeats it.
    options.status.apply(snapshot);

    // A phase change is the only warning this host gets that the child it is
    // about to command has gone. Without a line here, a command refused with
    // "not connected" reads as a command bug rather than as the child's exit.
    log.event("CORE_STATUS", {
      phase: snapshot.phase,
      ...(snapshot.failure === undefined ? {} : { kind: snapshot.failure.kind }),
    });

    // The child's own failure is forwarded whole. It is the crash and
    // start-failed case, and the panel has to be able to render it: the phase
    // alone would leave the error surface with a heading and no facts.
    //
    // The one thing added here is the held-home name. A refused home arrives as
    // a plain start failure because the frozen engine taxonomy has no code for
    // it; the panel can only name the cause if this process says which failure
    // it was, and the evidence is on disk rather than in the sentence.
    const failure: ReportedFailure | undefined =
      snapshot.failure === undefined
        ? undefined
        : {
            ...snapshot.failure,
            ...homeRefusalOf(
              snapshot.failure,
              port.paths.userData,
              isHomeClaimed(port.paths.userData),
            ),
          };

    postStatus({
      kind: "status",
      phase: options.status.state,
      ...(failure === undefined ? {} : { failure }),
    });
  };

  /** One log line from the child, tagged so a pasted log names its source. */
  const onLog: LogListener = (entry) => {
    log.write(`[core] ${entry.line}`);
  };

  installed.push({ dispose: core.onStatus(onStatus) });
  installed.push({ dispose: core.onLog(onLog) });

  return {
    prefs,
    onConversationChanged: conversation.subscribe,
    activeConversation: () => panel?.activeConversation?.(),

    open(
      pageId: PageId = "conversation",
      params: Readonly<Record<string, unknown>> = {},
      column?: number,
    ): void {
      if (phase === "closed") return;

      // The panel first, always: the outbox is bound to its `postMessage`, and
      // the forwarder has to exist before the child can emit anything. Its own
      // `open` is the idempotent step, so a second call only reveals it.
      panel ??= options.createPanel(link);

      // The params travel through untouched: they are what the panel host reads
      // its instance key out of, and a caller that named a second view of a page
      // must reach the host as that view rather than as the page's default one.
      if (column === undefined) panel.open(pageId, params);
      else panel.open(pageId, params, column);

      void startForEntry();
    },

    async listConversations(after, retry) {
      await startForEntry(retry);

      if (options.status.state !== "connected") {
        return { ok: false, reason: lastStatus?.failure?.detail ?? "The engine is unavailable." };
      }

      const result = await listConversationPage(
        (call) => core.invoke(call),
        conversation.identity,
        after,
      );
      const primary = after === null && result.ok ? result.rows[0] : undefined;

      if (primary?.conversationId === "default" && conversation.identity === null) {
        conversation.adopt(primary);
      }

      return result;
    },

    async close(): Promise<void> {
      if (phase === "closed") return;

      phase = "closed";

      // Snapshot before disposing: a link's own `dispose` removes its entry, so
      // iterating the maps directly would skip every other one.
      const open = [...links.values()].flatMap((byInstance) => [...byInstance.values()]);

      for (const handle of open) handle.dispose();

      links.clear();
      statusPosters.clear();
      prefsPosters.clear();

      for (const subscription of installed.splice(0)) {
        try {
          subscription.dispose();
        } catch {
          log.event("HOST_UNSUBSCRIBE_FAILED", {});
        }
      }

      // Flushed before the panel lets go. The lifecycle abandons a webview whose
      // `close` outlives its slice of the teardown budget, and one of the two
      // must not be able to strand the other: a preference that was still inside
      // the write window has to reach the disk. The store refuses mutations from
      // here on, which is its documented closed state rather than a timer left
      // behind a host that is going away.
      await Promise.all([prefs.close(), draftSync.close()]);

      // After the documents, not before: a receipt published while the links are
      // still installed reaches panels that are about to be disposed, and one of
      // them could post into a document the host no longer owns.
      reloadSync.dispose();

      await panel?.close();
    },
  };
}
