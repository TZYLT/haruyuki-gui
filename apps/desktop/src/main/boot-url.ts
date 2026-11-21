/**
 * The URL the shell window loads, and the order its parameters are decided in.
 *
 * Separated from the window code because the parameter set is three sources deep
 * and the order is the behaviour: the platform's settings come first, then the
 * values the bridge resolved, then the stored display preferences, and a later
 * source must win. Reading that from one spread inside a 900-line function left the
 * reader to work out whether the URL said what the code meant.
 *
 * Nothing here touches Electron, a store or a window, so the ordering can be tested
 * without a browser process. The scheme and host come from the protocol module --
 * the one place that defines them -- so the only thing a caller supplies is the
 * parameter sources, and a fourth source is a line in the caller's list. The
 * conversation pair is the one parameter that is not a source: it is the runtime's
 * own answer, read from the module that resolved it.
 */

import { APP_HOST, APP_SCHEME } from "./protocol.js";
import { currentShellConversation } from "./runtime/conversation.js";
import type { RuntimeConversation } from "../shared/runtime.js";

/** The document a window load opens. */
const BOOT_DOCUMENT = "index.html";

/**
 * Build the boot URL.
 *
 * An empty source contributes nothing, which is what an unset preference looks
 * like: the parameter is simply absent, so the renderer's own default applies
 * instead of a value duplicated here.
 *
 * The conversation pair is the runtime's fact rather than a preference, so it does
 * not come in as a source: it is read from the one place that resolved it, and
 * written last so no preference can name a conversation the engine did not. A window
 * created before the engine was ready carries nothing here and learns the pair from
 * the status channel instead.
 *
 * @param sources the parameter sources in precedence order; a later one wins
 * @param conversation the pair to carry; the runtime's resolved one by default
 * @returns the absolute URL to hand to the window
 */
export function bootUrl(
  sources: readonly Readonly<Record<string, string>>[],
  conversation: RuntimeConversation | null = currentShellConversation(),
): string {
  const params = new URLSearchParams();

  for (const source of sources) {
    for (const [name, value] of Object.entries(source)) {
      // `set` rather than `append`: two sources naming one parameter is a
      // precedence decision, and `append` would put both in the query string and
      // leave the receiver to guess which one counts.
      params.set(name, value);
    }
  }

  if (conversation !== null) {
    params.set("agentId", conversation.agentId);
    params.set("conversationId", conversation.conversationId);
  }

  return `${APP_SCHEME}://${APP_HOST}/${BOOT_DOCUMENT}?${params.toString()}`;
}
