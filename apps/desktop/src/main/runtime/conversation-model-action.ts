/**
 * The IPC half of the conversation's model control.
 *
 * The reading itself is in `@haruyuki/core`, because the VS Code panel asks the
 * same engine the same questions. What stays here is the desktop shell's own
 * binding: which pane claim the request names, whether that claim is still
 * current after each await, and the IPC envelope around the answer.
 */

import type { IpcMain } from "electron";
import {
  modelSelectionOf,
  readConversationModel,
  writeConversationModel,
  listConversationModels,
} from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import type {
  ConversationCommandInvoker,
  PaneBindingRegistry,
  SenderLedger,
} from "./conversation.js";

/**
 * The two readings a caller outside this module uses directly.
 *
 * Re-exported under the names this module has always published, so the desktop
 * side keeps one import path and the shared implementation is where it always
 * was for every reader.
 */
export { readConversationModel, listConversationModels };

interface ModelIpcDeps {
  readonly ipc: IpcMain;
  readonly invoke: ConversationCommandInvoker;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: SenderLedger;
  readonly generation: () => number;
}

/** @param value any value @returns it as a record, or an empty record */
function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

/** @param value any value @returns it when it is a non-blank string */
function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Register the model channel for one window's panes.
 *
 * @param deps the IPC registry, the command path, the claims and the generation
 * @returns an idempotent disposer
 */
export function registerConversationModelIpc(deps: ModelIpcDeps): () => void {
  const channel = BRIDGE_CHANNEL_NAMES.conversationModel;

  deps.ipc.handle(channel, async (event, raw: unknown) => {
    const request = record(raw);
    const token = nonEmpty(request["token"]);
    const key = deps.ledger.keyOf(event.sender);
    const document = deps.ledger.generationOf(event.sender);
    const generation = deps.generation();
    const binding =
      key === null || token === null ? null : deps.bindings.resolve(key, document, token);
    const scopeLost = { ok: false as const, reason: "This conversation is no longer bound." };

    if (binding === null || token === null || key === null) return scopeLost;

    // Every step of one request must happen against the same binding. The claim
    // is re-resolved after each await rather than trusted from the first read: a
    // pane that was released, rebuilt or moved to another conversation while the
    // engine was working has a different claim, and its answer belongs to nobody.
    const stillBound = () =>
      generation === deps.generation() &&
      document === deps.ledger.generationOf(event.sender) &&
      deps.bindings.resolve(key, document, token) === binding;

    try {
      switch (request["action"]) {
        case "read": {
          const reply = await readConversationModel(deps.invoke, binding);

          return stillBound() ? reply : scopeLost;
        }
        case "list": {
          const reply = await listConversationModels(deps.invoke);

          return stillBound() ? reply : scopeLost;
        }
        case "write": {
          const selection = modelSelectionOf(request["selection"]);

          if (selection === null)
            return { ok: false, reason: "Choose a model from the catalogue." };

          // Awaited inside the try: a rejection from the invoke or from the
          // read-back has to become this route's structured refusal, not an
          // IPC-wrapped rejection the renderer has no branch for.
          return await writeConversationModel(deps.invoke, binding, selection, {
            stillCurrent: stillBound,
          });
        }
        default:
          return { ok: false, reason: "Unknown model action." };
      }
    } catch (thrown) {
      return { ok: false, reason: thrown instanceof Error ? thrown.message : String(thrown) };
    }
  });

  return () => deps.ipc.removeHandler(channel);
}
