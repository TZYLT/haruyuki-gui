/**
 * The render-math display preference: whether a Markdown answer's formulas are
 * typeset, and the one control that changes it.
 *
 * ## Why a context and not a prop
 *
 * The value is read by the Markdown leaf, which sits below the block list, the
 * reading layout and the conversation page. A prop would have to be accepted and
 * forwarded by every component on that path, including the ones that render lists
 * and do not know what a formula is; the display preference is a page-wide fact,
 * the same kind of fact as the theme and the density, and those travel through a
 * context for the same reason. The host owns readback and failure handling, so a
 * page only asks.
 *
 * ## Why the default is on
 *
 * A block whose text is Markdown is a promise that its text is Markdown (see the
 * block contract). Drawing `$x^2$` as characters is the deviation from that
 * promise, not the baseline: a reader who writes a formula expects it typeset.
 * The switch exists for a reader who does not want a parser interpreting their
 * prose, and it is stored by the host. This module also states the default so the
 * host and the page cannot disagree about what "nothing chosen yet" paints.
 *
 * ## Why an absent reading draws no control
 *
 * A host with no preference store, or one whose channel is unavailable, passes
 * `undefined`; the page then draws the default behaviour and no switch. An inert
 * switch would claim a setting exists and do nothing when used, which this
 * repository treats as worse than no control at all.
 *
 * ## Why the control is not optimistic
 *
 * The switch draws the value the host read back, never the requested one. A write
 * the host refuses must leave the drawing where it was, or the page would report
 * a change that was never stored; the failure sentence beside the control is the
 * host's own, because only the host knows whether the refusal was a missing
 * channel, a read-only file or a disconnected editor.
 */

import {
  createContext,
  useContext,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";

import { Switch } from "../components/index.js";
import { useT } from "../i18n/index.js";

/**
 * What a page draws before a host has answered.
 *
 * On, for the reason in this module's header: the block contract says the text is
 * Markdown, and a formula is the only part of that promise that needs a parser.
 */
export const DEFAULT_RENDER_MATH = true;

/** What one host's switch states, as the host read it back. */
export interface RenderMathReading {
  /** Whether formulas are currently typeset, as the host read it back. */
  readonly render: boolean;
  /**
   * Whether {@link render} is a value the host stated rather than the build
   * default. `false` means no read has answered yet.
   */
  readonly known: boolean;
  /** The host's sentence for a write it could not store, or `null`. */
  readonly failure: string | null;
  /** Ask the host to store the requested state. */
  readonly onChange: (next: boolean) => void;
}

/** The context, private to this module so the two hooks are the only way in. */
const RenderMathContext = createContext<RenderMathReading | undefined>(undefined);

/** Props of {@link RenderMathProvider}. */
export interface RenderMathProviderProps {
  /** The host's reading, or `undefined` when the host offers no switch. */
  readonly value: RenderMathReading | undefined;
  /** The subtree that may read the preference. */
  readonly children: ReactNode;
}

/**
 * Offer one host's render-math preference to the pages it mounts.
 *
 * @param props the reading and the subtree
 * @returns the subtree, with the reading reachable
 */
export function RenderMathProvider({ value, children }: RenderMathProviderProps): ReactElement {
  return <RenderMathContext.Provider value={value}>{children}</RenderMathContext.Provider>;
}

/**
 * Read the host's full reading, or `undefined` when it offers none.
 *
 * The control needs the reading; the renderer usually needs only the boolean.
 *
 * @returns the reading, or `undefined` for a host with no preference store
 */
export function useRenderMathPreference(): RenderMathReading | undefined {
  return useContext(RenderMathContext);
}

/**
 * Whether the Markdown renderer should typeset formulas.
 *
 * No provider means the build default, which is what a test, a preview or a page
 * mounted outside a shell draws.
 *
 * @returns whether formulas are typeset
 */
export function useRenderMath(): boolean {
  return useRenderMathPreference()?.render ?? DEFAULT_RENDER_MATH;
}

/** The preference row: a labelled switch with its note and its failure line. */
const ROW_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
};

/** The explanation is secondary: it says what the switch changes, not why. */
const EXPLANATION_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
  fontSize: "var(--ui-font-size-1)",
  lineHeight: "var(--ui-font-lineHeight-2)",
  color: "var(--ui-color-neutral-2)",
};

/** A failure is a host sentence; it must be visible without being alarming. */
const FAILURE_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
  fontSize: "var(--ui-font-size-1)",
  lineHeight: "var(--ui-font-lineHeight-2)",
  color: "var(--ui-color-danger-1)",
};

/** Props of {@link RenderMathPreference}. */
export interface RenderMathPreferenceProps {
  /** The host's reading, or `undefined` when the host offers no switch. */
  readonly reading: RenderMathReading | undefined;
}

/**
 * The one control that changes the preference.
 *
 * `null` when the host offers no reading: the caller can mount this beside any
 * page without first deciding whether that host has a preference store.
 *
 * @param props the host's reading
 * @returns the preference row, or `null` when the host offers none
 */
export function RenderMathPreference({ reading }: RenderMathPreferenceProps): ReactElement | null {
  const t = useT();

  if (reading === undefined) return null;

  return (
    <div style={ROW_STYLE} data-testid="conversation-render-math-preference">
      <Switch
        checked={reading.render}
        onChange={reading.onChange}
        label={t("page.conversation.renderMath.show")}
        data-testid="conversation-render-math-switch"
      />
      {/* The default is stated before the host has answered and never after: a
          note that stayed once the stored value arrived would describe a value
          nobody is looking at. */}
      {reading.known ? null : (
        <p style={EXPLANATION_STYLE} data-testid="conversation-render-math-default">
          {t("page.conversation.renderMath.defaultOn")}
        </p>
      )}
      <p style={EXPLANATION_STYLE} data-testid="conversation-render-math-explanation">
        {t("page.conversation.renderMath.explanation")}
      </p>
      {reading.failure === null ? null : (
        <p role="alert" style={FAILURE_STYLE} data-testid="conversation-render-math-failure">
          {reading.failure}
        </p>
      )}
    </div>
  );
}
