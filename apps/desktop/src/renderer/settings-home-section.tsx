/**
 * The engine-home section of the desktop settings page.
 *
 * Why this is a section and not a page
 *   The shared settings page owns the surface and its single scroll region. The
 *   host injects this node through the page's `extraSection` slot, so the home
 *   picker scrolls with the delivered settings instead of sitting in a second
 *   scroller beside them.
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
import { Button } from "@haruyuki/ui";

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

/** The section's wording, local until the catalogue owns home-settings keys. */
const COPY = {
  section: "Engine home",
  intro:
    "The engine keeps your sessions, agents and credentials in one directory. Choosing another folder only checks it; the engine restarts there after you confirm.",
  current: "In use now",
  standard: "Terminal home",
  picked: "Chosen folder",
  apply: "Use this home",
  choose: "Choose another folder",
  checkAgain: "Check again",
  reading: "Reading the current home...",
  choosing: "Waiting for the folder chooser...",
  confirming: "Restarting the engine with this home...",
  readFailed: "The engine home could not be read.",
  noStandard: "No terminal home was found at the standard location.",
  currentNote: "This is the home in use.",
  notAdoptable: "This folder cannot be used. Choose another one.",
  chosenNote: "Checked but not active until you confirm.",
  success: "The engine restarted with this home.",
  failedSpec: "The engine could not start with this home.",
  retry: "Retry",
} as const;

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
function statusSentence(status: HomeDiscovery["current"]["status"]): string {
  switch (status) {
    case "ready":
      return "Ready to use";
    case "missing":
      return "This folder does not exist yet";
    case "not-directory":
      return "This path is not a directory";
    case "unreadable":
      return "This folder cannot be read or written";
    case "unrecognised":
      return "This folder holds no engine data";
    case "occupied":
      return "Another engine is using this folder";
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
  const candidate = props.view;
  const confirming = props.busy === "confirm" && props.pendingPath === candidate.path;

  return (
    <li>
      <p>
        <strong>{props.origin}</strong>
      </p>
      <p>{candidate.path}</p>
      <p>{statusSentence(candidate.status)}</p>
      {candidate.isCurrent ? <p>{COPY.currentNote}</p> : null}
      {candidate.adoptable ? (
        <Button
          variant="primary"
          disabled={props.busy !== null}
          loading={confirming}
          onClick={() => props.onConfirm(candidate.path)}
        >
          {COPY.apply}
        </Button>
      ) : candidate.isCurrent ? null : (
        <p>{COPY.notAdoptable}</p>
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
        notice: picked.canceled ? null : { tone: "failure", text: picked.detail },
      }));

      return;
    }

    await load();

    if (!mounted.current) return;

    setView((current) => ({
      ...current,
      notice: { tone: "success", text: COPY.chosenNote },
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
        notice: failedSpec === null ? { tone: "failure", text: reply.detail } : null,
      }));

      return;
    }

    await load();

    if (!mounted.current) return;

    setView((current) => ({
      ...current,
      phase: "ready",
      failedPath: null,
      notice: { tone: "success", text: `${COPY.success} ${reply.home}` },
    }));
  };

  const disabled = view.busy !== null;

  return (
    <section aria-label={COPY.section}>
      <h2>{COPY.section}</h2>
      <p>{COPY.intro}</p>

      {view.notice !== null ? (
        <p role={view.notice.tone === "failure" ? "alert" : "status"}>{view.notice.text}</p>
      ) : null}

      {view.phase === "failed-spec" && view.failedPath !== null ? (
        <div>
          <p role="alert">{COPY.failedSpec}</p>
          <p>{view.failedPath}</p>
          {view.detail === null ? null : <p>{view.detail}</p>}
          <Button
            variant="primary"
            disabled={disabled}
            loading={view.busy === "confirm"}
            onClick={() => void confirm(view.failedPath!)}
          >
            {COPY.retry}
          </Button>
          <Button variant="secondary" disabled={disabled} onClick={() => void load()}>
            {COPY.checkAgain}
          </Button>
        </div>
      ) : view.phase === "error" ? (
        <div>
          <p role="alert">{COPY.readFailed}</p>
          {view.detail === null ? null : <p>{view.detail}</p>}
          <Button variant="secondary" onClick={() => void load()}>
            {COPY.retry}
          </Button>
        </div>
      ) : view.discovery === null ? (
        <p role="status">{COPY.reading}</p>
      ) : (
        <div>
          <h3>{COPY.current}</h3>
          <p>{view.discovery.current.path}</p>
          <p>{statusSentence(view.discovery.current.status)}</p>

          <div>
            <Button
              variant="secondary"
              disabled={disabled}
              loading={view.busy === "pick"}
              onClick={() => void choose()}
            >
              {COPY.choose}
            </Button>
            <Button variant="ghost" disabled={disabled} onClick={() => void load()}>
              {COPY.checkAgain}
            </Button>
          </div>

          {view.busy === "confirm" ? <p role="status">{COPY.confirming}</p> : null}
          {view.busy === "pick" ? <p role="status">{COPY.choosing}</p> : null}
          {view.busy === "discover" ? <p role="status">{COPY.reading}</p> : null}

          <ul>
            {view.discovery.standard === null ? (
              <li>{COPY.noStandard}</li>
            ) : (
              <Candidate
                view={view.discovery.standard}
                origin={COPY.standard}
                busy={view.busy}
                pendingPath={view.pendingPath}
                onConfirm={(path) => void confirm(path)}
              />
            )}
            {view.discovery.picked === null ? null : (
              <Candidate
                view={view.discovery.picked}
                origin={COPY.picked}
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
