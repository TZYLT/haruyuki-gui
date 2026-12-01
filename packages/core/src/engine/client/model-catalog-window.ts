/**
 * The context window a model catalogue states, and how it becomes a denominator.
 *
 * Why this module exists
 *   A model's declared window is not a settings-page fact: it is the ceiling a
 *   context reading is divided by when nothing above it states one. The catalogue
 *   is the last of the three layers, and it is the layer that answers the ordinary
 *   case - the user set no limit, the agent states no window, and the model is one
 *   the catalogue knows. Without a reader for this field that case reports "no
 *   ceiling" while the engine would divide by the model's own window.
 *
 * Where the window lives
 *   On a `model.list` entry, in `updateArgs.context_window` - the same field the
 *   engine reads when it builds an agent's model settings. The decode step lifts it
 *   onto the decoded entry as `contextWindow`, so a caller that keeps the decoded
 *   catalogue rather than the raw payload reads the same answer. Both shapes are
 *   accepted, because reading one of them as "no window" is the drift this module
 *   exists to end.
 *
 * What silence means
 *   A catalogue that does not list the model is silent: an earlier answer for
 *   another model stands, and the lower layers keep their turn. A catalogue that
 *   lists the model and names no window is not silent - it answered about this
 *   model and the answer names no ceiling, so the layer is cleared rather than left
 *   holding a stale window.
 *
 * Nothing here resolves a ceiling and nothing here touches a store: the reading is
 * filed through `SessionStore.setContextLimit`, the one place a denominator is
 * written, and the resolution order lives in `../../session/context.ts`.
 */

/** One catalogue row's window, with "not mentioned" kept apart from "none named". */
export type CatalogWindowReading =
  { readonly stated: false } | { readonly stated: true; readonly window: number | null };

/** The one layer this module files; narrower than the store's own source set. */
export type CatalogWindowWriter = (
  conversationId: string,
  limit: number | null,
  source: "model-catalog",
) => void;

/** No catalogue entry speaks for the model, so there is nothing to file. */
const NOT_STATED: CatalogWindowReading = Object.freeze({ stated: false });

/** @param value any value @returns whether it is a non-array object */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A usable window, or `null` for anything that is not one.
 *
 * A string, a zero, a negative and a non-finite value are refused rather than
 * coerced: a catalogue that states one of those stated no ceiling, and a coerced
 * number would be a denominator nobody stated.
 *
 * @param value the raw field
 * @returns the window, or `null`
 */
function usableWindow(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The window one catalogue row states, or `null` when it names none.
 *
 * This is the reading the decode step uses, so a decoded entry carries the model's
 * window without keeping the raw payload beside it.
 *
 * @param entry one catalogue row, untrusted
 * @returns the window, or `null` when the row names no usable one
 */
export function catalogEntryWindow(entry: unknown): number | null {
  const row = asRecord(entry);

  if (row === null) {
    return null;
  }

  // `updateArgs` is the engine's spelling; `update_args` is accepted because the
  // wire has used both and one spelling read as "no window" would report a known
  // ceiling as unknown.
  const updateArgs = asRecord(row["updateArgs"]) ?? asRecord(row["update_args"]);

  return usableWindow(updateArgs?.["context_window"]);
}

/**
 * The window a catalogue states for one model.
 *
 * The entry is matched by the value the engine accepts (its `handle`) and by the
 * catalogue's own name for the same model (`id`), because the engine resolves
 * either and an agent may carry either spelling.
 *
 * @param entries the catalogue's entries, as `model.list` answered them or decoded
 * @param handle the model handle the agent uses, or `null` when not known
 * @returns the reading, never a thrown error
 */
export function catalogWindow(
  entries: readonly unknown[] | null | undefined,
  handle: string | null | undefined,
): CatalogWindowReading {
  if (!Array.isArray(entries) || typeof handle !== "string" || handle === "") {
    return NOT_STATED;
  }

  for (const value of entries) {
    const entry = asRecord(value);

    if (entry === null) {
      continue;
    }

    if (entry["handle"] !== handle && entry["id"] !== handle) {
      continue;
    }

    // The raw payload states the window under `updateArgs`; the decoded entry
    // carries the same window under `contextWindow`. Whichever key is present
    // answers, and an entry that carries neither is the catalogue listing the model
    // without naming a ceiling - stated, and nameless, which clears the layer.
    const lifted = catalogEntryWindow(entry);

    if (lifted !== null) {
      return { stated: true, window: lifted };
    }

    if (Object.prototype.hasOwnProperty.call(entry, "contextWindow")) {
      return { stated: true, window: usableWindow(entry["contextWindow"]) };
    }

    return { stated: true, window: null };
  }

  return NOT_STATED;
}

/**
 * File the catalogue's window for one agent's conversations.
 *
 * The catalogue states a window per model and the store files a denominator per
 * conversation, so one catalogue answer covers every conversation of the agent
 * that uses the model. A catalogue that is silent about the model files nothing: an
 * absent model is not an instruction to clear what an earlier answer put there.
 *
 * @param entries the catalogue's entries, as `model.list` answered them or decoded
 * @param handle the model handle the agent uses, or `null` when not known
 * @param conversationIds the conversations that agent owns
 * @param write the store's writing entry, already bound to the store
 * @returns how many conversations were filed
 */
export function fileCatalogWindow(
  entries: readonly unknown[] | null | undefined,
  handle: string | null | undefined,
  conversationIds: readonly string[],
  write: CatalogWindowWriter,
): number {
  const reading = catalogWindow(entries, handle);

  if (!reading.stated) {
    return 0;
  }

  let filed = 0;

  for (const conversationId of conversationIds) {
    if (typeof conversationId !== "string" || conversationId === "") {
      continue;
    }

    write(conversationId, reading.window, "model-catalog");
    filed += 1;
  }

  return filed;
}
