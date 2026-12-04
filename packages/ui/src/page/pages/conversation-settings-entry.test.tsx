// @vitest-environment jsdom
/**
 * What a conversation's settings commands do when the settings page is a sibling.
 *
 * The settings page is another tab, so its provider is not above the
 * conversation page in either shell, and a page that could only answer these
 * commands through that provider drew them as not wired while the host had a
 * route all along. These cases drive the real page hook and the real command book
 * with the host's route on the transport and no settings provider anywhere: the
 * entry has to open the settings page at the section it names, and `/cd` has to
 * use the settings page's own working-directory write.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import type {
  ConversationCommandTransport,
  ConversationSettingsRoute,
} from "../conversation-transport.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type {
  SessionCwdWriteRequest,
  SessionReading,
  SettingsMainActions,
} from "../settings/index.js";
import { settingsLocationFromParams, type SettingsPageParams } from "../settings/settings-page.js";
import type { SendOutcome } from "../use-composer.js";

import { ConversationCommandFeedback } from "./conversation-command-feedback.js";
import { useConversationLive, type ConversationLiveOptions } from "./conversation-live.js";

/** The pair the page shows and the route names. */
const SCOPE = { agentId: "agent-1", conversationId: "conv-1" };

/** A live store with no turn in flight. */
function idleFeed(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

/** The hook with the two bits of chrome the page puts around its box. */
function Harness({ options }: { readonly options: ConversationLiveOptions }): ReactElement {
  const live = useConversationLive(options, []);

  return (
    <>
      <ConversationCommandFeedback live={live} />
      <Composer
        value={live.draft}
        onChange={live.setDraft}
        onSend={live.submit}
        onStop={live.composer.stop}
        state={live.composer.state}
        locked={live.locked}
      />
    </>
  );
}

/** The reading a working-directory write answers with. */
function reading(request: SessionCwdWriteRequest): SessionReading {
  return {
    scope: request.scope,
    generation: request.generation,
    cwd: request.cwd,
    cwdRevision: 4,
    rules: { state: "none" },
    permissionMode: null,
    toolsets: { state: "absent" },
    toolsetPreference: null,
  };
}

/** A transport that answers nothing on its own, so only the route is under test. */
function routeOnly(settings: ConversationSettingsRoute): ConversationCommandTransport {
  return {
    scopeKey: "current-engine",
    supports: () => false,
    run: async () => ({ kind: "unknown" }),
    settings,
  };
}

/** What one mounted box offers the cases below. */
interface Mounted {
  /** Every message handed to the transport, in order. */
  readonly sent: string[];
  /** The settings page opens this page asked for, in order. */
  readonly opened: Array<{ readonly pageId: string; readonly params?: Record<string, unknown> }>;
  readonly writeCwd: ReturnType<typeof vi.fn>;
  readonly share: DraftShare;
}

/**
 * Mount the live half with the box already holding one line.
 *
 * @param initialText what the reader has typed
 * @param settings the route the host's transport carries, when a case has one
 * @param withWrite whether that route also carries the settings page's `cd` write
 * @param answer what the write answers with
 * @returns the logs the assertions read
 */
function mountLive(
  initialText: string,
  settings: ConversationSettingsRoute | undefined,
  withWrite = true,
  answer: SettingsMainActions["writeCwd"] = async (request) => ({
    ok: true,
    value: reading(request),
  }),
): Mounted {
  const sent: string[] = [];
  const opened: Array<{ readonly pageId: string; readonly params?: Record<string, unknown> }> = [];
  const write = vi.fn(answer);
  const share = createDraftShare();

  share.set("conv-1", initialText);

  const route: ConversationSettingsRoute | undefined =
    settings === undefined
      ? undefined
      : {
          ...settings,
          ...(withWrite ? { writeCwd: write } : {}),
        };

  const options: ConversationLiveOptions = {
    conversationId: "conv-1",
    agentId: SCOPE.agentId,
    send: (text: string) => {
      sent.push(text);

      return Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: (): void => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    drafts: share,
    openPage: (pageId, params) => {
      opened.push({ pageId, ...(params === undefined ? {} : { params }) });
    },
    ...(route === undefined ? {} : { commands: routeOnly(route) }),
  };

  render(
    <LocaleProvider locale="zh-CN">
      <LiveFeedProvider value={idleFeed()}>
        <Harness options={options} />
      </LiveFeedProvider>
    </LocaleProvider>,
  );

  return { sent, opened, writeCwd: write, share };
}

/** Press the box's send button the way the reader does. */
async function send(): Promise<void> {
  await act(async () => {
    screen.getByTestId("composer-send").click();
  });
}

/** The route a host states when all three sections are reachable. */
function hostRoute(overrides: Partial<ConversationSettingsRoute> = {}): ConversationSettingsRoute {
  return {
    scope: SCOPE,
    generation: 12,
    sections: { secrets: true, experiments: true, compaction: true },
    ...overrides,
  };
}

describe("settings commands from the conversation line", () => {
  it.each([
    ["/config secret", "secrets"],
    ["/config experiments", "experiments"],
    ["/compact config", "compaction"],
  ])("opens the settings page at the section %s names", async (line, section) => {
    const mounted = mountLive(line, hostRoute());

    await send();

    expect(mounted.opened).toHaveLength(1);
    const [opened] = mounted.opened;

    expect(opened?.pageId).toBe("settings");
    expect(opened?.params?.["section"]).toBe(section);
    // The token names the entry, so a later entry to the same route lands again.
    const token = opened?.params?.["request"];
    expect(typeof token).toBe("string");
    expect(JSON.parse(String(token))).toHaveLength(2);
    // The projection the settings page performs reads the same section back: the
    // command names a route the page actually draws, not a word of its own.
    const params = (opened?.params ?? {}) as Partial<SettingsPageParams>;
    expect(settingsLocationFromParams(params)).toMatchObject({
      kind: "located",
      location: { section },
    });
    expect(mounted.sent).toEqual([]);
  });

  it("keeps the line as typed when no route states the section", async () => {
    const mounted = mountLive(
      "/config secret",
      hostRoute({ sections: { secrets: false, experiments: true, compaction: true } }),
    );

    await send();

    expect(mounted.opened).toEqual([]);
    expect(mounted.sent).toEqual([]);
    expect(mounted.share.get("conv-1")).toBe("/config secret");
  });

  it("refuses a route that names another conversation", async () => {
    const mounted = mountLive(
      "/config secret",
      hostRoute({ scope: { agentId: "agent-1", conversationId: "conv-2" } }),
    );

    await send();

    expect(mounted.opened).toEqual([]);
    expect(mounted.sent).toEqual([]);
  });

  it("writes the working directory through the settings route and then focuses it", async () => {
    const mounted = mountLive("/cd C:/working dir", hostRoute());

    await send();

    expect(mounted.writeCwd).toHaveBeenCalledExactlyOnceWith({
      scope: SCOPE,
      generation: 12,
      cwd: "C:/working dir",
    });
    expect(mounted.sent).toEqual([]);
    expect(mounted.opened).toHaveLength(1);

    const [opened] = mounted.opened;

    expect(opened?.pageId).toBe("settings");
    expect(opened?.params?.["section"]).toBe("execution");
    expect(opened?.params?.["field"]).toBe("cwd");
  });

  it("offers no /cd when the route has no write", async () => {
    const mounted = mountLive("/cd C:/working dir", hostRoute(), false);

    await send();

    expect(mounted.writeCwd).not.toHaveBeenCalled();
    expect(mounted.opened).toEqual([]);
  });
});
