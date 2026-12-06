/**
 * The vector-index settings verbs at the main process's IPC boundary.
 *
 * ## Why the decoding is here and not in the handler
 *
 * The settings channel reader already rejects a request that is not an envelope or
 * names an action this build does not serve. What it cannot know is the shape of
 * one family's payload: which fields a select takes, which a delete may omit, and
 * which of them are optional. Keeping that in a helper beside the registrar is what
 * lets the registrar stay a table of "allowed action -> answer" and lets these
 * readers be tested without a window.
 *
 * ## What is refused rather than defaulted
 *
 * A request without a pair, without a generation, or with a value of the wrong
 * type is refused with the page's own failure shape. Nothing is filled in: a
 * missing row number is not "the first row", and a missing switch is not "off".
 * The shared action validates the same fields again, because it is the module that
 * sends the command; this reader exists so a malformed request never reaches it.
 */

import type {
  EmbeddingConnectPatchView,
  EmbeddingDeleteRequestView,
  EmbeddingProfileTargetView,
  EmbeddingResetRequestView,
} from "@haruyuki/ui";

import type { EmbeddingVerbSet } from "./settings-actions-embedding.js";
import type { SettingsActionScope } from "./settings-actions.js";
import type { EmbeddingSettingsActionName, SettingsScope } from "../../shared/channels/settings.js";

/** The action names this family owns, as a runtime list. */
export const EMBEDDING_ACTION_NAMES: readonly EmbeddingSettingsActionName[] = [
  "embeddingReadConfig",
  "embeddingWriteConfig",
  "embeddingReadDevice",
  "embeddingTestDevice",
  "embeddingConnect",
  "embeddingListProfiles",
  "embeddingSelectProfile",
  "embeddingDeleteProfile",
  "embeddingPinProfile",
  "embeddingResetSpace",
];

/** Whether a name belongs to this family. */
export function isEmbeddingSettingsAction(action: string): action is EmbeddingSettingsActionName {
  return (EMBEDDING_ACTION_NAMES as readonly string[]).includes(action);
}

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A bounded id, or `null`. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= 256 ? value : null;
}

/** The pair a request names, or `null`. */
function scopeOf(value: unknown): SettingsScope | null {
  const record = recordOf(value);

  if (record === null) return null;

  const agentId = idOf(record["agentId"]);
  const conversationId = idOf(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** The generation a request stamps, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One selector, read field by field. */
function targetOf(record: Record<string, unknown>): {
  readonly index?: number;
  readonly spaceId?: string;
} | null {
  const target: { index?: number; spaceId?: string } = {};
  const index = record["index"];
  const spaceId = record["spaceId"];

  if (index !== undefined) {
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 1) return null;

    target.index = index;
  }

  if (spaceId !== undefined) {
    const id = idOf(spaceId);

    if (id === null) return null;

    target.spaceId = id;
  }

  return target;
}

/** One refused request, in the page's own failure shape. */
function refusal<T>(message: string): T {
  return { ok: false, error: { code: "invalid-request", message } } as T;
}

/** One refusal for a pair or connection the window no longer shows. */
function stale<T>(): T {
  return { ok: false, error: { code: "invalid-scope", message: "another session is shown" } } as T;
}

/** The reset targets the page may name. */
const RESET_TARGETS: ReadonlySet<string> = new Set(["current", "model", "all"]);

/** The most ids one confirm may name; the contract's own boundary. */
const RESET_MAX_EXPECTED = 100;

/**
 * Read one reset request.
 *
 * The ids are forwarded as supplied: this reader checks their shape and their
 * count, and never derives a set from the target. A model target without a model
 * id and a confirm without ids are refused here rather than sent, because the
 * engine would refuse them anyway and a page should see why before the round trip.
 *
 * @param record the request body
 * @returns the typed request, or the refusal's sentence
 */
function resetRequestOf(record: Record<string, unknown>): EmbeddingResetRequestView | string {
  const target = record["target"];

  if (typeof target !== "string" || !RESET_TARGETS.has(target)) {
    return "a reset target is current, model or all";
  }

  let model: string | undefined;

  if (record["model"] !== undefined) {
    const id = idOf(record["model"]);

    if (id === null) return "a model id is required";
    if (target !== "model") return "a model id is only meaningful for the model target";

    model = id;
  }

  if (target === "model" && model === undefined) return "a model target requires a model id";

  const confirm = record["confirm"];

  if (confirm !== undefined && typeof confirm !== "boolean") {
    return "the confirmation flag takes a boolean";
  }

  let expectedSpaces: string[] | undefined;

  if (record["expectedSpaces"] !== undefined) {
    const raw = record["expectedSpaces"];

    if (!Array.isArray(raw)) return "the expected spaces are a list of space ids";
    if (raw.length > RESET_MAX_EXPECTED) {
      return `a confirm may name at most ${String(RESET_MAX_EXPECTED)} space ids`;
    }

    const ids: string[] = [];

    for (const entry of raw) {
      const id = idOf(entry);

      if (id === null) return "an expected space id is required";

      ids.push(id);
    }

    expectedSpaces = ids;
  }

  if (confirm === true && (expectedSpaces === undefined || expectedSpaces.length === 0)) {
    return "a confirmed reset has to name the space ids the preview returned";
  }

  return {
    target: target as EmbeddingResetRequestView["target"],
    ...(model === undefined ? {} : { model }),
    ...(confirm === undefined ? {} : { confirm }),
    ...(expectedSpaces === undefined ? {} : { expectedSpaces }),
  };
}

/**
 * Answer one vector-index verb.
 *
 * @param verbs the main process's verbs
 * @param action the closed verb name
 * @param request the unread payload
 * @param current the pair this window shows, already claim-checked
 * @param verified the pair the sender's claim resolved, when it presented one
 * @param serving the connection generation this process serves
 * @returns the page's settled answer
 */
export async function runEmbeddingSettingsAction(
  verbs: EmbeddingVerbSet,
  action: EmbeddingSettingsActionName,
  request: unknown,
  current: SettingsActionScope | null,
  verified: SettingsActionScope | null | undefined,
  serving: number,
): Promise<unknown> {
  const record = recordOf(request);

  if (record === null) return refusal("the vector-index settings request is malformed");

  const scope = scopeOf(record["scope"]);
  const generation = generationOf(record["generation"]);

  if (scope === null || generation === null) {
    return refusal("a session pair and generation are required");
  }

  const expected = verified === null || verified === undefined ? current : verified;

  if (
    expected === null ||
    expected.agentId !== scope.agentId ||
    expected.conversationId !== scope.conversationId ||
    generation !== serving
  ) {
    return stale();
  }

  switch (action) {
    case "embeddingReadConfig":
      return await verbs.readConfig(scope, generation, verified ?? undefined);

    case "embeddingWriteConfig": {
      const key = idOf(record["key"]);
      const value = record["value"];

      if (key === null) return refusal("a config key is required");
      if (typeof value !== "number" && typeof value !== "string") {
        return refusal("a config value must be a number or a string");
      }
      if (typeof value === "number" && !Number.isFinite(value)) {
        return refusal("a config value must be finite");
      }

      return await verbs.writeConfig(scope, { key, value }, generation, verified ?? undefined);
    }

    case "embeddingReadDevice":
      return await verbs.readDevice(scope, generation, verified ?? undefined);

    case "embeddingTestDevice":
      return await verbs.testDevice(scope, generation, verified ?? undefined);

    case "embeddingConnect": {
      const patch = record["patch"];

      if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
        return refusal("a settings patch is required");
      }

      return await verbs.connect(
        scope,
        patch as EmbeddingConnectPatchView,
        generation,
        verified ?? undefined,
      );
    }

    case "embeddingListProfiles":
      return await verbs.listProfiles(scope, generation, verified ?? undefined);

    case "embeddingSelectProfile": {
      const target = targetOf(record);

      if (target === null || (target.index === undefined && target.spaceId === undefined)) {
        return refusal("a profile row number or space id is required");
      }

      return await verbs.selectProfile(
        scope,
        target as EmbeddingProfileTargetView,
        generation,
        verified ?? undefined,
      );
    }

    case "embeddingDeleteProfile": {
      const target = targetOf(record);

      if (target === null) return refusal("the profile selector is malformed");

      // The pair travels as `scope`; the engine's delete scope is its own field,
      // or the two would be the same property and one would shadow the other.
      const deleteScope = record["deleteScope"];
      const confirm = record["confirm"];

      if (
        deleteScope !== undefined &&
        deleteScope !== "current" &&
        deleteScope !== "all" &&
        deleteScope !== "model"
      ) {
        return refusal("a delete scope is current, all or model");
      }

      if (confirm !== undefined && typeof confirm !== "boolean") {
        return refusal("the confirmation flag takes a boolean");
      }

      return await verbs.deleteProfile(
        scope,
        {
          ...target,
          ...(deleteScope === undefined ? {} : { scope: deleteScope }),
          ...(confirm === undefined ? {} : { confirm }),
        } as EmbeddingDeleteRequestView,
        generation,
        verified ?? undefined,
      );
    }

    case "embeddingResetSpace": {
      const typed = resetRequestOf(record);

      if (typeof typed === "string") return refusal(typed);

      return await verbs.resetSpace(scope, typed, generation, verified ?? undefined);
    }

    case "embeddingPinProfile": {
      const target = targetOf(record);
      const pinned = record["pinned"];

      if (target === null) return refusal("the profile selector is malformed");
      if (typeof pinned !== "boolean") return refusal("the pin state takes a boolean");
      if (target.index === undefined && target.spaceId === undefined) {
        return refusal("a profile row number or space id is required");
      }

      return await verbs.pinProfile(
        scope,
        { ...target, pinned } as EmbeddingProfileTargetView & { readonly pinned: boolean },
        generation,
        verified ?? undefined,
      );
    }
  }
}
