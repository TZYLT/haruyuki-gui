/**
 * The reload intent: the only message a browser page may send about reloading.
 *
 * Why an intent and not a command
 *   The command envelope (`CommandCall`) belongs to `@haruyuki/core`, whose engine
 *   transport reaches Node's module loader. A value import of it from the webview
 *   pulls Node built-ins into the browser bundle; Vite replaces them with empty
 *   shims, the build still succeeds, and the page throws while its module graph
 *   loads -- before React renders, so the window is blank and the only trace is a
 *   console error. The page therefore sends the two ids it captured and the host
 *   builds the call after checking them against the binding it trusts.
 *
 * Why this is its own module
 *   The bridge is the message plumbing for every family; the reload intent is one
 *   family's vocabulary. Keeping them together pushed the bridge past the file
 *   size limit, and the rule there is to split by responsibility rather than to
 *   grow a baseline.
 *
 * No command name is spelled here: the host decides what a reload means, and this
 * module only names the binding.
 */

/** The binding a reload action was created for. */
export interface ReloadTarget {
  /** The agent whose runtime would reload. */
  readonly agentId: string;
  /** The conversation to reload. */
  readonly conversationId: string;
}

/**
 * Webview to host: reload the conversation this panel is showing.
 *
 * The answer arrives as the same `command.reply` every command gets, on this id,
 * so the page correlates it exactly like any other request.
 */
export interface ReloadInvokeMessage {
  readonly kind: "reload.invoke";
  /** Minted by the bridge; the host answers on this id. */
  readonly callId: string;
  /** The binding the page captured when it created the action. */
  readonly agentId: string;
  /** The conversation the page captured with the agent. */
  readonly conversationId: string;
}

/**
 * Build one reload intent.
 *
 * @param callId the id the answer will be correlated by
 * @param target the binding the action was created for
 * @returns the message a host's command path narrows as a reload
 */
export function reloadInvokeMessage(callId: string, target: ReloadTarget): ReloadInvokeMessage {
  return {
    kind: "reload.invoke",
    callId,
    agentId: target.agentId,
    conversationId: target.conversationId,
  };
}
