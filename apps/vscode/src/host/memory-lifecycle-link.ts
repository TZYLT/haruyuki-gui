/**
 * The memory page's store-lifecycle direction, as the VS Code host answers it.
 *
 * ## What this module owns
 *
 * The shared page can enable, disable, validate and push a memory store. Those
 * are the same commands the desktop route mounts; this module is the panel-shaped
 * transport for them: it reads one request from the document, composes the shared
 * lifecycle action over the trusted binding the host vouches for, and posts
 * exactly one answer under the same request id.
 *
 * ## Why the document never names an agent
 *
 * The panel has no way to see the conversation the host confirmed, so a request
 * names only what the reader did. Every command is sent with the binding's own
 * agent, which is the same pair the command path trusts. A panel with no
 * confirmed pair is told so and sends nothing.
 *
 * ## What this shell deliberately does not mount
 *
 * A reset needs a host-owned backup directory, and this panel's host end is not
 * handed one. Rather than draw a reset control whose backup would land somewhere
 * nobody chose, the operation is absent from this direction: the shared page
 * draws its reset controls only when the actions carry them, so an editor panel
 * simply does not offer a reset. That is a stated limitation, not a hidden one.
 */

import { createMemoryLifecycleActions, type MemoryFailure, type MemorySend } from "@haruyuki/core";
import type { MemoryScope } from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";

/** The message kind this direction owns, shared with the document. */
export const MEMORY_LIFECYCLE_MESSAGE_KIND = "memory.page.lifecycle";

/** The operations this shell mounts: everything but a reset. */
export const MEMORY_PANEL_LIFECYCLE_ACTIONS = [
  "enable",
  "disable",
  "sync",
  "remote-status",
  "remote-set",
  "remote-unset",
  "remote-push",
] as const;

/** One operation this direction answers. */
export type MemoryPanelLifecycleAction = (typeof MEMORY_PANEL_LIFECYCLE_ACTIONS)[number];

/** Webview to host: one lifecycle request. */
export interface MemoryLifecycleRequestMessage {
  readonly kind: typeof MEMORY_LIFECYCLE_MESSAGE_KIND;
  readonly requestId: string;
  readonly action: MemoryPanelLifecycleAction;
  /** The URL a `remote-set` stores. */
  readonly url?: string;
}

/** Host to webview: one settled lifecycle request. */
export interface MemoryLifecycleAnswerMessage {
  readonly kind: typeof MEMORY_LIFECYCLE_MESSAGE_KIND;
  readonly requestId: string;
  readonly scope: MemoryScope;
  readonly action: MemoryPanelLifecycleAction;
  readonly outcome: MemoryLifecyclePanelOutcome;
}

/** The outcome facts a panel draws, in the page's own vocabulary. */
export type MemoryLifecyclePanelOutcome =
  | { readonly kind: "enabled"; readonly memoryDirectory: string | null }
  | {
      readonly kind: "disabled";
      readonly memoryDirectory: string | null;
      readonly filesKept: number;
      readonly gitHistoryKept: boolean;
      readonly commitsKept: number | null;
      readonly unavailable: readonly {
        readonly feature: "reflection" | "memory_sync";
        readonly reason: string;
      }[];
    }
  | {
      readonly kind: "synced";
      readonly memoryDirectory: string | null;
      readonly repoPresent: boolean;
      readonly initialized: boolean;
      readonly head: string | null;
      readonly branch: string | null;
      readonly dirtyFiles: number;
      readonly commits: number;
      readonly problems: readonly string[];
    }
  | {
      readonly kind: "remote";
      readonly configured: boolean;
      readonly url: string | null;
      readonly pushLog: string;
      readonly repoPresent: boolean;
    }
  | { readonly kind: "remote-set"; readonly url: string | null }
  | {
      readonly kind: "remote-unset";
      readonly cleared: boolean;
      readonly previousUrl: string | null;
    }
  | {
      readonly kind: "remote-push";
      readonly ok: boolean;
      readonly branch: string | null;
      readonly url: string | null;
      readonly output: string;
    };

/** A sentence the panel draws when a request is refused. */
export interface MemoryLifecycleFailureView {
  readonly kind: "refused";
  readonly message: string;
}

/** What this direction needs from its owner. */
export interface MemoryLifecycleLinkDeps {
  /** Post one answer to this panel's document. */
  readonly post: (message: unknown) => void;
  /** The conversation the host confirmed for this panel, or `null`. */
  readonly binding: () => TrustedBinding | null;
  /** Build the command sender for one confirmed pair. */
  readonly sendFor: (binding: TrustedBinding) => MemorySend;
  /** Diagnostic sink: codes only. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The scope a panel's answers are stamped with, matching the page's own. */
function scopeOf(binding: TrustedBinding): MemoryScope {
  return { homeId: "", agentId: binding.agentId, generation: 0 };
}

/** @param value any value @returns whether it is one of the mounted actions */
function isAction(value: unknown): value is MemoryPanelLifecycleAction {
  return (
    typeof value === "string" &&
    (MEMORY_PANEL_LIFECYCLE_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * Read one lifecycle request from the document.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the request, `null` when this direction does not own the message
 */
export function readMemoryLifecycleRequest(raw: unknown): MemoryLifecycleRequestMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record["kind"] !== MEMORY_LIFECYCLE_MESSAGE_KIND) return null;

  const requestId = record["requestId"];
  const action = record["action"];
  const url = record["url"];

  if (typeof requestId !== "string" || requestId === "") return null;
  if (!isAction(action)) return null;
  if (action === "remote-set" && (typeof url !== "string" || url === "")) return null;

  return {
    kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
    requestId,
    action,
    ...(typeof url === "string" ? { url } : {}),
  };
}

/**
 * Run one lifecycle request for the panel's scope.
 *
 * @param request the decoded request
 * @param deps the panel channel, the binding and the command sender
 * @returns the answer to post, or a failure view
 */
export async function runMemoryLifecycleRequest(
  request: MemoryLifecycleRequestMessage,
  deps: MemoryLifecycleLinkDeps,
): Promise<
  | { readonly ok: true; readonly outcome: MemoryLifecyclePanelOutcome }
  | { readonly ok: false; readonly failure: MemoryLifecycleFailureView }
> {
  const binding = deps.binding();

  if (binding === null) {
    return {
      ok: false,
      failure: {
        kind: "refused",
        message: "This memory page has no confirmed conversation, so nothing was sent.",
      },
    };
  }

  const actions = createMemoryLifecycleActions({ send: deps.sendFor(binding) });
  const agentId = binding.agentId;

  switch (request.action) {
    case "enable": {
      const settled = await actions.enable({ agentId });
      return settled.ok
        ? { ok: true, outcome: { kind: "enabled", memoryDirectory: settled.value.memoryDirectory } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "disable": {
      const settled = await actions.disable({ agentId });
      return settled.ok
        ? {
            ok: true,
            outcome: {
              kind: "disabled",
              memoryDirectory: settled.value.memoryDirectory,
              filesKept: settled.value.filesKept,
              gitHistoryKept: settled.value.gitHistoryKept,
              commitsKept: settled.value.commitsKept,
              unavailable: settled.value.unavailable,
            },
          }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "sync": {
      const settled = await actions.sync({ agentId });
      return settled.ok
        ? { ok: true, outcome: { kind: "synced", ...settled.value } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-status": {
      const settled = await actions.remoteStatus({ agentId });
      return settled.ok
        ? { ok: true, outcome: { kind: "remote", ...settled.value } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-set": {
      const settled = await actions.remoteSet({ agentId, url: request.url ?? "" });
      return settled.ok
        ? { ok: true, outcome: { kind: "remote-set", url: settled.value.url } }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-unset": {
      const settled = await actions.remoteUnset({ agentId });
      return settled.ok
        ? {
            ok: true,
            outcome: {
              kind: "remote-unset",
              cleared: settled.value.cleared,
              previousUrl: settled.value.previousUrl,
            },
          }
        : { ok: false, failure: refused(settled.failure) };
    }
    case "remote-push": {
      const settled = await actions.remotePush({ agentId });
      return settled.ok
        ? {
            ok: true,
            outcome: {
              kind: "remote-push",
              ok: settled.value.ok,
              branch: settled.value.branch,
              url: settled.value.url,
              output: settled.value.output,
            },
          }
        : { ok: false, failure: refused(settled.failure) };
    }
  }
}

/** Turn one core refusal into the panel's failure view. */
function refused(failure: MemoryFailure): MemoryLifecycleFailureView {
  return { kind: "refused", message: failure.message === "" ? failure.code : failure.message };
}

/**
 * Answer one lifecycle message from the document.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @param deps the panel channel, the binding and the command sender
 * @returns `true` when this direction owned and answered the message
 */
export function answerMemoryLifecycleRequest(raw: unknown, deps: MemoryLifecycleLinkDeps): boolean {
  const request = readMemoryLifecycleRequest(raw);
  if (request === null) return false;

  const binding = deps.binding();

  if (binding === null) {
    deps.log("MEMORY_LIFECYCLE_UNBOUND", { action: request.action });

    deps.post({
      kind: "memory.page.failed",
      requestId: request.requestId,
      scope: { homeId: "", agentId: "", generation: 0 },
      failure: {
        kind: "unsupported",
        message: "This memory page has no confirmed conversation, so nothing was sent.",
      },
    });

    return true;
  }

  const scope = scopeOf(binding);

  void (async (): Promise<void> => {
    const answered = await runMemoryLifecycleRequest(request, deps);

    if (!answered.ok) {
      deps.log("MEMORY_LIFECYCLE_REFUSED", { action: request.action });

      deps.post({
        kind: "memory.page.failed",
        requestId: request.requestId,
        scope,
        failure: { kind: "engine", message: answered.failure.message },
      });

      return;
    }

    deps.post({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId: request.requestId,
      scope,
      action: request.action,
      outcome: answered.outcome,
    });
  })();

  return true;
}
