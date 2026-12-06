/**
 * The settings page's per-agent notice acknowledgements.
 *
 * Why this is a module of its own
 *   The record is a reader acknowledgement, not a permission fact, so it is kept
 *   beside the app's other settings rather than in the engine's home. The file
 *   holds only agent ids; a malformed file is reported as `unreadable` instead of
 *   being treated as empty, because "could not read" must not redraw a notice the
 *   reader already closed.
 *
 * Why it is separate from the action module
 *   The action module owns the connection and the page's verbs and is at the
 *   file-size limit; this store owns one small file and its write ordering, and a
 *   test can drive it without building a settings action set.
 */

import { readFile, writeFile } from "node:fs/promises";

import type { AllowAllNoticeState } from "@haruyuki/ui";

/** Whether a value is a plain record. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The per-agent notice record.
 *
 * @param file the JSON file the dismissed ids live in
 * @returns the read and the dismiss verbs
 */
export function createNoticeStore(file: string) {
  let cache: Set<string> | null = null;
  let unreadable = false;
  let writing: Promise<void> = Promise.resolve();

  async function load(): Promise<Set<string> | null> {
    if (cache !== null) return cache;
    if (unreadable) return null;

    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      const record = recordOf(raw);
      const dismissed = record?.["dismissed"];

      if (!Array.isArray(dismissed) || dismissed.some((id) => typeof id !== "string")) {
        unreadable = true;
        return null;
      }

      cache = new Set(dismissed as string[]);
      return cache;
    } catch (error: unknown) {
      const code = recordOf(error)?.["code"];

      if (code === "ENOENT") {
        cache = new Set();
        return cache;
      }

      unreadable = true;
      return null;
    }
  }

  return {
    async read(agentId: string): Promise<AllowAllNoticeState> {
      const known = await load();

      if (known === null) return "unreadable";

      return known.has(agentId) ? "dismissed" : "open";
    },

    async dismiss(agentId: string): Promise<AllowAllNoticeState> {
      const known = await load();

      if (known === null) return "unreadable";

      known.add(agentId);

      writing = writing
        .catch(() => undefined)
        .then(async () => {
          await writeFile(
            file,
            JSON.stringify({ dismissed: [...known].sort() }, null, 2) + "\n",
            "utf8",
          );
        });

      try {
        await writing;
      } catch {
        // The in-memory acknowledgement stays for this process; the next read
        // reports the file's truth. A failed write is not a permission change,
        // so the caller is told the notice could not be recorded rather than
        // being shown a false "dismissed".
        known.delete(agentId);
        return "unreadable";
      }

      return "dismissed";
    },
  };
}
