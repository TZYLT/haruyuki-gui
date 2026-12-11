/**
 * The transport channels one page's link holds.
 *
 * ## Why this is its own module
 *
 * `./page-link.ts` assembles one document's channels in a fixed order and is at
 * its file-size ceiling. The transport half is the order itself: the frame
 * subscription has to exist before the child is ever started, because a frame
 * that arrives with nothing subscribed is lost, and everything the page can ask
 * for is built on top of the same outbox and the same command path. Keeping that
 * order beside the forty other things the assembly does is how it gets reordered
 * by accident.
 *
 * ## Why the dependencies are passed in rather than reached for
 *
 * This file owns no state: which core to subscribe to, which feed to answer from,
 * which outbox to post through and which log to report to all belong to the
 * assembly's lifetime, not to one page's. The one decision it does own is the
 * subscription discipline: every subscription here is replayed when the child
 * that was replaced answers `ready` again, because a new child has an empty
 * store.
 *
 * ## Why the frame tap is shared
 *
 * The link already subscribes once to the child's frames, and the contract that
 * subscription carries is that it exists before the child is started. A second
 * subscription for the skill reading would make two listeners on one stream and
 * leave their ordering an accident, so the forwarder and the reading are two
 * readers behind one tap.
 */

import { createWorkflowExecutionsReader } from "@haruyuki/core";

import {
  authorizeReload,
  createCommandPath,
  createFrameForwarder,
  type HostOutbox,
} from "./command-path.js";
import { createConversationChannel } from "./conversation-channel.js";
import type { CoreHost } from "./core-host.js";
import type { DraftActivation } from "./draft-sync.js";
import type { ShellLog } from "./log.js";
import type { PageLinkConversation } from "./page-link-contract.js";
import { connectPageAvailableSkills, createPageFrameTap } from "./page-available-skills.js";
import { createPanelSessionChannel } from "./session-channel.js";
import { createTopicChannel } from "./topic-channel.js";
import { createUsageChannel } from "./usage-channel.js";
import { createWorkflowExecutionsSend } from "./workflow-runs-read.js";
import { createWorkflowRunsChannel } from "./workflow-runs.js";

/** What one document's transport channels are built from. */
export interface PageLinkWireDeps {
  /** The child every frame and request travels through. */
  readonly core: CoreHost;
  /** The conversation this document shows. */
  readonly conversation: PageLinkConversation;
  /** Postal address of this document's webview. */
  readonly post: (message: unknown) => void;
  /** The link's one outbox, shared with the reply wrapper that owns the receipt. */
  readonly outbox: HostOutbox;
  /** The shell's diagnostic sink, for the one channel that takes the whole handle. */
  readonly shellLog: ShellLog;
  /** Diagnostic sink: codes only. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
  /** The activation this document's skills reading is filed under, when known. */
  readonly draftActivation?: (() => DraftActivation | null) | undefined;
}

/** The channels one document's link keeps, and releases. */
export interface PageLinkWire {
  /** The child's frames, as this document's forwarder reads them. */
  readonly forwarder: ReturnType<typeof createFrameForwarder>;
  /** The page's own request family, answered over the child. */
  readonly commandPath: ReturnType<typeof createCommandPath>;
  /** The available-skills reading, re-read on every announcement. */
  readonly skills: ReturnType<typeof connectPageAvailableSkills>;
  /**
   * The link's one subscription to the child's frame stream.
   *
   * Handed out because a page direction reads its own frames from the same
   * stream: a second subscription would make two listeners on one stream and
   * leave their ordering an accident, which is the rule this tap exists for.
   */
  readonly frames: ReturnType<typeof createPageFrameTap>;
  /** The conversation feed's own channel. */
  readonly conversationChannel: ReturnType<typeof createConversationChannel>;
  /** The retained workflow-run read. */
  readonly workflowRunsChannel: ReturnType<typeof createWorkflowRunsChannel>;
  /** The session request family. */
  readonly sessionChannel: ReturnType<typeof createPanelSessionChannel>;
  /** The usage read. */
  readonly usageChannel: ReturnType<typeof createUsageChannel>;
  /** The topic-boundary capability's channel. */
  readonly topicChannel: ReturnType<typeof createTopicChannel>;
  /** The phase the child last reported, or `null` before its first report. */
  lastPhase(): string | null;
  /** Release every channel this module built. Idempotent. */
  dispose(): void;
}

/**
 * Build one document's transport channels, in the order the contract requires.
 *
 * @param deps the child, the feed, the document's poster and the log
 * @returns the channels the assembly drives and releases
 */
export function createPageLinkWire(deps: PageLinkWireDeps): PageLinkWire {
  const { core, post, log } = deps;

  // 2. The frames, subscribed before the child is ever started -- the constraint
  //    this whole path exists for.
  const frames = createPageFrameTap(core);
  const forwarder = createFrameForwarder({ host: frames.port, outbox: deps.outbox, log });

  // The skills reading this document shows: one subscription per binding, read
  // through the child's session channel and posted as its own frame. Bound on the
  // document's announcement, released with the link.
  const skills = connectPageAvailableSkills(
    {
      core,
      conversation: deps.conversation,
      frames,
      ...(deps.draftActivation === undefined ? {} : { draftActivation: deps.draftActivation }),
      log,
    },
    post,
  );

  // 3. The page's own messages, answered over the same core and outbox.
  const commandPath = createCommandPath({
    host: core,
    outbox: deps.outbox,
    log,
    authorize: (call) => authorizeReload(call, deps.conversation.identity),
  });

  // 4. The conversation feed: the identity it resolved and one page per request.
  const conversationChannel = createConversationChannel({
    feed: deps.conversation,
    post,
    log,
  });

  // 4b. The workflow-run read. A request names no pair: the channel answers from
  //     the binding this link confirmed, and drops an answer whose binding or
  //     activation moved while the read was in flight. The shared read in core
  //     owns the capability and the decoding; this link supplies the sender over
  //     the child's command route and the document's own post function. The
  //     activation is the one number this link already carries -- the draft
  //     activation's generation, which a home move clears -- and a legacy build
  //     without one treats every document as current.
  const workflowRunsChannel = createWorkflowRunsChannel({
    binding: () => deps.conversation.identity,
    generation: () => deps.draftActivation?.()?.generation ?? 0,
    read: createWorkflowExecutionsReader({
      send: createWorkflowExecutionsSend((call) => core.invoke(call)),
    }),
    post,
    log,
  });

  // 5. The session channel: the request family the page sends, carried to the
  //    child that owns the store. Its answers come back as control frames
  //    through the forwarder above, so this is the only new direction.
  const sessionChannel = createPanelSessionChannel({
    send: (payload) => core.sessionRequest(payload),
    log: deps.shellLog,
    // The advertisement is about a runtime, so its subscription is scoped from
    // this link's confirmed binding rather than from what the page names.
    identity: () => deps.conversation.identity,
  });

  // 5b. The usage read. A page asks by message kind and the child answers from
  //     the aggregate the session store holds there; the answer travels back as
  //     a control frame through the forwarder above.
  const usageChannel = createUsageChannel({
    request: (payload) => core.sessionRequest(payload),
    log,
  });

  // A child that was replaced has an empty store, so every subscription this
  // document holds has to be said again to the new process. The transition into
  // `ready` is that moment; a `ready` that does not follow a start (a repeated
  // report of the same phase) is not a new child and is not replayed.
  let lastPhase: string | null = null;
  const unstatus = core.onStatus?.((status) => {
    const phase = status.phase;
    const wasReady = lastPhase === "ready";

    lastPhase = phase;

    if (phase !== "ready" || wasReady) return;

    sessionChannel.replay();

    // The child that just started has an empty usage store too, so the reading
    // this document was drawing is not a fact about it. Asking again is what
    // replaces it instead of leaving the previous child's numbers on screen.
    usageChannel.replay();
  });

  // 6. The topic route. A capability rather than a selector, so it cannot ride
  //    on the session channel above, and it names a conversation explicitly
  //    rather than the settled one, so it cannot ride on the conversation
  //    channel either.
  const topicChannel = createTopicChannel({
    invoke: (call) => core.invoke(call),
    post,
    log,
  });

  return {
    forwarder,
    commandPath,
    skills,
    frames,
    conversationChannel,
    workflowRunsChannel,
    sessionChannel,
    usageChannel,
    topicChannel,

    lastPhase(): string | null {
      return lastPhase;
    },

    dispose(): void {
      // The order the channels were opened in, reversed where a later one reads
      // an earlier one's stream: the skills reader lets go before the forwarder
      // that shares its tap, and the replay subscription goes before the
      // channels it replays.
      skills.dispose();
      forwarder.dispose();
      commandPath.dispose();
      conversationChannel.dispose();
      workflowRunsChannel.dispose();
      unstatus?.();
      sessionChannel.dispose();
    },
  };
}
