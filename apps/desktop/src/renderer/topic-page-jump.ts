/**
 * The topic page's jump, as the desktop shell runs it.
 *
 * ## What is reused, and what is only decided here
 *
 * Opening a conversation at a message already exists in this shell: the search
 * page proves a message by walking the paged history route, shows the pane
 * through the frame's conversation opener and leaves a one-shot anchor in memory
 * for that pane. This module composes the same opener rather than building a
 * second one: `openAtMessage` does the walk, the open and the anchor, and the
 * topic page only supplies the ladder and its outcomes.
 *
 * ## The ladder
 *
 * The user's marker anchor is tried first, because it is the message a person
 * marked. The engine's boundary is the fallback, and it is used verbatim: a
 * block's `boundaryMessageId` is the engine's own cut, and a client that derived
 * a start from a page index would open the wrong message after the next
 * compaction. A marker whose anchor the reading no longer holds arrives here with
 * no anchor, so it is a boundary-only request; a row with neither id offers no
 * jump at all.
 *
 * ## Why a missing target is a sentence, not a silent open
 *
 * `openAtMessage` reports `missing` only when the conversation's own scroll
 * reached its end without the message, so the reader is never moved into a pane
 * that cannot show it; the page draws the reason. A read that failed keeps the
 * read's own sentence, which is a different fact: the message may well exist.
 *
 * ## Why the window's conversation follows the jump
 *
 * The desktop's conversation opener focuses or opens the pane for the pair and
 * publishes that pair as the window's conversation. That is the same behaviour
 * the settings hand-off uses: the reader asked to go to that conversation, and a
 * pinned tab alone would leave the rest of the window on the one they left.
 */

import { useCallback, useRef, useState } from "react";

import type { Block, LayoutNode, LayoutTab } from "@haruyuki/protocol";

import { holdMessageAnchor, openAtMessage } from "./open-at-message.js";
import { openConversationPage } from "./settings-page-host.js";
import { layoutView, workspaceAgentLayoutFence } from "./stores.js";
import { readConversationHistory } from "./workspace-session-command-transport.js";
import type {
  TopicPageJumpControls,
  TopicPageJumpLanding,
  TopicPageJumpOutcome,
  TopicPageJumpRequest,
  TopicPageJumpState,
} from "./topic-page-state.js";

/** The preload surface a jump reads history over; the module names no channel. */
export interface JumpBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** One agent and conversation pair a topic row belongs to. */
interface JumpPair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What one open attempt came to, in the vocabulary the search opener uses. */
export type JumpAttempt =
  | { readonly status: "opened" }
  | { readonly status: "missing" }
  | { readonly status: "stale" }
  | { readonly status: "unreadable"; readonly detail: string | null };

/** The one door this module needs: open a conversation at one message. */
export interface DesktopJumpPorts {
  readonly openAt: (target: JumpPair & { readonly messageId: string }) => Promise<JumpAttempt>;
}

/** The sentence for a conversation that ends before the message it was sent for. */
const MISSING_TARGET = "The message this topic points at is no longer in the conversation.";

/** The sentence for an open asked under a workspace the reader has left. */
const STALE = "The conversation changed while its topic was being located.";

/** The sentence for a read that produced no page the walk could trust. */
const UNREADABLE = "The conversation's history could not be read.";

/**
 * The ids one request tries, in preference order.
 *
 * @param request the topic row's request
 * @returns the candidates, anchor first, duplicates removed
 */
export function jumpCandidates(
  request: TopicPageJumpRequest,
): readonly { readonly messageId: string; readonly landing: TopicPageJumpLanding }[] {
  const candidates: { messageId: string; landing: TopicPageJumpLanding }[] = [];

  if (request.anchorMessageId !== null) {
    candidates.push({ messageId: request.anchorMessageId, landing: "anchor" });
  }

  if (request.boundaryMessageId !== null && request.boundaryMessageId !== request.anchorMessageId) {
    candidates.push({ messageId: request.boundaryMessageId, landing: "boundary" });
  }

  return candidates;
}

/**
 * Try the ladder until one candidate opens.
 *
 * @param request the topic row's request
 * @param agentId the agent that owns the conversation
 * @param ports the shell's one open door
 * @returns what the ladder came to
 */
export async function jumpToTopic(
  request: TopicPageJumpRequest,
  agentId: string,
  ports: DesktopJumpPorts,
): Promise<TopicPageJumpOutcome> {
  const candidates = jumpCandidates(request);

  if (candidates.length === 0) {
    return { kind: "unavailable", reason: MISSING_TARGET };
  }

  const pair: JumpPair = { agentId, conversationId: request.conversationId };

  for (const candidate of candidates) {
    const attempt = await ports.openAt({ ...pair, messageId: candidate.messageId });

    switch (attempt.status) {
      case "opened":
        return { kind: "landed", messageId: candidate.messageId, landing: candidate.landing };
      case "missing":
        continue;
      case "stale":
        return { kind: "failed", reason: STALE };
      case "unreadable":
        return { kind: "failed", reason: attempt.detail ?? UNREADABLE };
    }
  }

  return { kind: "unavailable", reason: MISSING_TARGET };
}

/**
 * The tab showing one pair, if the frame is drawing it now.
 *
 * @param pair the pair the jump asked for
 * @returns the tab id, or `null` when the frame has no such tab
 */
function conversationTabOf(pair: JumpPair): string | null {
  const tab = findConversationTab(layoutView.doc.root, pair);

  return tab === null ? null : tab.tabId;
}

/**
 * The first conversation tab pinned to one pair, in reading order.
 *
 * @param node one document node
 * @param pair the pair to look for
 * @returns the tab, or `null`
 */
function findConversationTab(node: LayoutNode, pair: JumpPair): LayoutTab | null {
  if (node.type === "panel") {
    return (
      node.tabs.find(
        (tab) =>
          tab.pageId === "conversation" &&
          tab.props?.["agentId"] === pair.agentId &&
          tab.props?.["conversationId"] === pair.conversationId,
      ) ?? null
    );
  }

  for (const child of node.children) {
    const found = findConversationTab(child, pair);

    if (found !== null) return found;
  }

  return null;
}

/**
 * Show the conversation a jump targeted, and answer the pane's tab id.
 *
 * The tab is the page instance: the reveal holds the anchor under that id, so a
 * document for the same conversation in another pane cannot claim it.
 *
 * @param pair the pair to show
 * @returns the pane's instance id, or `null` when no tab could be found
 */
function openConversationTab(pair: JumpPair): string | null {
  // The save path is the layout store's own: publishing asks the shell that owns
  // the writer to persist the document, so this module never touches the bridge.
  openConversationPage(() => undefined, pair);

  return conversationTabOf(pair);
}

/**
 * Build the shell's one open door for a jump.
 *
 * @param options the bridge to read history over and the pane guard
 * @returns the door {@link jumpToTopic} drives
 */
export function createDesktopJumpPorts(options: {
  readonly bridge: JumpBridge | null;
  readonly isCurrent: () => boolean;
}): DesktopJumpPorts {
  const { bridge, isCurrent } = options;

  return {
    openAt: async (target) => {
      if (bridge === null) {
        return { status: "unreadable", detail: "this window has no engine to read from yet" };
      }

      return openAtMessage(target, {
        readPage: async (pair, before) => {
          try {
            return await readConversationHistory(bridge, pair, before);
          } catch (thrown: unknown) {
            const error = thrown instanceof Error ? thrown.message : String(thrown);

            return { blocks: [] as readonly Block[], hasMore: false, cursor: null, error };
          }
        },
        openConversation: (pair) => openConversationTab(pair) ?? "",
        holdAnchor: (request) => {
          holdMessageAnchor(request);
        },
        generation: () => workspaceAgentLayoutFence().generation,
        isCurrent,
      });
    },
  };
}

/**
 * The window's preload bridge, read at call time.
 *
 * Read here rather than at module load: a document that renders before the
 * preload settles must still be able to jump once it has.
 *
 * @returns the bridge, or `null` when this window has none
 */
function windowBridge(): JumpBridge | null {
  if (typeof window === "undefined") return null;

  return window.haruyuki ?? null;
}

/** The last jump of one mounted page, so a late answer cannot paint over a newer one. */
interface JumpRun {
  readonly request: TopicPageJumpRequest;
}

/**
 * The topic page's jump control, or `undefined` when this pane cannot open one.
 *
 * @param options the pane's agent, an optional bridge and whether the page is live
 * @returns the control the shared body draws, or `undefined`
 */
export function useDesktopTopicJump(options: {
  readonly agentId: string | null;
  readonly bridge?: JumpBridge | null;
  readonly enabled: boolean;
}): TopicPageJumpControls | undefined {
  const [state, setState] = useState<TopicPageJumpState>({ kind: "idle" });
  const run = useRef<JumpRun | null>(null);
  const agentId = options.agentId;
  const fixedBridge = options.bridge;

  const jump = useCallback(
    (request: TopicPageJumpRequest): void => {
      if (agentId === null) return;

      const started: JumpRun = { request };

      run.current = started;
      setState({ kind: "pending", target: request });

      const ports = createDesktopJumpPorts({
        bridge: fixedBridge === undefined ? windowBridge() : fixedBridge,
        isCurrent: () => run.current === started,
      });

      void jumpToTopic(request, agentId, ports).then(
        (outcome) => {
          if (run.current !== started) return;

          setState(stateOf(outcome, request));
        },
        (thrown: unknown) => {
          if (run.current !== started) return;

          setState({
            kind: "failed",
            target: request,
            message: thrown instanceof Error ? thrown.message : String(thrown),
          });
        },
      );
    },
    [agentId, fixedBridge],
  );

  return options.enabled && agentId !== null ? { state, jump } : undefined;
}

/**
 * Map one ladder outcome onto the page's state.
 *
 * @param outcome what the ladder came to
 * @param target the request it answers
 * @returns the page state
 */
function stateOf(outcome: TopicPageJumpOutcome, target: TopicPageJumpRequest): TopicPageJumpState {
  switch (outcome.kind) {
    case "landed":
      return { kind: "landed", target, messageId: outcome.messageId, landing: outcome.landing };
    case "unavailable":
      return { kind: "unavailable", target, reason: outcome.reason };
    case "failed":
      return { kind: "failed", target, message: outcome.reason };
  }
}
