/**
 * The desktop's composition of the shared memory, topic and dream data planes.
 *
 * Why this module exists
 *   `registerMemoryIpc`, `registerTopicIpc` and `registerTopicShowIpc` own
 *   attribution: each re-resolves the pane claim, builds the action request from
 *   the verified pair, and classifies the answer. What none of them owns is the
 *   command client, and a capability literal written in a shell file is the wiring
 *   smell the capability gate refuses. This module is the seam between the two: it
 *   composes the shared actions over one sender and registers the three routes, and
 *   it mounts the dream and schedule compositions beside them, so `main/services.ts`
 *   names one function and stays inside its size budget.
 *
 * Why one sender
 *   All four routes answer command capabilities through the same command
 *   lifecycle, so one {@link dispatchedSend} over the lifecycle's invoker serves
 *   them. The sender reports the command layer's failure codes in the engine
 *   client's vocabulary; the shared actions classify those, and the routes forward
 *   the classification. Nothing here inspects a reply's text.
 *
 * Why dream rides this composition
 *   The dream route needs the same four facts the other three need -- the
 *   `ipcMain` pair, the lifecycle's invoker, the pane claims and the sender
 *   ledger -- so it is registered here rather than from the composition root,
 *   whose file is already at its size budget. Its own composition lives in
 *   `dream-wiring.ts`; this module only names one more registrar.
 *
 * Why schedule rides this composition
 *   The scheduled-task route needs exactly the same four facts, and its own
 *   composition lives in `schedule-wiring.ts`. The composition root is still at
 *   its line budget, so that route is mounted here for the same reason dream is:
 *   one call site, one disposer, and no room taken from `main/services.ts`.
 *
 * Why autostart rides this composition
 *   The settings page's login-item route needs none of the four facts above, but
 *   it has the same mounting problem: its composition lives in
 *   `autostart-wiring.ts` and `main/services.ts` has no line left to name one
 *   more registrar. It is mounted here so the route keeps one call site and one
 *   disposer beside the others; it never touches the command client.
 *
 * Why the capability name comes from core
 *   The topic write has no request builder in the data plane yet: the engine's
 *   mark command is addressed by the shell, so the one place allowed to spell a
 *   capability name exports the constant. No wire id and no capability name
 *   appears below.
 *
 * What the topic service is given
 *   The desktop routes mount the three list shapes, the one write, the preview
 *   and the preview's export. The agent-wide list is a fan-out over a host
 *   conversation enumerator, which this build does not host, so the `all` shape
 *   answers `unavailable` with the sentence below rather than an empty list that
 *   would read as "this agent has no topics". The preview's two readers are the
 *   shared ones: the transcript page reader pages the stored messages with the
 *   engine's backward cursor, and the title reader walks the derived per-agent
 *   index, so locating a topic by title and rebuilding its span obey one rule
 *   in both shells. The
 *   export is the host's flow (`topic-export.ts`): it names the absolute target,
 *   the overwrite and the byte count in a native confirmation, writes the
 *   complete text the data plane rebuilt, and reports the bytes actually on disk.
 *   The agent-wide reading enumerates the agent's conversations through the
 *   listing helper the conversation feed already uses, so it is a real fan-out
 *   and never a silently empty answer.
 *
 * What a failure keeps
 *   The routes classify a failed command answer through the shared actions, and
 *   the engine's own words travel beside the code as `engineText` untouched. This
 *   module adds no mapping of its own: a refusal, a timeout, a lost link and an
 *   unreadable answer already have their own routes' codes.
 *
 * Why a disposer is returned rather than kept
 *   Every channel this composition mounts is installed while the shell's
 *   services are assembled and lives for the rest of the process. The caller that
 *   assembles them may keep the returned closure beside the other routes'
 *   disposers, or ignore it: a second call removes nothing, and the channels are
 *   gone with the process either way.
 */

import {
  TOPIC_ALL_MAX_CONVERSATIONS,
  TOPIC_MARK_CAPABILITY,
  createMemoryActions,
  createTopicService,
  createTopicTitleIndexReader,
  createTopicTranscriptReader,
  listConversationPage,
  type CommandCall,
  type CommandReply,
  type MemoryPorts,
  type TopicConversationsRead,
  type TopicMarkBody,
  type TopicMarkSent,
} from "@haruyuki/core";

import { registerAutostartWiring } from "./autostart-wiring.js";
import type { MemoryClaimRegistry, MemoryIpcMain, MemorySenderLedger } from "./memory-ipc.js";
import { createDesktopMemoryLifecyclePorts } from "./memory-lifecycle-wiring.js";
import { registerMemoryIpc } from "./memory-ipc.js";
import { registerDreamWiring } from "./dream-wiring.js";
import { dispatchedSend } from "./mod-command-ipc.js";
import { registerScheduleWiring } from "./schedule-wiring.js";
import type { TopicClaimRegistry, TopicIpcMain, TopicSenderLedger } from "./topic-ipc.js";
import { registerTopicIpc } from "./topic-ipc.js";
import { createDesktopTopicExporter } from "./topic-export.js";
import { registerTopicShowIpc } from "./topic-show-ipc.js";

/** The optional diagnostic sink; absent means silent. */
export interface MemoryTopicWiringOptions {
  /** Diagnostic sink; codes only, never a path, a body, a title or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** How many conversation-listing pages the agent-wide fan-out walks, at most. */
const MAX_ENUMERATION_PAGES = 10;

/**
 * Enumerate one agent's conversations for the agent-wide topic reading.
 *
 * The listing helper is the one the conversation feed uses: the same question,
 * the same hidden-conversation rule and the same paging cursor, so a conversation
 * absent from the sidebar is absent from this fan-out too. The walk stops at the
 * data plane's own bound and reports that it did, so the reading carries its
 * truncation instead of claiming a complete sweep.
 *
 * @param invoke one command, answered by the live child
 * @returns the port the agent-wide reading enumerates with
 */
function conversationEnumerator(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (agentId: string) => Promise<TopicConversationsRead> {
  return async (agentId: string): Promise<TopicConversationsRead> => {
    const ids: string[] = [];
    const cursors = new Set<string>();
    let after: string | null = null;
    let complete = true;

    for (let page = 0; page < MAX_ENUMERATION_PAGES; page += 1) {
      const listed = await listConversationPage(invoke, { agentId }, after);

      if (!listed.ok) {
        // The shared listing helper reports one sentence and no client code, so
        // the sentence becomes the failure's detail; the data plane keeps it as
        // the message a surface draws.
        return { ok: false, error: { code: "REJECTED", detail: listed.reason } };
      }

      for (const row of listed.rows) {
        if (!ids.includes(row.conversationId)) ids.push(row.conversationId);
      }

      if (listed.next === null) return { ok: true, ids, complete };

      // A cursor the engine repeats would page forever; stopping with
      // `complete: false` is the honest report that this walk did not finish.
      if (cursors.has(listed.next)) return { ok: true, ids, complete: false };

      cursors.add(listed.next);
      after = listed.next;

      if (ids.length >= TOPIC_ALL_MAX_CONVERSATIONS) return { ok: true, ids, complete: false };
    }

    return { ok: true, ids, complete };
  };
}

/**
 * Build the topic write port over the shared sender.
 *
 * The body keeps the command's own spelling because the command layer forwards it
 * verbatim; the agent and the conversation are the verified claim's pair, which
 * the service placed in the body before calling this port.
 *
 * @param send the command sender the memory action also uses
 * @returns the port the topic service writes through
 */
function markPortOf(send: MemoryPorts["send"]): (body: TopicMarkBody) => Promise<TopicMarkSent> {
  return async (body) => {
    const answer = await send({
      capability: TOPIC_MARK_CAPABILITY,
      body: {
        conversation_id: body.conversation_id,
        agent_id: body.agent_id,
        title: body.title,
        ...(body.summary === undefined ? {} : { summary: body.summary }),
      },
    });

    return answer.ok ? { ok: true, data: answer.data } : { ok: false, error: answer.error };
  };
}

/**
 * Compose the shared actions and register the four renderer routes.
 *
 * The four required facts are positional rather than one object so the
 * composition root can name them in one line beside its other registrars; the
 * size gate on that file leaves no room for a wrapped literal. The optional sink
 * stays in an object because absent is the normal case.
 *
 * @param ipc the process's `ipcMain`
 * @param command the command invoker the lifecycle hosts
 * @param bindings the pane claims this process has verified
 * @param ledger the sender identity and document generation a claim is re-read through
 * @param options the diagnostic sink
 * @returns the mounted channels' disposer; a second call removes nothing
 */
export function registerMemoryTopicWiring(
  ipc: MemoryIpcMain & TopicIpcMain,
  command: { invoke(call: unknown): Promise<CommandReply> },
  bindings: MemoryClaimRegistry & TopicClaimRegistry,
  ledger: MemorySenderLedger & TopicSenderLedger,
  options: MemoryTopicWiringOptions = {},
): () => void {
  const send = dispatchedSend((call) => command.invoke(call));
  const memory = createMemoryActions({ send });

  const topic = createTopicService({
    send,
    mark: markPortOf(send),
    listConversations: conversationEnumerator((call) => command.invoke(call)),
    // The preview's two readers are the shared ones. They ask the registered
    // capabilities through the same sender, so the transcript's `before` cursor
    // and the index's own cursor are read by exactly one rule in both shells.
    readTranscriptPage: createTopicTranscriptReader(send),
    readTitleIndex: createTopicTitleIndexReader(send),
  });

  const closeMemory = registerMemoryIpc({
    ipc,
    bindings,
    ledger,
    memory: {
      list: memory.list,
      readFile: memory.readFile,
      writeFile: memory.writeFile,
      deleteFile: memory.deleteFile,
      history: memory.history,
      fileAtRef: memory.fileAtRef,
      commitDiff: memory.commitDiff,
    },
    // The store-lifecycle verbs ride the same channel and the same verified
    // claim; only the backup location comes from the application profile.
    lifecycle: createDesktopMemoryLifecyclePorts({
      memory: { list: memory.list },
      send,
      ...(options.log === undefined ? {} : { log: options.log }),
    }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  const closeTopic = registerTopicIpc({
    ipc,
    bindings,
    ledger,
    topic: { list: topic.list, mark: topic.mark },
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  // The preview route is mounted beside the list and the write because it is the
  // same service and the same claim. It is a route of its own because its answer
  // is a rebuilt marker rather than the list the selector was resolved from; its
  // export operation writes that rebuild through the host flow, which asks the
  // reader for an absolute target and states the overwrite and byte count before
  // anything is written.
  const closeShow = registerTopicShowIpc({
    ipc,
    bindings,
    ledger,
    topic: { show: topic.show },
    exporter: createDesktopTopicExporter(),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  // The dream route rides the same four facts: the verified claim says whose
  // queue and settings a request reads or writes, and the lifecycle's invoker
  // carries the six capability names the shared data plane owns.
  const closeDream = registerDreamWiring(ipc, command, bindings, ledger, options);

  // The schedule route needs the same verified claim and the same invoker. Its
  // own module resolves the capability family from the protocol table and decodes
  // the answer; this line only mounts it, because the composition root has no
  // line left to name a second registrar.
  const closeSchedule = registerScheduleWiring(ipc, command, bindings, ledger, options);

  // The settings page's login-item route is composed in `autostart-wiring.ts`;
  // this line only mounts it, for the same reason the schedule route is mounted
  // here rather than from the composition root.
  const closeAutostart = registerAutostartWiring(ipc, options);

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    // Reverse registration order: the last route mounted is the first removed,
    // so no handler is torn down before one registered after it.
    closeAutostart();
    closeSchedule();
    closeDream();
    closeShow();
    closeTopic();
    closeMemory();
  };
}
