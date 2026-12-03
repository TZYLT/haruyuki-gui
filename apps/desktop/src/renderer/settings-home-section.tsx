/**
 * The engine-home section of the desktop settings page.
 *
 * Why this is a section and not a page
 *   The shared settings page owns the grouped layout and its single scroll
 *   region. The host injects this node as the layout's engine route, so the home
 *   picker scrolls with the delivered settings instead of sitting in a second
 *   scroller beside them or above the page.
 *
 * Why the actions are a narrow port
 *   The three calls -- discover, choose, confirm -- are the only things this
 *   section may ask the shell to do. Discovery and the native chooser never
 *   change the active home; only the explicit "Use this home" button calls the
 *   confirming verb, and the main process owns the start-then-persist
 *   transaction behind it.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";

import type { HomeDiscovery } from "@haruyuki/core";
import { Button, useT } from "@haruyuki/ui";
import type { Translator } from "@haruyuki/ui";

import {
  HOME_SETTINGS_CHANNELS,
  type HomeConfirmReply,
  type HomeDiscoverReply,
  type HomePickReply,
} from "../shared/bridge.js";
import { shellBridge } from "./boot.js";

/** The bridge slice this section reads; `boot.ts` names the same shape. */
interface SettingsBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

/** The three verbs the section may ask of the shell. */
interface HomeSettingsPort {
  discover(): Promise<HomeDiscoverReply>;
  pick(): Promise<HomePickReply>;
  confirm(path: string): Promise<HomeConfirmReply>;
}

/** Turn a rejected invoke into the reply arm that names the transport. */
async function settled<T>(run: () => Promise<T>, onReject: (detail: string) => T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    return onReject(error instanceof Error ? error.message : String(error));
  }
}

/** Build the port over one bridge. */
function createHomeSettingsPort(bridge: SettingsBridge | undefined): HomeSettingsPort {
  if (bridge === undefined) {
    const unavailable = "the shell bridge is unavailable";

    return {
      discover: async () => ({ ok: false, reason: "read-failed", detail: unavailable }),
      pick: async () => ({ ok: false, canceled: false, detail: unavailable }),
      confirm: async () => ({
        ok: false,
        reason: "request-failed",
        home: null,
        detail: unavailable,
      }),
    };
  }

  return {
    discover: () =>
      settled(
        async () => (await bridge.invoke(HOME_SETTINGS_CHANNELS.discover)) as HomeDiscoverReply,
        (detail) => ({ ok: false, reason: "read-failed", detail }),
      ),
    pick: () =>
      settled(
        async () => (await bridge.invoke(HOME_SETTINGS_CHANNELS.pick)) as HomePickReply,
        (detail) => ({ ok: false, canceled: false, detail }),
      ),
    confirm: (path) =>
      settled(
        async () =>
          (await bridge.invoke(HOME_SETTINGS_CHANNELS.confirm, { path })) as HomeConfirmReply,
        (detail) => ({ ok: false, reason: "request-failed", home: null, detail }),
      ),
  };
}

/** The port this window's section uses. */
const homeSettingsPort = createHomeSettingsPort(shellBridge as SettingsBridge | undefined);

/**
 * The reason line the shell's own replies carry.
 *
 * The home verbs answer with a detail, and that detail is the host's words (a
 * transport error, a start failure), not a catalogue sentence. Framing it as a
 * quotation is the only honest option: the catalogue frames, it does not
 * translate, and a reader who sees only the frame learns nothing about why.
 *
 * @param detail the host's own words
 * @param t the translator of the running locale
 * @returns the framed sentence
 */
function reasonSentence(detail: string, t: Translator): string {
  return t("page.settings.home.detail", { detail });
}

/** How far the section's one read has got. */
type PagePhase = "loading" | "ready" | "error" | "failed-spec";

/** Which operation currently owns the section, so the buttons can wait on it. */
type Busy = "discover" | "pick" | "confirm" | null;

/** One message the last operation left behind. */
interface Notice {
  readonly tone: "success" | "failure";
  readonly text: string;
}

/** Everything the section draws. */
interface SettingsView {
  readonly phase: PagePhase;
  readonly discovery: HomeDiscovery | null;
  readonly detail: string | null;
  readonly busy: Busy;
  readonly pendingPath: string | null;
  readonly failedPath: string | null;
  readonly notice: Notice | null;
}

const INITIAL: SettingsView = {
  phase: "loading",
  discovery: null,
  detail: null,
  busy: "discover",
  pendingPath: null,
  failedPath: null,
  notice: null,
};

/** The sentence for one candidate's classified status. */
function statusSentence(status: HomeDiscovery["current"]["status"], t: Translator): string {
  switch (status) {
    case "ready":
      return t("page.settings.home.statusReady");
    case "missing":
      return t("page.settings.home.statusMissing");
    case "not-directory":
      return t("page.settings.home.statusNotDirectory");
    case "unreadable":
      return t("page.settings.home.statusUnreadable");
    case "unrecognised":
      return t("page.settings.home.statusUnrecognised");
    case "occupied":
      return t("page.settings.home.statusOccupied");
  }
}

/** One candidate row. */
function Candidate(props: {
  readonly view: NonNullable<HomeDiscovery["standard"]>;
  readonly origin: string;
  readonly busy: Busy;
  readonly pendingPath: string | null;
  readonly onConfirm: (path: string) => void;
}): ReactElement {
  const t = useT();
  const candidate = props.view;
  const confirming = props.busy === "confirm" && props.pendingPath === candidate.path;

  return (
    <li>
      <p>
        <strong>{props.origin}</strong>
      </p>
      <p>{candidate.path}</p>
      <p>{statusSentence(candidate.status, t)}</p>
      {candidate.isCurrent ? <p>{t("page.settings.home.currentNote")}</p> : null}
      {candidate.adoptable ? (
        <Button
          variant="primary"
          disabled={props.busy !== null}
          loading={confirming}
          onClick={() => props.onConfirm(candidate.path)}
        >
          {t("page.settings.home.apply")}
        </Button>
      ) : candidate.isCurrent ? null : (
        <p>{t("page.settings.home.notAdoptable")}</p>
      )}
    </li>
  );
}

/**
 * Render the engine-home section.
 *
 * The first read runs on mount; every later read is explicit, so a section that
 * has just confirmed a home does not race the engine's restart with a poll.
 *
 * @returns the section body, without its own surface or scroll container
 */
export function EngineHomeSection(): ReactElement {
  const t = useT();
  const [view, setView] = useState<SettingsView>(INITIAL);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const load = async (): Promise<void> => {
    setView((current) => ({ ...current, busy: "discover" }));

    const reply = await homeSettingsPort.discover();

    if (!mounted.current) return;

    if (!reply.ok) {
      setView((current) => ({
        ...current,
        phase: "error",
        detail: reply.detail,
        busy: null,
        failedPath: null,
      }));

      return;
    }

    setView((current) => ({
      ...current,
      phase: "ready",
      discovery: reply.discovery,
      detail: null,
      busy: null,
      failedPath: null,
    }));
  };

  useEffect(() => {
    void load();
  }, []);

  const choose = async (): Promise<void> => {
    setView((current) => ({ ...current, busy: "pick", notice: null }));

    const picked = await homeSettingsPort.pick();

    if (!mounted.current) return;

    if (!picked.ok) {
      setView((current) => ({
        ...current,
        busy: null,
        notice:
          picked.canceled === true
            ? null
            : { tone: "failure", text: reasonSentence(picked.detail, t) },
      }));

      return;
    }

    await load();

    if (!mounted.current) return;

    setView((current) => ({
      ...current,
      notice: { tone: "success", text: t("page.settings.home.chosenNote") },
    }));
  };

  const confirm = async (path: string): Promise<void> => {
    setView((current) => ({
      ...current,
      busy: "confirm",
      pendingPath: path,
      notice: null,
    }));

    const reply = await homeSettingsPort.confirm(path);

    if (!mounted.current) return;

    if (!reply.ok) {
      // A start failure leaves no runtime at the chosen directory. Keeping the
      // path and a retry here is different from a generic notice: the reader
      // can try the same spec again without walking through discovery.
      const failedSpec = reply.reason === "start-failed" ? path : null;

      setView((current) => ({
        ...current,
        ...(failedSpec === null ? {} : { phase: "failed-spec", failedPath: failedSpec }),
        busy: null,
        pendingPath: null,
        detail: reply.detail,
        notice:
          failedSpec === null ? { tone: "failure", text: reasonSentence(reply.detail, t) } : null,
      }));

      return;
    }

    await load();

    if (!mounted.current) return;

    setView((current) => ({
      ...current,
      phase: "ready",
      failedPath: null,
      notice: {
        tone: "success",
        text: t("page.settings.home.success", { home: reply.home }),
      },
    }));
  };

  const disabled = view.busy !== null;

  return (
    <section aria-label={t("page.settings.home.title")}>
      <h2>{t("page.settings.home.title")}</h2>
      <p>{t("page.settings.home.intro")}</p>

      {view.notice !== null ? (
        <p role={view.notice.tone === "failure" ? "alert" : "status"}>{view.notice.text}</p>
      ) : null}

      {view.phase === "failed-spec" && view.failedPath !== null ? (
        <div>
          <p role="alert">{t("page.settings.home.failedSpec")}</p>
          <p>{view.failedPath}</p>
          {view.detail === null ? null : <p>{reasonSentence(view.detail, t)}</p>}
          <Button
            variant="primary"
            disabled={disabled}
            loading={view.busy === "confirm"}
            onClick={() => void confirm(view.failedPath!)}
          >
            {t("page.settings.home.retry")}
          </Button>
          <Button variant="secondary" disabled={disabled} onClick={() => void load()}>
            {t("page.settings.home.checkAgain")}
          </Button>
        </div>
      ) : view.phase === "error" ? (
        <div>
          <p role="alert">{t("page.settings.home.readFailed")}</p>
          {view.detail === null ? null : <p>{reasonSentence(view.detail, t)}</p>}
          <Button variant="secondary" onClick={() => void load()}>
            {t("page.settings.home.retry")}
          </Button>
        </div>
      ) : view.discovery === null ? (
        <p role="status">{t("page.settings.home.reading")}</p>
      ) : (
        <div>
          <h3>{t("page.settings.home.currentLabel")}</h3>
          <p>{view.discovery.current.path}</p>
          <p>{statusSentence(view.discovery.current.status, t)}</p>

          <div>
            <Button
              variant="secondary"
              disabled={disabled}
              loading={view.busy === "pick"}
              onClick={() => void choose()}
            >
              {t("page.settings.home.choose")}
            </Button>
            <Button variant="ghost" disabled={disabled} onClick={() => void load()}>
              {t("page.settings.home.checkAgain")}
            </Button>
          </div>

          {view.busy === "confirm" ? (
            <p role="status">{t("page.settings.home.confirming")}</p>
          ) : null}
          {view.busy === "pick" ? <p role="status">{t("page.settings.home.choosing")}</p> : null}
          {view.busy === "discover" ? <p role="status">{t("page.settings.home.reading")}</p> : null}

          <ul>
            {view.discovery.standard === null ? (
              <li>{t("page.settings.home.noStandard")}</li>
            ) : (
              <Candidate
                view={view.discovery.standard}
                origin={t("page.settings.home.standardLabel")}
                busy={view.busy}
                pendingPath={view.pendingPath}
                onConfirm={(path) => void confirm(path)}
              />
            )}
            {view.discovery.picked === null ? null : (
              <Candidate
                view={view.discovery.picked}
                origin={t("page.settings.home.pickedLabel")}
                busy={view.busy}
                pendingPath={view.pendingPath}
                onConfirm={(path) => void confirm(path)}
              />
            )}
          </ul>
        </div>
      )}
    </section>
  );
}
