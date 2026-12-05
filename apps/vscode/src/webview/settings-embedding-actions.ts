/**
 * The vector-index group the settings page's bridge injects.
 *
 * ## Why this is beside the page host rather than in it
 *
 * The page host already owns the home route, the message correlation and the
 * six other action groups, and it is close to the source-file size limit. This
 * module is one concern: the nine vector-index verbs, the generation fence the
 * section stamps them with, and the fixed sentences a rejected transport
 * becomes. The host keeps one call site for the group.
 *
 * ## Why a rejected transport is not a thrown error
 *
 * Every shared action documents that it resolves, because the section branches
 * on `ok` and never on a rejected promise. A host that never answered therefore
 * becomes the page's own failure arm with the same `code` the desktop bridge
 * uses, rather than an unhandled rejection in a click handler.
 *
 * ## Why the generation is checked before the message leaves
 *
 * The section fences the answers it accepts, but a request issued before a
 * reconnect can still leave afterwards. Comparing the stamp with the connection
 * this document draws turns that request into the same refusal the child would
 * answer, instead of a command sent to an engine the page no longer shows.
 */

import type {
  EmbeddingConfigReadingView,
  EmbeddingConfigWriteReadingView,
  EmbeddingConnectPatchView,
  EmbeddingConnectReadingView,
  EmbeddingDeleteReadingView,
  EmbeddingDeleteRequestView,
  EmbeddingDeviceView,
  EmbeddingProfileTargetView,
  EmbeddingProfileView,
  EmbeddingRead,
  EmbeddingScope,
  EmbeddingSelectReadingView,
  EmbeddingTestReadingView,
  SettingsPageActions,
} from "@haruyuki/ui";

import type { SettingsActionName } from "../shared/settings-panel.js";

/** The group the shared section draws. */
export type EmbeddingPageActions = NonNullable<SettingsPageActions["embedding"]>;

/** The fixed sentence a failed action returns. */
const ACTION_FAILED = "The settings action failed.";

/** The refusal for a request stamped with a connection this document does not draw. */
const STALE_SENTENCE = "another session is shown";

/** One answer carrying a rejected transport, in the group's own shape. */
function transportFailure<T>(): EmbeddingRead<T> {
  return { ok: false, error: { code: "transport", message: ACTION_FAILED } };
}

/** One refusal, in the group's own shape. */
function staleFailure<T>(): EmbeddingRead<T> {
  return { ok: false, error: { code: "invalid-scope", message: STALE_SENTENCE } };
}

/**
 * Build the page's vector-index group over one action channel.
 *
 * @param call posts one action name and its parameters, resolving the host's value
 * @param generationNow the connection this document currently draws
 * @returns the nine verbs the section calls
 */
export function embeddingActionsOf(
  call: (action: SettingsActionName, params: unknown) => Promise<unknown>,
  generationNow: () => number,
): EmbeddingPageActions {
  /** Whether a request still belongs to the connection on screen. */
  const current = (generation: number): boolean => generation === generationNow();

  /** Carry one verb, or answer the transport's rejection in the group's shape. */
  async function request<T>(
    action: SettingsActionName,
    params: unknown,
  ): Promise<EmbeddingRead<T>> {
    try {
      return (await call(action, params)) as EmbeddingRead<T>;
    } catch {
      return transportFailure<T>();
    }
  }

  return {
    readConfig: (scope: EmbeddingScope, generation: number) =>
      current(generation)
        ? request<EmbeddingConfigReadingView>("embeddingReadConfig", { scope, generation })
        : Promise.resolve(staleFailure()),

    writeConfig: (
      scope: EmbeddingScope,
      body: { readonly key: string; readonly value: number | string },
      generation: number,
    ) =>
      current(generation)
        ? request<EmbeddingConfigWriteReadingView>("embeddingWriteConfig", {
            scope,
            generation,
            key: body.key,
            value: body.value,
          })
        : Promise.resolve(staleFailure()),

    readDevice: (scope: EmbeddingScope, generation: number) =>
      current(generation)
        ? request<EmbeddingDeviceView | null>("embeddingReadDevice", { scope, generation })
        : Promise.resolve(staleFailure()),

    testDevice: (scope: EmbeddingScope, generation: number) =>
      current(generation)
        ? request<EmbeddingTestReadingView>("embeddingTestDevice", { scope, generation })
        : Promise.resolve(staleFailure()),

    connect: (scope: EmbeddingScope, patch: EmbeddingConnectPatchView, generation: number) =>
      current(generation)
        ? request<EmbeddingConnectReadingView>("embeddingConnect", { scope, generation, patch })
        : Promise.resolve(staleFailure()),

    listProfiles: (scope: EmbeddingScope, generation: number) =>
      current(generation)
        ? request<readonly EmbeddingProfileView[]>("embeddingListProfiles", { scope, generation })
        : Promise.resolve(staleFailure()),

    selectProfile: (
      scope: EmbeddingScope,
      target: EmbeddingProfileTargetView,
      generation: number,
    ) =>
      current(generation)
        ? request<EmbeddingSelectReadingView>("embeddingSelectProfile", {
            scope,
            generation,
            ...target,
          })
        : Promise.resolve(staleFailure()),

    deleteProfile: (scope: EmbeddingScope, body: EmbeddingDeleteRequestView, generation: number) =>
      current(generation)
        ? request<EmbeddingDeleteReadingView>("embeddingDeleteProfile", {
            scope,
            generation,
            ...(body.scope === undefined ? {} : { deleteScope: body.scope }),
            ...(body.index === undefined ? {} : { index: body.index }),
            ...(body.spaceId === undefined ? {} : { spaceId: body.spaceId }),
            ...(body.confirm === undefined ? {} : { confirm: body.confirm }),
          })
        : Promise.resolve(staleFailure()),

    pinProfile: (
      scope: EmbeddingScope,
      body: EmbeddingProfileTargetView & { readonly pinned: boolean },
      generation: number,
    ) =>
      current(generation)
        ? request<readonly EmbeddingProfileView[]>("embeddingPinProfile", {
            scope,
            generation,
            ...body,
          })
        : Promise.resolve(staleFailure()),
  };
}
