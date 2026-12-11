/**
 * The shared topic page body: the three list shapes, one preview, and the marker
 * form.
 *
 * ## What this page owns, and what it does not
 *
 * It owns layout and honesty: which of the four list states is drawn, that the
 * two numbering series are labelled differently, that an agent-wide reading
 * carries its limitations, and that a form or a preview exists only when the host
 * supplied the action behind it. It owns no request. Every read and write arrives
 * as a state prop and leaves through a callback, so the same body runs in a shell
 * that owns a socket and in a test that owns two functions.
 *
 * ## Why the page has no title of its own
 *
 * A host that registers this body has a tab or a panel header that already names
 * the page; a heading here would print the same words twice and leave a
 * screen-reader user with two page titles. The page starts at its own toolbar.
 *
 * ## Why one scroll policy
 *
 * `PageSurface` is given `scroll="surface"`, so the surface's body is the only
 * element that scrolls. Nothing in this module or its stylesheet declares an
 * `overflow`, which is what keeps a long marker list and a long preview on one
 * axis instead of two nested scrollbars.
 *
 * ## The four list states, and the one that is not a list
 *
 * Loading is a skeleton of the real row shape. Idle says no conversation is open
 * rather than pretending the conversation has no topics. A failure quotes the
 * host's sentence, and a refusal is labelled as the engine's refusal -- the two are
 * different facts and a single "error" heading would hide which one happened.
 * Ready is handed to the list view, which knows what an empty shape of its own
 * kind means.
 */

import type { ReactElement } from "react";

import { Alert, Button, EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import { PageSurface } from "../PageSurface.js";
import { DEFAULT_TOPIC_TRANSLATOR } from "./copy.js";
import { modeHintKey, modeLabelKey } from "./labels.js";
import { TopicListView } from "./list-view.js";
import { TopicMarkForm } from "./mark-form.js";
import { ensureTopicPageStyles } from "./page-styles.js";
import { TopicShowPanel } from "./show-panel.js";
import {
  TOPIC_LIST_MODES,
  type TopicJumpControls,
  type TopicListMode,
  type TopicListState,
  type TopicMarkControls,
  type TopicPageBodyProps,
  type TopicShowControls,
  type TopicTranslator,
} from "./types.js";

/** Props of the toolbar's shape switch. */
interface ModeSwitchProps {
  readonly mode: TopicListMode;
  readonly onSelect: (mode: TopicListMode) => void;
  readonly t: TopicTranslator;
}

/**
 * The three-shape switch.
 *
 * A pressed-state button set rather than tabs: the shapes are filters over one
 * page, and a `tablist` would promise a panel per tab that this body does not
 * create. `aria-pressed` is what tells a screen reader which shape is drawn.
 *
 * @param props the current shape, the selection action and the translator
 * @returns the switch and the hint that explains its numbering
 */
function ModeSwitch({ mode, onSelect, t }: ModeSwitchProps): ReactElement {
  return (
    <div className="hz-topic-modes">
      <div className="hz-topic-modes" role="group" aria-label={t("page.topic.modeLabel")}>
        {TOPIC_LIST_MODES.map((shape) => (
          <Button
            key={shape}
            variant={shape === mode ? "primary" : "secondary"}
            size="sm"
            aria-pressed={shape === mode}
            onClick={() => onSelect(shape)}
            data-testid={`topic-mode-${shape}`}
          >
            {t(modeLabelKey(shape))}
          </Button>
        ))}
      </div>
      <p className="hz-topic-modes__hint">{t(modeHintKey(mode))}</p>
    </div>
  );
}

/** Props of the list-state body. */
interface ListBodyProps {
  readonly state: TopicListState;
  readonly onRetry?: () => void;
  readonly show?: TopicShowControls;
  readonly jump?: TopicJumpControls;
  readonly t: TopicTranslator;
}

/**
 * Draw the list state.
 *
 * @param props the state, the optional retry and preview actions and the translator
 * @returns the state block, or the ready list
 */
function ListBody({ state, onRetry, show, jump, t }: ListBodyProps): ReactElement {
  switch (state.kind) {
    case "idle":
      return (
        <EmptyState
          data-testid="topic-idle"
          icon="file"
          title={t("page.topic.idleTitle")}
          description={t("page.topic.idleDescription")}
        />
      );
    case "loading":
      return (
        <div className="hz-topic-section" data-testid="topic-loading">
          <Skeleton count={3} />
        </div>
      );
    case "failure":
      return (
        <ErrorState
          data-testid="topic-error"
          title={
            state.failure.kind === "refused"
              ? t("page.topic.refusedTitle")
              : t("page.topic.errorTitle")
          }
          detail={state.failure.message}
          {...(onRetry === undefined ? {} : { onRetry })}
        />
      );
    case "ready": {
      const onPreview = show?.open;

      return (
        <TopicListView
          reading={state.reading}
          t={t}
          {...(onPreview === undefined ? {} : { onPreview })}
          {...(jump === undefined ? {} : { jump })}
        />
      );
    }
  }
}

/**
 * What the last jump came to.
 *
 * A jump moves the reader to another page, so this note is what they see when
 * they come back: which topic they went to, and -- when the anchor was not
 * available -- that the engine's boundary was used instead. A target the
 * conversation no longer holds is drawn with the host's own sentence, because
 * "deleted", "compacted away" and "not in that conversation" are different facts
 * and a blank page states none of them.
 *
 * @param props the host's jump plumbing and the translator
 * @returns the notice, or `null` when nothing was asked for
 */
function JumpNotice({
  jump,
  t,
}: {
  readonly jump: TopicJumpControls;
  readonly t: TopicTranslator;
}): ReactElement | null {
  switch (jump.state.kind) {
    case "idle":
      return null;
    case "pending":
      return (
        <p className="hz-topic-jump" role="status" data-testid="topic-jump-notice">
          {t("page.topic.jump.pending")}
        </p>
      );
    case "landed":
      return jump.state.landing === "boundary" ? (
        <Alert tone="info" data-testid="topic-jump-notice">
          {t("page.topic.jump.boundary")}
        </Alert>
      ) : (
        <p className="hz-topic-jump" role="status" data-testid="topic-jump-notice">
          {t("page.topic.jump.landed")}
        </p>
      );
    case "unavailable":
      return (
        <Alert
          tone="warning"
          title={t("page.topic.jump.unavailableTitle")}
          data-testid="topic-jump-notice"
        >
          {jump.state.reason === "" ? t("page.topic.jump.unavailableFallback") : jump.state.reason}
        </Alert>
      );
    case "failed":
      return (
        <Alert
          tone="danger"
          title={t("page.topic.jump.failedTitle")}
          data-testid="topic-jump-notice"
        >
          {jump.state.message}
        </Alert>
      );
  }
}

/** Props of the write section. */
interface WriteSectionProps {
  readonly mark?: TopicMarkControls;
  readonly readOnly: boolean;
  readonly readOnlyReason?: string;
  readonly t: TopicTranslator;
}

/**
 * Draw the write side: read-only notice, unwired notice, or the form.
 *
 * A conversation the host marked read-only draws no form at all -- not a disabled
 * one. A host with no write action draws the same kind of notice, because both
 * cases have the same truth: this surface cannot write here.
 *
 * @param props the host's write control, the read-only flags and the translator
 * @returns the write section
 */
function WriteSection({ mark, readOnly, readOnlyReason, t }: WriteSectionProps): ReactElement {
  if (readOnly) {
    return (
      <Alert tone="info" title={t("page.topic.mark.readOnly")} data-testid="topic-mark-readonly">
        {readOnlyReason}
      </Alert>
    );
  }

  if (mark === undefined) {
    return (
      <Alert
        tone="info"
        title={t("page.topic.mark.unavailable")}
        data-testid="topic-mark-unavailable"
      />
    );
  }

  return <TopicMarkForm state={mark.state} submit={mark.submit} t={t} />;
}

/**
 * Render the shared topic page body.
 *
 * @param props the injected reading, the host's actions and the translator
 * @returns the page
 */
export function TopicPageBody(props: TopicPageBodyProps): ReactElement {
  ensureTopicPageStyles();

  const t = props.t ?? DEFAULT_TOPIC_TRANSLATOR;
  const onRetry = props.onRetryList;

  return (
    <PageSurface
      scroll="surface"
      toolbar={
        <div className="hz-topic-modes">
          <ModeSwitch mode={props.mode} onSelect={props.onSelectMode} t={t} />
          {onRetry === undefined ? null : (
            <Button
              variant="secondary"
              size="sm"
              iconLeft="refresh"
              onClick={onRetry}
              data-testid="topic-retry"
            >
              {t("page.topic.retry")}
            </Button>
          )}
        </div>
      }
    >
      <div className="hz-topic-page" data-testid="topic-page">
        <ListBody
          state={props.list}
          {...(onRetry === undefined ? {} : { onRetry })}
          {...(props.show === undefined ? {} : { show: props.show })}
          {...(props.jump === undefined ? {} : { jump: props.jump })}
          t={t}
        />
        {props.jump === undefined ? null : <JumpNotice jump={props.jump} t={t} />}
        {props.show === undefined ? null : (
          <TopicShowPanel
            state={props.show.state}
            {...(props.show.close === undefined ? {} : { close: props.show.close })}
            {...(props.show.exportText === undefined ? {} : { exportText: props.show.exportText })}
            t={t}
          />
        )}
        <WriteSection
          {...(props.mark === undefined ? {} : { mark: props.mark })}
          readOnly={props.readOnly === true}
          {...(props.readOnlyReason === undefined ? {} : { readOnlyReason: props.readOnlyReason })}
          t={t}
        />
      </div>
    </PageSurface>
  );
}
