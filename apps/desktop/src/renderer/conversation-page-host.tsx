/**
 * The conversation page's desktop half: placement and scroll memory.
 *
 * Why a host wrapper rather than an edit to the shared page
 *   The conversation body is mounted by both shells: the dock on the desktop and
 *   the editor panel in VS Code. The body itself is the same for both, so this
 *   module adds only what the desktop frame needs: the dock's placement, the one
 *   reading position the shared page deliberately does not own, and the host's
 *   one-shot reveal of a message a search result named. The wrapper
 *   mounts the shared component directly -- there is no presentation prop left to
 *   set, because there is no second drawing to select.
 *
 * Why the props are cast
 *   The frame registry's component type is the open-record page contract, while
 *   the shared page declares its own params and host extras. The cast states the
 *   seam once, the same way the settings and context hosts state it, instead of
 *   widening the shared page's signed props.
 */

import {
  useEffect,
  useRef,
  type ComponentProps,
  type ComponentType,
  type ReactElement,
} from "react";

import {
  conversationPage as sharedConversationPage,
  ReminderPreferenceProvider,
  type DockPageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import {
  runtimeConversationIdentity,
  runtimeDraftHome,
  consumeTransientConversationParams,
} from "./stores.js";
import { ConversationMessageReveal } from "./open-at-message.js";
import {
  useConversationReminders,
  useReminderPreference,
} from "./conversation-reminders-reading.js";
import { useConversationWorkflowRuns, type WorkflowRunsReading } from "./workflow-runs-reading.js";
import type { WorkspaceConversationPair } from "./workspace-agent-layout.js";
import {
  recallScroll,
  rememberScroll,
  restoreScroll,
  scrollMemoryKey,
} from "./workspace-scroll-memory.js";

/** The page's own scroll container, marked by the shared page. */
const SCROLLER_SELECTOR = '[data-testid="conversation-scroller"]';

/** The props the shared conversation page is declared with. */
type SharedPageProps = ComponentProps<typeof sharedConversationPage.component>;

/**
 * The page's props plus the host extras this wrapper hands it.
 *
 * The definition erases the page's declared extras (`workflowRuns` and the other
 * host-supplied readings) to the frame's open-record contract, and the package
 * publishes no type for them. The wrapper already states one seam between the two
 * contracts; this names the one prop it contributes to it, so the rest of the file
 * stays typed.
 */
type SharedPageWithWorkflowProps = SharedPageProps & {
  readonly workflowRuns?: WorkflowRunsReading | null;
  readonly workflowRunsFailure?: string | null;
  /**
   * The reminders of the newest turn that carried any, when the reader's stored
   * display preference said on.
   *
   * Structural rather than imported from the shared page's own prop type: the
   * reading the wrapper hands over is its own, and the page's prop is checked at
   * this call. Absent means the preference is off or no turn carried a reminder.
   */
  readonly reminders?: readonly { readonly text: string }[];
};

/**
 * The shared page component, mounted as-is.
 *
 * A module-level binding rather than one rebuilt per render: a component identity
 * that changed on every render would remount the page, and with it the scroller
 * whose position this host exists to keep.
 */
const SharedConversationPage =
  sharedConversationPage.component as unknown as ComponentType<SharedPageWithWorkflowProps>;

/**
 * The conversation this page instance shows.
 *
 * The document stamps a pair onto every conversation tab before the frame builds
 * it, so the params normally name the pair. A page mounted outside that path
 * falls back to the runtime's pair, which is what a window-following tab would
 * have been stamped with anyway.
 *
 * @param props the frame's page props
 * @returns the pair, or null when this page names no conversation yet
 */
function conversationPairOf(props: PageProps): WorkspaceConversationPair | null {
  const params = props.params;
  const paramsConversationId = params["conversationId"];
  const paramsAgentId = params["agentId"];
  const fallback = runtimeConversationIdentity ?? null;
  const conversationId =
    typeof paramsConversationId === "string" && paramsConversationId !== ""
      ? paramsConversationId
      : (fallback?.conversationId ?? null);
  const agentId =
    typeof paramsAgentId === "string" && paramsAgentId !== ""
      ? paramsAgentId
      : (fallback?.agentId ?? null);

  return conversationId === null || agentId === null ? null : { agentId, conversationId };
}

/**
 * Render one conversation page in the desktop dock.
 *
 * The wrapper exists for one reading position. The layout restores the tabs and
 * their splits when the workspace moves between agents, but the scroll offset
 * lives in the mounted scroller, so this host remembers it per home/agent/
 * conversation and puts it back after the remount. A capture listener rather
 * than a page change keeps the shared page free of a desktop-only seam.
 *
 * @param props the frame's page props
 * @returns the shared page, inside its scroll-memory host
 */
function DesktopConversationPage(props: PageProps): ReactElement {
  // The frame's contract is the open-record shape; the shared page names its own
  // params. The cast is the seam between the two, not a widening of the page's
  // own type.
  const shared = props as unknown as SharedPageProps;
  const host = useRef<HTMLDivElement | null>(null);
  const pair = conversationPairOf(props);
  const memoryKey = pair === null ? null : scrollMemoryKey(runtimeDraftHome?.home ?? null, pair);
  const request = props.params["compaction"];

  // The workflow strip's reading for this pane. The reading is stamped by the
  // main process with the pair it read for, and the shared section drops one that
  // does not name the conversation on screen, so a pane that moved cannot draw
  // its predecessor's runs. A pair the page names none of draws nothing. A failed
  // read travels as its stated sentence, never as an empty list.
  const workflow = useConversationWorkflowRuns(pair, props.instanceId);

  // The reminder blocks for this pane. The reading is made for this pair and is
  // dropped when the pair moves, so a pane that shifted cannot draw the previous
  // conversation's context. It is absent unless the reader's stored preference is
  // on, which is also when the text is fetched at all.
  const reminders = useConversationReminders(pair);

  // The switch that decides whether those blocks are drawn at all. It is handed
  // over even while the preference is off and no block exists, because it is the
  // only way back from the default.
  const reminderPreference = useReminderPreference();

  // The page's own effect answers a host request from its params (a preview the
  // context page asked for). The request is one-shot: once this page has run its
  // effect with it, the live document must stop carrying it, or a remount, an
  // agent switch or a restored layout would ask the engine again. The effect runs
  // after the page's own -- a child's effects precede its parent's -- so the
  // request has been answered by the time it is dropped here.
  useEffect(() => {
    if (request !== "preview" || pair === null) return;

    consumeTransientConversationParams();
  }, [request, pair]);

  useEffect(() => {
    const node = host.current;

    if (node === null || memoryKey === null) return;

    const onScroll = (event: Event): void => {
      const target = event.target;

      if (!(target instanceof HTMLElement)) return;
      if (target.getAttribute("data-testid") !== "conversation-scroller") return;

      rememberScroll(memoryKey, target.scrollTop);
    };

    node.addEventListener("scroll", onScroll, true);

    return () => node.removeEventListener("scroll", onScroll, true);
  }, [memoryKey]);

  useEffect(() => {
    if (memoryKey === null) return;

    const saved = recallScroll(memoryKey);

    if (saved === null) return;

    return restoreScroll(
      () => host.current?.querySelector<HTMLElement>(SCROLLER_SELECTOR) ?? null,
      saved,
    );
  }, [memoryKey]);

  return (
    <div ref={host} style={{ display: "contents" }}>
      {/* A search hit's one-shot reveal: it reads the pane's own feed and marks
          the message, and it never inserts blocks or changes the page's state. */}
      {pair === null ? null : (
        <ConversationMessageReveal
          instanceId={props.instanceId}
          agentId={pair.agentId}
          conversationId={pair.conversationId}
          root={host}
        />
      )}
      {/* The switch reaches the page through the provider rather than a prop:
          the page draws it in its footer, and every layer between here and there
          would only be forwarding a value it never reads. */}
      <ReminderPreferenceProvider value={reminderPreference}>
        <SharedConversationPage
          {...shared}
          workflowRuns={workflow.reading}
          workflowRunsFailure={workflow.failure}
          {...(reminders === undefined ? {} : { reminders })}
        />
      </ReminderPreferenceProvider>
    </div>
  );
}

/**
 * Registration for the shared conversation page in the desktop dock.
 *
 * The id, title, icon, instance rule and multiplicity are the shared
 * definition's: they are the page's identity, and a desktop copy that restated
 * them would be a second definition. Only the placement and the reading
 * position are this host's to state.
 */
export const desktopConversationPage: DockPageDefinition = {
  ...sharedConversationPage,
  component: DesktopConversationPage,
  // The shared page's key is typed against its own params, while the frame
  // registry reads the open record. The behaviour is unchanged; the cast keeps
  // the signed params out of the registry's type. The shared definition declares
  // the key, so the `undefined` arm of the optional property is not reachable
  // here and `NonNullable` states that rather than leaving it in the cast.
  instanceKey: sharedConversationPage.instanceKey as unknown as NonNullable<
    DockPageDefinition["instanceKey"]
  >,
  zone: "main",
  minWidth: 480,
};
