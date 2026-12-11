/**
 * The memory page's version panel: one selected commit read back as a file, and
 * the same commit drawn as a diff.
 *
 * ## What the panel is careful not to claim
 *
 * A commit is one fact with several questions a reader can ask of it, and the
 * panel answers each separately: the file as it stood at that sha, the diff of
 * the commit, and -- for the diff -- whether the reader wants the selected file
 * or the whole commit. A failed content read and a failed diff read are two
 * failures with two retries, because retrying one must not discard the other's
 * answer. "The commit did not touch this file" is drawn as its own sentence
 * rather than as an empty diff, because it is a different fact.
 *
 * ## Why the drawings go through the existing content renderers
 *
 * The unified drawing is the answer's own text handed to the content renderer
 * the rest of the product already uses, with the diff grammar it already
 * registers: no second diff markup, no second colour vocabulary. The
 * side-by-side drawing aligns the same lines into two columns of the same
 * renderer. A reader who has learned what a change looks like in a message reads
 * this panel without learning a second format.
 *
 * ## Why the sentences arrive as `copy` as well as `t`
 *
 * The page asks the catalogue for the sentences it owns through `t`. The version
 * panel's own sentences are not in the catalogue yet, so they arrive resolved
 * (see `copy.ts`), and the failure headings still reuse the catalogue's
 * permission and cleared-scope headings, which are facts about the read rather
 * than about this panel.
 */

import type { ReactElement } from "react";

import { Alert, Button, EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import { ensureHighlightStyles } from "../message/markdown/index.js";
import { ensureMessageStyles } from "../message/styles.js";
import { codeFigure } from "../message/markdown/highlight.js";
import type { MemoryFailure } from "./types.js";
import type { MemoryTranslator, MemoryVersionCopy } from "./copy.js";
import { memoryDiffFilesFor, memoryDiffSplitOf, memoryDiffTextOf } from "./diff.js";
import type { MemoryDiffFile } from "./diff.js";
import { memoryFailureDetail, memoryShortSha } from "./memory-state.js";
import { ensureMemoryPageStyles } from "./styles.js";
import type { MemoryVersionController } from "./use-memory-versions.js";
import type { MemoryDiffLayout, MemoryDiffRange } from "./versions.js";

/** Props of {@link MemoryVersionPanel}. */
export interface MemoryVersionPanelProps {
  /** The selection and the two answers about it. */
  readonly controller: MemoryVersionController;
  /** The page's translator, for the sentences the catalogue owns. */
  readonly t: MemoryTranslator;
  /** The version panel's sentences, resolved by the page from its injection. */
  readonly copy: MemoryVersionCopy;
}

/**
 * The heading one failure is drawn under.
 *
 * A permission refusal and a lost scope get their own headings from the
 * catalogue, exactly as the file reader draws them: "the read failed" is the
 * wrong sentence for both.
 *
 * @param failure the failure to describe
 * @param fallback the section's own heading
 * @param t the injected translator
 * @returns the heading
 */
function failureTitle(failure: MemoryFailure, fallback: string, t: MemoryTranslator): string {
  if (failure.kind === "permission-denied") {
    return t("page.memory.permissionDenied");
  }

  if (failure.kind === "scope-mismatch") {
    return t("page.memory.clearedScopeTitle");
  }

  return fallback;
}

/**
 * A plain paragraph standing in for a section that has no list to draw.
 *
 * @param props the test id it is drawn under and its sentence
 * @returns the note
 */
function note(props: { readonly testId: string; readonly text: string }): ReactElement {
  return (
    <p className="hz-memory__working" data-testid={props.testId}>
      {props.text}
    </p>
  );
}

/**
 * One retryable failure block.
 *
 * @param props the test id, heading, engine detail and retry verb
 * @returns the error block
 */
function failureBlock(props: {
  readonly testId: string;
  readonly title: string;
  readonly detail: string;
  readonly onRetry: () => void;
}): ReactElement {
  return (
    <ErrorState
      title={props.title}
      detail={props.detail}
      onRetry={props.onRetry}
      data-testid={props.testId}
    />
  );
}

/**
 * Draw the content of the selected version.
 *
 * The missing and empty arms borrow the file reader's sentences: a version is
 * the same file read at another ref, so the two states mean the same thing they
 * mean there.
 *
 * @param controller the selection
 * @param t the injected translator
 * @param copy the panel's sentences
 * @returns the version body
 */
function versionBody(
  controller: MemoryVersionController,
  t: MemoryTranslator,
  copy: MemoryVersionCopy,
): ReactElement {
  const state = controller.version;

  switch (state.kind) {
    case "idle":
      return <div data-testid="memory-version-idle" />;
    case "loading":
      return (
        <div data-testid="memory-version-loading">
          <Skeleton count={3} />
          <p className="hz-memory__working" role="status">
            {copy.versionLoading}
          </p>
        </div>
      );
    case "missing":
      return (
        <EmptyState
          icon="file"
          title={t("page.memory.fileMissing")}
          data-testid="memory-version-missing"
        />
      );
    case "failed":
      return failureBlock({
        testId: "memory-version-error",
        title: failureTitle(state.failure, t("page.memory.fileFailed"), t),
        detail: memoryFailureDetail(state.failure, t),
        onRetry: controller.reloadVersion,
      });
    case "ready":
      return state.version.content === "" ? (
        note({ testId: "memory-version-empty", text: t("page.memory.fileEmpty") })
      ) : (
        <pre className="hz-memory__version-content" data-testid="memory-version-content">
          {state.version.content}
        </pre>
      );
  }
}

/**
 * Draw one file's two aligned columns.
 *
 * @param file the file section to align
 * @param copy the panel's sentences
 * @param index its position, so the key is stable within the answer
 * @returns the two-column drawing
 */
function splitFile(file: MemoryDiffFile, copy: MemoryVersionCopy, index: number): ReactElement {
  const split = memoryDiffSplitOf(file);

  return (
    <div
      className="hz-memory__diff-file"
      key={`${file.path}:${String(index)}`}
      data-testid="memory-diff-split-file"
    >
      {file.path === "" ? null : <p className="hz-memory__diff-path">{file.path}</p>}
      <div className="hz-memory__diff-split" data-testid="memory-diff-split">
        {codeFigure(split.before.join("\n"), "diff", "memory-diff-before", copy.diffBefore)}
        {codeFigure(split.after.join("\n"), "diff", "memory-diff-after", copy.diffAfter)}
      </div>
    </div>
  );
}

/**
 * Draw the selected commit's diff in the chosen layout and range.
 *
 * @param controller the selection and the drawing choices
 * @param t the injected translator
 * @param copy the panel's sentences
 * @returns the diff body
 */
function diffBody(
  controller: MemoryVersionController,
  t: MemoryTranslator,
  copy: MemoryVersionCopy,
): ReactElement {
  const state = controller.diff;

  if (state.kind === "failed") {
    return failureBlock({
      testId: "memory-diff-error",
      title: failureTitle(state.failure, copy.diffFailed, t),
      detail: memoryFailureDetail(state.failure, t),
      onRetry: controller.reloadDiff,
    });
  }

  if (state.kind === "loading") {
    return (
      <div data-testid="memory-diff-loading">
        <Skeleton count={4} />
        <p className="hz-memory__working" role="status">
          {copy.diffLoading}
        </p>
      </div>
    );
  }

  if (state.kind === "empty") {
    return note({
      testId: "memory-diff-empty",
      text: controller.range === "file" ? copy.diffEmptyFile : copy.diffEmptyCommit,
    });
  }

  if (state.kind !== "ready") {
    return <div data-testid="memory-diff-idle" />;
  }

  const files = memoryDiffFilesFor(
    state.files,
    controller.range === "file" ? controller.path : null,
  );

  if (controller.layout === "split") {
    return files.length === 0 ? (
      note({ testId: "memory-diff-empty", text: copy.diffUnnamedFile })
    ) : (
      <div data-testid="memory-diff-split-body">
        {files.map((file, index) => splitFile(file, copy, index))}
      </div>
    );
  }

  // The unified drawing takes whole sections so the markers, the file headers
  // and the hunk headers stay exactly as the answer wrote them. When the text
  // carries no section this panel can read, the whole-commit range still draws
  // the answer unchanged rather than reporting the commit as empty.
  const text =
    files.length > 0 ? memoryDiffTextOf(files) : controller.range === "commit" ? state.text : "";

  if (text !== "") return codeFigure(text, "diff", "memory-diff-unified", "");

  return note({
    testId: "memory-diff-empty",
    text: controller.range === "file" ? copy.diffUnnamedFile : copy.diffEmptyCommit,
  });
}

/**
 * Draw one labelled pair of drawing controls.
 *
 * @param props the group label, the offerings and the chosen one
 * @returns the control row
 */
function choiceRow<T extends string>(props: {
  readonly label: string;
  readonly testPrefix: string;
  readonly choices: readonly { readonly value: T; readonly label: string }[];
  readonly chosen: T;
  readonly onChange: (value: T) => void;
}): ReactElement {
  return (
    <div className="hz-memory__version-choice" role="group" aria-label={props.label}>
      {props.choices.map((choice) => (
        <Button
          key={choice.value}
          size="sm"
          variant={props.chosen === choice.value ? "secondary" : "ghost"}
          aria-pressed={props.chosen === choice.value}
          onClick={() => {
            props.onChange(choice.value);
          }}
          data-testid={`${props.testPrefix}-${choice.value}`}
        >
          {choice.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * Draw the version panel for the selected commit.
 *
 * Nothing is drawn before a commit is selected: the page promises a version view
 * only once a reader asked for one.
 *
 * @param props the controller and the injected copy
 * @returns the panel, or `null` before any selection
 */
export function MemoryVersionPanel({
  controller,
  t,
  copy,
}: MemoryVersionPanelProps): ReactElement | null {
  ensureMemoryPageStyles();
  ensureHighlightStyles();
  ensureMessageStyles();

  if (controller.selected === null) return null;

  const layouts: readonly { readonly value: MemoryDiffLayout; readonly label: string }[] = [
    { value: "unified", label: copy.diffUnified },
    { value: "split", label: copy.diffSplit },
  ];
  const ranges: readonly { readonly value: MemoryDiffRange; readonly label: string }[] = [
    { value: "file", label: copy.diffRangeFile },
    { value: "commit", label: copy.diffRangeCommit },
  ];

  return (
    <section
      className="hz-memory__version"
      aria-label={copy.versionTitle}
      data-testid="memory-version"
    >
      <header className="hz-memory__version-head">
        <h4 className="hz-memory__section-title">{copy.versionTitle}</h4>
        <p className="hz-memory__version-ref">
          {t("page.memory.committedLabel")}
          <code className="hz-memory__commit-sha" data-testid="memory-version-ref">
            {memoryShortSha(controller.selected)}
          </code>
        </p>
      </header>
      {versionBody(controller, t, copy)}
      <section className="hz-memory__diff" aria-label={copy.diffTitle} data-testid="memory-diff">
        <header className="hz-memory__diff-head">
          <h4 className="hz-memory__section-title">{copy.diffTitle}</h4>
          {choiceRow({
            label: copy.diffLayoutLabel,
            testPrefix: "memory-diff-layout",
            choices: layouts,
            chosen: controller.layout,
            onChange: controller.setLayout,
          })}
          {choiceRow({
            label: copy.diffRangeLabel,
            testPrefix: "memory-diff-range",
            choices: ranges,
            chosen: controller.range,
            onChange: controller.setRange,
          })}
        </header>
        {diffBody(controller, t, copy)}
      </section>
    </section>
  );
}
