/**
 * The settings page's webview half: the engine-home route body and the page wrapper.
 *
 * Why the engine-home body lives here and not in the shared settings body
 *   The home is a host configuration fact. Desktop and VS Code resolve it from
 *   different roots, VS Code owns a native folder picker, and the confirmation
 *   wording belongs to the editor's own surface. The shared body draws what the
 *   engine reports; this module draws the one thing only this shell can do, as
 *   the body of the grouped layout's engine route.
 *
 * Why this wraps a definition instead of defining one
 *   The page's id, title, body and actions are assembled by the shared page
 *   layer (`packages/ui/src/page/settings`). This shell contributes a wrapper,
 *   not a second page: when the shared definition is present, the registry adds
 *   it with this engine body injected into the layout; when it is absent, no
 *   settings page is registered and no entry is exposed. That is what keeps an
 *   empty page from shipping while the shared body is still being assembled.
 *
 * Why the messages are validated here too
 *   The extension host is another process boundary. A message that reaches this
 *   document is untrusted input, so every answer goes through the shared reader;
 *   an id this page did not mint is ignored rather than painted. The host does
 *   the same for requests, so neither side repairs a broken message.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
} from "react";

import {
  Button,
  SettingsFirstRunSurface,
  SettingsPageProvider,
  useT,
  type AgentCreateReply,
  type AgentCreateRequest,
  type AgentModelReading,
  type AgentRow,
  type AllowAllNoticeState,
  type AutostartActions,
  type HiddenListResult,
  type HiddenReadResult,
  type MessageKey,
  type ModelEntry,
  type PageDefinition,
  type PageProps,
  type ProviderRow,
  type RecallAck,
  type RecallReadResult,
  type SessionCwdWriteRequest,
  type SessionReadRequest,
  type SessionReading,
  type SessionScope,
  type SessionToolsetWriteRequest,
  type Settled,
  type SettingsMainActions,
  type SettingsPageActions,
  type SettingsPageInjection,
  type Translator,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import { readAutostartReading } from "../shared/autostart.js";
import { embeddingActionsOf } from "./settings-embedding-actions.js";
import { hooksActionsOf, mcpServersActionsOf } from "./settings-mcp-hooks-actions.js";
import {
  readSettingsPanelMessage,
  type SettingsActionName,
  type SettingsHomeSelectionOutcome,
  type SettingsHomeState,
  type SettingsHomeStatus,
  type SettingsNativeSettingKey,
  type SettingsPanelRequest,
} from "../shared/settings-panel.js";

/** The three phases the home strip can be in. */
type HomeBusy = "read" | "choose" | null;

/** The hook's answer, kept narrow so the strip owns no protocol. */
export interface SettingsHomeModel {
  /** The last authoritative view, or `null` before the first answer. */
  readonly state: SettingsHomeState | null;
  /** Which request is travelling, if any. */
  readonly busy: HomeBusy;
  /** The last selection answer, for the sentence under the controls. */
  readonly outcome: SettingsHomeSelectionOutcome | null;
  /** A bounded host sentence when the action could not be attempted. */
  readonly failure: string | null;
  /** Ask the host to observe the current home again. */
  refresh(): void;
  /** Open the native picker, confirm, and try the chosen directory. */
  choose(): void;
  /** Confirm and adopt a candidate the host already reported. */
  adopt(home: string): void;
}

/** Request ids only need to be unique inside one document's lifetime. */
let requestSequence = 0;

/** @returns one id this page can match a later answer against */
function mintRequestId(kind: string): string {
  requestSequence += 1;

  return `${kind}-${Date.now().toString(36)}-${String(requestSequence)}`;
}

/** One request currently waiting for its answer. */
type Pending = { readonly id: string; readonly kind: "read" | "choose" | "adopt" };

/**
 * The home strip's state machine.
 *
 * @returns the model the strip draws
 */
export function useSettingsHome(): SettingsHomeModel {
  const t = useT();
  const [state, setState] = useState<SettingsHomeState | null>(null);
  const [busy, setBusy] = useState<HomeBusy>("read");
  const [outcome, setOutcome] = useState<SettingsHomeSelectionOutcome | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const pending = useRef<Pending | null>(null);

  /** Send one request through the one API handle this document owns. */
  const send = useCallback(
    (request: SettingsPanelRequest): boolean => {
      const api = webviewApi();

      if (api === null) {
        setFailure(t("page.settings.home.notConnected"));
        setBusy(null);

        return false;
      }

      try {
        api.postMessage(request);

        return true;
      } catch {
        setFailure(t("page.settings.home.unreachable"));
        setBusy(null);

        return false;
      }
    },
    [t],
  );

  const refresh = useCallback((): void => {
    const requestId = mintRequestId("read");
    pending.current = { id: requestId, kind: "read" };
    setBusy("read");
    setFailure(null);

    if (!send({ kind: "settings.home.read", requestId })) pending.current = null;
  }, [send]);

  const choose = useCallback((): void => {
    const requestId = mintRequestId("choose");
    pending.current = { id: requestId, kind: "choose" };
    setBusy("choose");
    setFailure(null);
    setOutcome(null);

    if (!send({ kind: "settings.home.choose", requestId })) pending.current = null;
  }, [send]);

  const adopt = useCallback(
    (home: string): void => {
      const requestId = mintRequestId("adopt");
      pending.current = { id: requestId, kind: "adopt" };
      setBusy("choose");
      setFailure(null);
      setOutcome(null);

      if (!send({ kind: "settings.home.adopt", requestId, home })) pending.current = null;
    },
    [send],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const message = readSettingsPanelMessage(event.data);

      if (message === null) return;

      // This hook owns the home strip, not the whole settings family. An action
      // or context answer is the bridge's, and stopping it here would leave the
      // page waiting for an answer it never sees.
      if (
        message.kind !== "settings.home.state" &&
        message.kind !== "settings.home.result" &&
        message.kind !== "settings.home.failed"
      ) {
        return;
      }

      // This family is not part of the conversation bridge's vocabulary. Stop
      // the event in the capture phase so the shared listener does not count a
      // valid settings answer as an unknown host message; only a message this
      // reader accepted is stopped.
      event.stopImmediatePropagation();

      if (pending.current?.id !== message.requestId) return;

      pending.current = null;
      setBusy(null);

      switch (message.kind) {
        case "settings.home.state":
          setState(message.state);
          return;

        case "settings.home.result":
          setOutcome(message.outcome);

          // A successful adoption changed the current home; re-read rather than
          // deriving it from the outcome, so the path and status are the host's
          // authoritative answer and not an echo of the request.
          if (message.outcome.kind === "adopted") refresh();
          return;

        case "settings.home.failed":
          setFailure(message.message);
          return;
      }
    };

    globalThis.addEventListener?.("message", onMessage, true);
    refresh();

    return () => {
      globalThis.removeEventListener?.("message", onMessage, true);
    };
  }, [refresh]);

  return { state, busy, outcome, failure, refresh, choose, adopt };
}

/** The page's engine actions and the pair they are scoped to. */
export interface SettingsBridge {
  /** The injection the shared page reads, once the host has answered. */
  readonly injection: SettingsPageInjection;
  /**
   * Open the editor's native settings page on one static setting.
   *
   * Fire-and-forget: the host opens the editor's own UI, so there is no value to
   * read back and a refusal is already visible in that UI not opening. A host
   * that cannot answer is the same as a build with no editor settings surface.
   */
  openNativeSetting(key: SettingsNativeSettingKey): void;
}

/** One request waiting for the host's answer. */
type ActionWaiter = {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

/** How long one action may wait before the page gives up. */
const ACTION_TIMEOUT_MS = 60_000;

/** The answer of the page's compaction read, as the group's own contract states it. */
type CompactionReadAnswer = Awaited<
  ReturnType<NonNullable<SettingsPageActions["compaction"]>["readCompactionSettings"]>
>;

/** The answer of the page's compaction write. */
type CompactionWriteAnswer = Awaited<
  ReturnType<NonNullable<SettingsPageActions["compaction"]>["writeCompactionSettings"]>
>;

/** The fixed sentence a failed action returns. */
const ACTION_FAILED = "The settings action failed.";

/**
 * Build the page's action object over the narrow message family.
 *
 * The page never sees a transport: each method posts one action name, waits for
 * the correlated value, and returns the shape the shared body already expects.
 * A refused action becomes the body's ordinary failure shape, never a rejected
 * promise, because every shared action documents that it resolves.
 *
 * @returns the action groups and the current scope/generation
 */
export function useSettingsBridge(): SettingsBridge {
  const [context, setContext] = useState<{
    readonly scope: SessionScope | null;
    readonly generation: number;
    readonly compactionScope?: { readonly home: string; readonly generation: number };
  } | null>(null);
  const pending = useRef(new Map<string, ActionWaiter>());
  /**
   * The generation this document currently draws.
   *
   * Recall and hidden reads are answered against it before they leave: an old
   * page can keep its callback alive for a moment after a restart, and its
   * answer must be a refusal rather than state from a boundary it no longer has.
   */
  const generationRef = useRef(0);

  generationRef.current = context?.generation ?? 0;

  const call = useCallback((action: SettingsActionName, params: unknown): Promise<unknown> => {
    const api = webviewApi();

    if (api === null) return Promise.reject(new Error("the settings host is unavailable"));

    const requestId = mintRequestId("action");

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.current.delete(requestId);
        reject(new Error("the settings action did not answer in time"));
      }, ACTION_TIMEOUT_MS);

      pending.current.set(requestId, { resolve, reject, timer });

      try {
        api.postMessage({ kind: "settings.action", requestId, action, params });
      } catch (error) {
        clearTimeout(timer);
        pending.current.delete(requestId);
        reject(error instanceof Error ? error : new Error(ACTION_FAILED));
      }
    });
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const message = readSettingsPanelMessage(event.data);

      if (message === null) return;

      if (
        message.kind !== "settings.action.result" &&
        message.kind !== "settings.action.failed" &&
        message.kind !== "settings.context"
      ) {
        return;
      }

      // This family is not part of the conversation bridge's vocabulary; stop it
      // before the shared listener can count a valid answer as unknown.
      event.stopImmediatePropagation();

      if (message.kind === "settings.context") {
        setContext({
          scope: message.scope,
          generation: message.generation,
          ...(message.compactionScope === undefined
            ? {}
            : { compactionScope: message.compactionScope }),
        });
        return;
      }

      const waiter = pending.current.get(message.requestId);

      if (waiter === undefined) return;

      clearTimeout(waiter.timer);
      pending.current.delete(message.requestId);

      if (message.kind === "settings.action.result") waiter.resolve(message.value);
      else waiter.reject(new Error(message.message));
    };

    globalThis.addEventListener?.("message", onMessage, true);

    const api = webviewApi();
    const requestId = mintRequestId("context");

    try {
      api?.postMessage({ kind: "settings.context.read", requestId });
    } catch {
      // The host reads the failure when an action is attempted; there is no
      // second channel on which to report a context read that never left.
    }

    return () => {
      globalThis.removeEventListener?.("message", onMessage, true);

      for (const waiter of pending.current.values()) clearTimeout(waiter.timer);

      pending.current.clear();
    };
  }, []);

  const actions = useMemo<SettingsPageActions>(() => {
    /** Read one action and fold a rejection into the body's failure shape. */
    async function settled<T>(action: SettingsActionName, params: unknown): Promise<Settled<T>> {
      try {
        return (await call(action, params)) as Settled<T>;
      } catch {
        return { ok: false, failure: { phase: "read", detail: ACTION_FAILED } };
      }
    }

    const main: SettingsMainActions = {
      readProviders: () => settled<readonly ProviderRow[]>("readProviders", null),
      connectProvider: (request) => settled<readonly ProviderRow[]>("connectProvider", request),
      disconnectProvider: (request) =>
        settled<readonly ProviderRow[]>("disconnectProvider", request),
      readModels: () => settled<readonly ModelEntry[]>("readModels", null),
      readAgents: () => settled<readonly AgentRow[]>("readAgents", null),
      createAgent: (request: AgentCreateRequest) =>
        settled<AgentCreateReply>("createAgent", request),
      writeAgentModel: (request) => settled<AgentModelReading>("writeAgentModel", request),
      readAllowAllNotice: (request) => settled<AllowAllNoticeState>("readAllowAllNotice", request),
      dismissAllowAllNotice: (request) =>
        settled<AllowAllNoticeState>("dismissAllowAllNotice", request),
      readSession: (request: SessionReadRequest) => settled<SessionReading>("readSession", request),
      writeCwd: (request: SessionCwdWriteRequest) => settled<SessionReading>("writeCwd", request),
      writeToolset: (request: SessionToolsetWriteRequest) =>
        settled<SessionReading>("writeToolset", request),
      writePermissionMode: (request: {
        readonly scope: SessionScope;
        readonly generation: number;
        readonly mode: string;
      }) => settled<SessionReading>("writePermissionMode", request),
      openComposer: (request) => {
        void call("openComposer", request).catch(() => undefined);
      },
    };

    const secrets: NonNullable<SettingsPageActions["secrets"]> = {
      readSecrets: (agentId) => settled("readSecretNames", { agentId }),
      applySecrets: (batch) => settled("applySecrets", batch),
    };
    const experiments: NonNullable<SettingsPageActions["experiments"]> = {
      readExperiments: () => settled("readExperiments", null),
      setExperiment: (request) => settled("setExperiment", request),
    };

    // The compaction group travels through the same family; the host answers it
    // locally because it is the process that holds the engine home. The page
    // stamps every request with the scope it was given, and the host refuses a
    // stamp that is not the live connection rather than resolving it silently.
    // Its failure shape carries a code, so a rejected transport is folded into
    // that shape instead of the generic settings failure.
    const compaction: NonNullable<SettingsPageActions["compaction"]> = {
      readCompactionSettings: async (request) => {
        try {
          return (await call("readCompactionSettings", request)) as CompactionReadAnswer;
        } catch {
          return { ok: false, failure: { phase: "read", code: "UNKNOWN", detail: ACTION_FAILED } };
        }
      },
      writeCompactionSettings: async (request) => {
        try {
          return (await call("writeCompactionSettings", request)) as CompactionWriteAnswer;
        } catch {
          return { ok: false, failure: { phase: "save", code: "UNKNOWN", detail: ACTION_FAILED } };
        }
      },
    };

    // The per-home login item: one action name per verb, and the answer is
    // validated here rather than cast. A host that reported a shape this page
    // does not read becomes a rejection -- the section's failure arm -- instead of
    // a switch drawn from `undefined` fields.
    const autostart: AutostartActions = {
      readAutostartState: async () => {
        const reading = readAutostartReading(await call("readAutostartState", null));

        if (reading === null) throw new Error(ACTION_FAILED);

        return reading;
      },
      setAutostart: async (enabled) => {
        const reading = readAutostartReading(await call("setAutostart", { enabled }));

        if (reading === null) throw new Error(ACTION_FAILED);

        return reading;
      },
    };

    return {
      main,
      secrets,
      experiments,
      compaction,
      autostart,
      // The vector-index group: the child owns the nine verbs and their
      // read-back, so this half only carries the page's request with the
      // connection it was drawn under.
      embedding: embeddingActionsOf(call, () => generationRef.current),
      // The MCP server and hook groups: the child owns the five verbs and their
      // read-back. The section stamps each request with the connection drawn
      // here, and the hooks save asks the host's native modal first.
      mcpServers: mcpServersActionsOf(call, () => generationRef.current),
      hooks: hooksActionsOf(call, () => generationRef.current),
      recall: {
        read: async (scope, generation) => {
          if (generation !== generationRef.current) {
            return { ok: false, error: { code: "READ_FAILED", message: ACTION_FAILED } };
          }

          try {
            return (await call("recallRead", { ...scope, generation })) as RecallReadResult;
          } catch {
            return { ok: false, error: { code: "READ_FAILED", message: ACTION_FAILED } };
          }
        },
        setEnabled: async (scope, enabled, generation) => {
          if (generation !== generationRef.current) {
            return { ok: false, error: { code: "SAVE_FAILED", message: ACTION_FAILED } };
          }

          try {
            return (await call("recallSetEnabled", {
              ...scope,
              enabled,
              generation,
            })) as RecallAck;
          } catch {
            return { ok: false, error: { code: "SAVE_FAILED", message: ACTION_FAILED } };
          }
        },
        build: async (scope, options, generation) => {
          if (generation !== generationRef.current) {
            return { ok: false, error: { code: "SAVE_FAILED", message: ACTION_FAILED } };
          }

          try {
            return (await call("recallBuild", {
              ...scope,
              full: options.full,
              generation,
            })) as RecallAck;
          } catch {
            return { ok: false, error: { code: "SAVE_FAILED", message: ACTION_FAILED } };
          }
        },
        cancel: async (scope, generation) => {
          if (generation !== generationRef.current) {
            return { ok: false, error: { code: "SAVE_FAILED", message: ACTION_FAILED } };
          }

          try {
            return (await call("recallCancel", { ...scope, generation })) as RecallAck;
          } catch {
            return { ok: false, error: { code: "SAVE_FAILED", message: ACTION_FAILED } };
          }
        },
      },
      hidden: {
        list: async (agentId, generation) => {
          if (generation !== generationRef.current) {
            return { ok: false, error: { code: "READ_FAILED", message: ACTION_FAILED } };
          }

          try {
            return (await call("hiddenList", { agentId, generation })) as HiddenListResult;
          } catch {
            return { ok: false, error: { code: "READ_FAILED", message: ACTION_FAILED } };
          }
        },
        read: async (agentId, conversationId, generation) => {
          if (generation !== generationRef.current) {
            return { ok: false, error: { code: "READ_FAILED", message: ACTION_FAILED } };
          }

          try {
            return (await call("hiddenRead", {
              agentId,
              conversationId,
              generation,
            })) as HiddenReadResult;
          } catch {
            return { ok: false, error: { code: "READ_FAILED", message: ACTION_FAILED } };
          }
        },
      },
    };
  }, [call]);

  return {
    injection: {
      actions,
      scope: context?.scope ?? null,
      generation: context?.generation ?? 0,
      // No `hooksLayers` is injected: the child cannot state a layer's
      // writability before the engine tries, because the read reply carries no
      // access field. Every layer is therefore offered as writable, and the
      // engine's classified `unwritable` refusal is what the section shows while
      // it keeps the reader's draft.
      ...(context?.compactionScope === undefined
        ? {}
        : { compactionScope: context.compactionScope }),
      // Autostart is kept per engine home, so the home and the connection
      // generation are the section's re-read identity: another home is another
      // login item, and a reconnected child may have read a different machine
      // state. The page treats the string as opaque.
      autostartScope: JSON.stringify([
        context?.compactionScope?.home ?? "",
        context?.generation ?? 0,
      ]),
    },
    openNativeSetting: (key) => {
      void call("openNativeSetting", { key }).catch(() => undefined);
    },
  };
}

/** The catalogue key that describes one candidate status. */
const HOME_STATUS_KEYS = {
  ready: "page.settings.home.statusReady",
  missing: "page.settings.home.statusMissing",
  "not-directory": "page.settings.home.statusNotDirectory",
  unreadable: "page.settings.home.statusUnreadable",
  unrecognised: "page.settings.home.statusUnrecognised",
  occupied: "page.settings.home.statusOccupied",
} as const satisfies Record<SettingsHomeStatus, MessageKey>;

/**
 * The sentence for one candidate's classified status.
 *
 * @param status what the host's discovery reported
 * @param t the translator of the running locale
 * @returns the sentence
 */
function statusSentence(status: SettingsHomeStatus, t: Translator): string {
  return t(HOME_STATUS_KEYS[status]);
}

/** Props of {@link SettingsHomeSection}. */
export interface SettingsHomeSectionProps {
  /** Ask the extension host to open the editor's own settings UI on a key. */
  readonly onOpenNativeSetting: (key: SettingsNativeSettingKey) => void;
}

/**
 * The engine-home body: the route the grouped layout gives to host facts.
 *
 * The section draws the current home, the terminal candidate the host reported,
 * the two explicit controls (adopt or choose) and the host's answer. It is a
 * route body, not a strip above the page: the layout supplies the route heading,
 * and this section supplies only the sentences about the home.
 *
 * It also carries the two static extension settings a reader of this page owns.
 * Those live in the editor's own Settings UI, so this section offers the entry
 * points to them and never re-implements them: the key is a closed union and the
 * host opens the editor surface.
 *
 * @param props the native-settings callback
 * @returns the section body
 */
export function SettingsHomeSection({
  onOpenNativeSetting,
}: SettingsHomeSectionProps): ReactElement {
  const t = useT();
  const home = useSettingsHome();
  const state = home.state;
  const standard = state?.standard ?? null;
  const busy = home.busy !== null;

  return (
    <section data-testid="settings-home" aria-label={t("page.settings.home.title")}>
      <h2>{t("page.settings.home.title")}</h2>
      <p>{t("page.settings.home.intro")}</p>

      {home.failure === null ? null : (
        <>
          <p role="alert" data-testid="settings-home-failure">
            {t("page.settings.home.readFailed")}
          </p>
          <p>{t("page.settings.home.detail", { detail: home.failure })}</p>
        </>
      )}

      {state === null ? (
        <p role="status">{t("page.settings.home.reading")}</p>
      ) : (
        <div>
          <h3>{t("page.settings.home.currentLabel")}</h3>
          <p data-testid="settings-home-current">{state.current.path}</p>
          <p>{statusSentence(state.current.status, t)}</p>

          <div>
            <Button
              variant="secondary"
              size="sm"
              loading={home.busy === "choose"}
              disabled={busy}
              onClick={home.choose}
              data-testid="settings-home-choose"
            >
              {t("page.settings.home.choose")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={home.refresh}
              data-testid="settings-home-check"
            >
              {t("page.settings.home.checkAgain")}
            </Button>
          </div>

          {home.busy === "read" ? <p role="status">{t("page.settings.home.reading")}</p> : null}
          {home.busy === "choose" ? <p role="status">{t("page.settings.home.choosing")}</p> : null}

          <ul>
            {standard === null ? (
              <li>{t("page.settings.home.noStandard")}</li>
            ) : (
              <li>
                <p>
                  <strong>{t("page.settings.home.standardLabel")}</strong>
                </p>
                <p>{standard.path}</p>
                <p>{statusSentence(standard.status, t)}</p>
                {standard.isCurrent ? <p>{t("page.settings.home.currentNote")}</p> : null}
                {standard.adoptable ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    loading={home.busy === "choose"}
                    onClick={() => {
                      home.adopt(standard.path);
                    }}
                    data-testid="settings-home-adopt-standard"
                  >
                    {t("page.settings.home.apply")}
                  </Button>
                ) : standard.isCurrent ? null : (
                  <p>{t("page.settings.home.notAdoptable")}</p>
                )}
              </li>
            )}
          </ul>
        </div>
      )}

      {home.outcome === null ? null : home.outcome.kind === "adopted" ? (
        <p role="status" data-testid="settings-home-adopted">
          {t("page.settings.home.success", { home: home.outcome.home })}
        </p>
      ) : home.outcome.kind === "cancelled" ? null : (
        <p role="status" data-testid="settings-home-kept">
          {home.outcome.detail === undefined
            ? t("page.settings.home.kept")
            : t("page.settings.home.keptDetail", { detail: home.outcome.detail })}
        </p>
      )}

      <div data-testid="settings-home-native">
        <h3>{t("page.settings.home.nativeTitle")}</h3>
        <p>{t("page.settings.home.nativeHint")}</p>
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onOpenNativeSetting("enginePath");
            }}
            data-testid="settings-home-native-enginePath"
          >
            {t("page.settings.home.nativeEnginePath")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onOpenNativeSetting("notifications.enabled");
            }}
            data-testid="settings-home-native-notifications"
          >
            {t("page.settings.home.nativeNotifications")}
          </Button>
        </div>
      </div>
    </section>
  );
}

/** Which body the settings route draws. */
type SettingsRoute = "checking" | "first-run" | "settings";

/**
 * How long the wrapper waits for the agent list before it stops checking.
 *
 * The host has its own action window, but a page that sits on a bare "Loading"
 * for it is the spinner a reader saw as a hang. This bound is short enough to
 * reach the ordinary page -- whose Engine route is the repair path -- and the
 * failure notice's retry starts a fresh check. A late answer after the bound is
 * ignored: a page the reader is already using must not jump back to the guide.
 */
export const ROUTE_READ_TIMEOUT_MS = 15_000;

/** What the wrapper draws, and whether the last check gave up waiting. */
interface SettingsRouteSelection {
  /** The body to draw. */
  readonly route: SettingsRoute;
  /** Whether the bounded wait expired instead of an answer arriving. */
  readonly failure: boolean;
  /** Run the check again after a bounded failure. */
  recheck(): void;
}

/**
 * Choose the first-run guide while the engine has no agent.
 *
 * The guide is not a page: it is the setup route a shell shows before the
 * ordinary settings body has an agent to describe. The shared page's docs put
 * that choice on the host, so this is the host asking the engine's own agent
 * list rather than remembering an onboarding flag. A refused read keeps the
 * ordinary settings body, which is the pre-existing behavior and still shows
 * the failure its own sections report. An answer that never arrives is bounded
 * instead of waiting forever, and the ordinary page carries the failure notice
 * that names it.
 *
 * @param readAgents the injected read, stable for the life of the panel
 * @param generation the host's connection generation
 * @returns the route to draw, the bounded failure flag and its retry verb
 */
function useSettingsRoute(
  readAgents: SettingsMainActions["readAgents"],
  generation: number,
): SettingsRouteSelection {
  const [route, setRoute] = useState<SettingsRoute>("checking");
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let answered = false;

    // A home trial or child restart opens a different engine. The guide is a
    // property of that engine's agent list, so it is re-read on every generation
    // rather than being frozen at the document's first mount.
    setRoute("checking");
    setFailure(false);

    const timer = setTimeout(() => {
      if (!live || answered) return;

      answered = true;
      setRoute("settings");
      setFailure(true);
    }, ROUTE_READ_TIMEOUT_MS);

    void readAgents()
      .then((settled) => {
        if (!live || answered) return;

        answered = true;
        clearTimeout(timer);
        setRoute(settled.ok && settled.value.length === 0 ? "first-run" : "settings");
      })
      .catch(() => {
        if (!live || answered) return;

        answered = true;
        clearTimeout(timer);
        setRoute("settings");
      });

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [attempt, generation, readAgents]);

  const recheck = useCallback((): void => {
    setAttempt((current) => current + 1);
  }, []);

  return { route, failure, recheck };
}

/**
 * Wrap a shared settings definition with this shell's engine-home route body.
 *
 * The wrapper keeps the page contract: the shared component still receives the
 * same `PageProps`, and this shell adds no page id, title or icon of its own. The
 * engine home is injected into the grouped layout's engine route rather than
 * drawn above the page, so there is exactly one set of home controls and the
 * route scrolls with the rest of the layout. The same controls also reach the
 * first-run guide through the surface's own slot, so a reader whose engine has
 * no agent yet keeps the recovery entry the shell used to draw beside it.
 *
 * @param shared the shared settings page definition
 * @returns the definition this shell registers
 */
export function withSettingsHome(shared: PageDefinition): PageDefinition {
  const SharedPage: ComponentType<PageProps> = shared.component;

  function SettingsPage(props: PageProps): ReactElement {
    const { injection, openNativeSetting } = useSettingsBridge();
    // The engine route body is built here, once per injection, rather than
    // inside the shared page: the home is this shell's fact and the page states
    // nothing about it.
    const value = useMemo<SettingsPageInjection>(() => {
      const engineHome = <SettingsHomeSection onOpenNativeSetting={openNativeSetting} />;

      return {
        ...injection,
        engineSection: engineHome,
        // The guide is not a route, so the same controls reach it through the
        // surface's own slot. Only one of the two nodes is mounted at a time,
        // because this wrapper draws the guide or the page and never both.
        firstRunEngineHomeSection: engineHome,
      };
    }, [injection, openNativeSetting]);
    const { route, failure, recheck } = useSettingsRoute(
      injection.actions.main.readAgents,
      injection.generation ?? 0,
    );
    const t = useT();

    return (
      <SettingsPageProvider value={value}>
        {route === "checking" ? (
          <p role="status" style={{ margin: 0, padding: "16px" }}>
            {t("common.state.loading")}
          </p>
        ) : route === "first-run" ? (
          <SettingsFirstRunSurface />
        ) : failure ? (
          // The bounded wait expired, so the ordinary page is drawn with an
          // explicit notice instead of a spinner. The notice names what could
          // not be read and offers the check again; the page's Engine route is
          // the repair path a home change needs.
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100%",
              minHeight: 0,
            }}
          >
            <div
              role="alert"
              data-testid="settings-route-failure"
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                padding: "8px 16px",
                borderBottom: "1px solid currentColor",
              }}
            >
              <p style={{ margin: 0 }}>{t("page.settings.failure.read")}</p>
              <Button variant="secondary" size="sm" onClick={recheck}>
                {t("page.settings.failure.retry")}
              </Button>
            </div>
            <div style={{ flex: "1 1 auto", minHeight: 0 }}>
              <SharedPage {...props} />
            </div>
          </div>
        ) : (
          <SharedPage {...props} />
        )}
      </SettingsPageProvider>
    );
  }

  return { ...shared, component: SettingsPage };
}
