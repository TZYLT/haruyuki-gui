/**
 * Stopping a running turn, from the panel.
 *
 * Why this is a file and not a call site
 *   Naming a capability is a decision this repository keeps in one place per
 *   surface, so the name lives here beside the reason it is used. A call site
 *   that inlined it would be the third place a reader has to check before
 *   believing "the panel can stop a turn".
 *
 * Why the run id is `null`
 *   The engine stops the conversation's current run; the panel does not track run
 *   ids, and a page that guessed one would abort a turn it had not seen start.
 */

import type { PanelCommandInvoker } from "./conversation-send.js";

/**
 * Stop the conversation's current turn.
 *
 * Resolves whether or not the engine had anything to stop: a turn that already
 * ended is what the caller wanted, so there is no failure to report. A real
 * failure is a log line, not a page state.
 *
 * @param invoke the panel's command invoker
 * @param conversationId the conversation whose turn should stop
 * @param log the diagnostic sink, for a refusal worth a line
 */
export async function abortPanelTurn(
  invoke: PanelCommandInvoker,
  conversationId: string,
  log: (code: string, detail?: Record<string, unknown>) => void,
  agentId: string | null = null,
): Promise<void> {
  try {
    await invoke({
      capability: "message.abort",
      body: { run_id: null },
      runtime: { agent_id: agentId, conversation_id: conversationId },
    });
  } catch {
    // A closed panel, a stopped child, a turn that ended a moment ago: all three
    // arrive here, and none of them is something the reader can act on.
    log("PANEL_ABORT_FAILED", {});
  }
}
