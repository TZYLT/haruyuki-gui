/**
 * The pattern gallery.
 *
 * One page where every basic component is shown in the same four states, side by
 * side, so a change to a component's appearance is visible in one place and a
 * screenshot of this page can be compared. It ships: it is the page the team
 * points at when a component changes, not a development harness.
 *
 * Two views, on purpose. The table is the control-level view -- one component per
 * row, one state per column, so a row can be read across and two rows can be
 * compared vertically. The blocks under it are the page-level view of the three
 * state components: "the page has no results" and "the request failed" are
 * chosen once per page, not once per control, and drawing them as table cells
 * would suggest they are alternatives to a button.
 *
 * `Dialog` is the one exported component that is not here. It is modal by
 * construction -- it portals an overlay over the whole document -- so a cell
 * holding an open dialog would cover the gallery it is meant to illustrate, and a
 * cell holding a closed one would render nothing at all. Nine honest rows beat a
 * tenth that shows a trigger button instead of the component. The test next to
 * this file names it as the documented exception.
 *
 * Every cell carries a stable `data-testid` (`patterns-<component>-<state>`) and
 * a `data-applicable` flag. A later package captures this page and compares
 * pixels, and a walkthrough has to be able to name one cell; the flag separates
 * "this component has no such state" from "this cell failed to render". The ids
 * are a contract: adding a component adds ids, it never renames an existing one.
 *
 * The surface section is the second thing this page demonstrates. Its four slots
 * (title, toolbar, body, footer) are the pattern a page is built from, so the page
 * shows them filled and repeats the surface under the other scroll policy. The two
 * instances are bounded by their demo frames: a nested surface that grew with its
 * content would add a second scroll axis to this page and the gallery's own scroll
 * would stop being the one that moves.
 *
 * The toolbar carries the three display axes -- theme mode, contrast, density --
 * read from `useDisplayPrefs()`. The page does not apply or remember them: the host
 * that provides the context owns both, so the same controls work in a shell that
 * stores a preference file and in one that does not.
 *
 * A state that a component does not have is not filled in. An empty cell would
 * read as a rendering bug and an invented one would be a lie the next reader has
 * to check; the cell says "not applicable" instead.
 *
 * Styling is layout only -- equal columns, cells aligned at the top. No colour and
 * no font-size or padding literal: the tokens supply those, and a page that set
 * them would look different in the two shells.
 */

import { useId, type CSSProperties, type ReactElement, type ReactNode } from "react";

import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  Switch,
  Tag,
} from "../../components/index.js";
import { useT, type MessageKey } from "../../i18n/index.js";
import { type FontScale, type ThemeContrast, type ThemeMode } from "../../tokens/index.js";
import { PageSurface } from "../PageSurface.js";
import { useDisplayPrefs } from "../display-prefs.js";
import type { PageDefinition, PageProps } from "../types.js";

/** The translator the row tables receive; the catalogue values are already resolved. */
type Translator = ReturnType<typeof useT>;

/**
 * The four columns, in reading order.
 *
 * The label is a key rather than a string so the column headers and the shared
 * state blocks cannot drift apart in one language only.
 */
const STATES = [
  { state: "empty", labelKey: "page.patterns.state.empty" },
  { state: "loading", labelKey: "page.patterns.state.loading" },
  { state: "success", labelKey: "page.patterns.state.success" },
  { state: "error", labelKey: "page.patterns.state.error" },
] as const;

/** One state name, taken from {@link STATES} so the two cannot disagree. */
type State = (typeof STATES)[number]["state"];

/** What a cell draws; `null` means the component genuinely has no such state. */
type CellContent = ReactNode;

/** One matrix row: a component and its four cells. */
interface GalleryRow {
  /** Stable id fragment; it becomes the testid of every cell in the row. */
  readonly id: string;
  /** Component name, shown as the row header. The identifier, not translated prose. */
  readonly name: string;
  /** One cell per state, keyed by the state name. */
  readonly cells: Readonly<Record<State, (t: Translator) => CellContent>>;
}

/**
 * A controlled component needs a callback; the gallery never changes its value.
 */
function noop(): void {
  // Deliberately empty: the gallery shows appearance, it does not edit data.
}

/** The two options the select rows offer; the labels reuse the frame's vocabulary. */
function selectOptions(t: Translator): { value: string; label: string }[] {
  return [
    { value: "main", label: t("page.frame.picker.main") },
    { value: "side", label: t("page.frame.picker.side") },
  ];
}

/**
 * The input's error cell.
 *
 * Its own component because the invalid field has to name the message that
 * explains it, and `useId` cannot be called from the row table: those entries are
 * data, evaluated outside render.
 *
 * @returns an invalid field and its message
 */
function InvalidInput(): ReactElement {
  const t = useT();
  const messageId = useId();

  return (
    <>
      <Input
        value={t("page.patterns.sample")}
        onChange={noop}
        invalid
        aria-describedby={messageId}
      />
      <p id={messageId}>{t("common.state.error")}</p>
    </>
  );
}

/**
 * The components, in the order `components/index.ts` exports them, with `Dialog`
 * left out for the reason in the module comment.
 *
 * The four cells answer one question per column: what does this component look
 * like when the data around it is empty, still loading, loaded, or failed? Each
 * comment says what the cell actually is, because the mapping from a page state
 * to a control appearance is a decision this page is making in public.
 */
const GALLERY_ROWS: readonly GalleryRow[] = [
  {
    id: "alert",
    name: "Alert",
    cells: {
      // A notice whose detail has not arrived: the banner exists, the body is
      // blank. Still informational, so the role is `status`, not `alert`.
      empty: (t) => <Alert tone="info" title={t("page.patterns.state.empty")} />,
      // A slow load is not a failure, so the loading banner is informational.
      loading: (t) => <Alert tone="info" title={t("page.patterns.state.loading")} />,
      success: (t) => <Alert tone="success" title={t("page.patterns.state.success")} />,
      // The one tone that interrupts a screen reader, because the user acted and
      // it failed.
      error: (t) => <Alert tone="danger" title={t("page.patterns.state.error")} />,
    },
  },
  {
    id: "button",
    name: "Button",
    cells: {
      // No action is possible yet. Disabled rather than removed: a control that
      // disappears and reappears makes the row around it jump.
      empty: (t) => <Button disabled>{t("common.action.save")}</Button>,
      loading: (t) => <Button loading>{t("common.action.save")}</Button>,
      success: (t) => <Button>{t("common.action.save")}</Button>,
      // The danger variant is the only failure-shaped button the layer has: it is
      // the action offered on a row that could not be saved.
      error: (t) => <Button variant="danger">{t("common.action.delete")}</Button>,
    },
  },
  {
    id: "empty-state",
    name: "EmptyState",
    cells: {
      // A state block belongs in the one column it names. This component *is* the
      // empty state; the other three would be a different component wearing its
      // name, so they are absent instead.
      empty: (t) => (
        <EmptyState title={t("page.patterns.state.empty")} description={t("common.state.empty")} />
      ),
      loading: () => null,
      success: () => null,
      error: () => null,
    },
  },
  {
    id: "error-state",
    name: "ErrorState",
    cells: {
      empty: () => null,
      loading: () => null,
      success: () => null,
      error: (t) => (
        <ErrorState title={t("page.patterns.state.error")} detail={t("common.state.error")} />
      ),
    },
  },
  {
    id: "input",
    name: "Input",
    cells: {
      empty: (t) => <Input value="" onChange={noop} placeholder={t("common.state.empty")} />,
      // Busy: the field refuses input while the value it will hold is on its way,
      // so a keystroke cannot be lost against a value nobody has read.
      loading: (t) => (
        <Input value="" onChange={noop} disabled placeholder={t("common.state.loading")} />
      ),
      success: (t) => <Input value={t("page.patterns.sample")} onChange={noop} />,
      error: () => <InvalidInput />,
    },
  },
  {
    id: "select",
    name: "Select",
    cells: {
      empty: (t) => (
        <Select
          value={null}
          onChange={noop}
          options={selectOptions(t)}
          labelKey="page.patterns.state.empty"
          placeholder={t("common.state.empty")}
        />
      ),
      loading: (t) => (
        <Select
          value={null}
          onChange={noop}
          options={selectOptions(t)}
          labelKey="page.patterns.state.loading"
          placeholder={t("common.state.loading")}
          disabled
        />
      ),
      success: (t) => (
        <Select
          value="main"
          onChange={noop}
          options={selectOptions(t)}
          labelKey="page.patterns.state.success"
        />
      ),
      // A chosen value that the page has rejected; the control marks itself
      // invalid rather than silently resetting the choice.
      error: (t) => (
        <Select
          value="side"
          onChange={noop}
          options={selectOptions(t)}
          labelKey="page.patterns.state.error"
          invalid
        />
      ),
    },
  },
  {
    id: "skeleton",
    name: "Skeleton",
    cells: {
      empty: () => null,
      // The skeleton is the loading state; there is no empty, success or error
      // skeleton, because the component draws a placeholder and nothing else.
      loading: () => <Skeleton width="100%" height={16} count={3} />,
      success: () => null,
      error: () => null,
    },
  },
  {
    id: "switch",
    name: "Switch",
    cells: {
      // Off before anything has been chosen.
      empty: (t) => <Switch checked={false} onChange={noop} label={t("page.patterns.sample")} />,
      // Disabled while the persisted value is in flight, so the control cannot be
      // flipped against a value nobody has read yet.
      loading: (t) => (
        <Switch checked={false} onChange={noop} disabled label={t("page.patterns.sample")} />
      ),
      success: (t) => <Switch checked={true} onChange={noop} label={t("page.patterns.sample")} />,
      // A switch holds no value that can be wrong and exposes no error
      // appearance, so the fourth cell is absent rather than dressed up.
      error: () => null,
    },
  },
  {
    id: "tag",
    name: "Tag",
    cells: {
      // No tone: a chip that labels something without claiming a status.
      empty: (t) => <Tag text={t("page.patterns.sample")} />,
      // A chip renders text; it never waits, so there is no busy state to show.
      loading: () => null,
      success: (t) => <Tag tone="success" text={t("page.patterns.sample")} />,
      error: (t) => <Tag tone="danger" text={t("page.patterns.sample")} />,
    },
  },
];

/** Equal columns, so a row reads as four comparable cells. */
const TABLE_STYLE: CSSProperties = {
  width: "100%",
  tableLayout: "fixed",
  borderCollapse: "separate",
  borderSpacing: "var(--ui-space-3)",
};

/** Top-aligned, left-aligned: a tall cell must not move its neighbours. */
const CELL_STYLE: CSSProperties = {
  verticalAlign: "top",
  textAlign: "left",
};

/**
 * One value of a display axis and the catalogue key that names it.
 *
 * The value union is the token layer's, so an option naming a mode the token layer
 * has no rule for does not compile. The lists themselves are written out rather than
 * derived at runtime because the catalogue gate reads data tables through the `key`
 * property; a list computed from the token layer would hide every axis label from it.
 */
interface AxisOption<T extends string> {
  readonly value: T;
  /** Catalogue key of the value's label. */
  readonly key: MessageKey;
}

/** The theme modes the toolbar offers, in the reading order of the axis. */
const MODE_OPTIONS: readonly AxisOption<ThemeMode>[] = [
  { value: "light", key: "page.patterns.option.light" },
  { value: "dark", key: "page.patterns.option.dark" },
];

/** The two contrast levels. */
const CONTRAST_OPTIONS: readonly AxisOption<ThemeContrast>[] = [
  { value: "normal", key: "page.patterns.option.normal" },
  { value: "high", key: "page.patterns.option.high" },
];

/** The three densities, smallest first, matching the token layer's order. */
const SCALE_OPTIONS: readonly AxisOption<FontScale>[] = [
  { value: "s", key: "page.patterns.option.small" },
  { value: "m", key: "page.patterns.option.medium" },
  { value: "l", key: "page.patterns.option.large" },
];

/** One button of an axis: already resolved, so the row stays presentational. */
interface AxisButton {
  /** Stable key for the list; the axis value. */
  readonly key: string;
  /** Resolved label. */
  readonly label: string;
  /** Whether this button is the current value. */
  readonly pressed: boolean;
  /** Switch the axis to this value. */
  readonly select: () => void;
}

/** The row is a group, not a toolbar of unrelated buttons, so it needs a label. */
const AXIS_ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--ui-space-2)",
};

/** The axis name and its buttons sit side by side in the toolbar. */
const AXIS_LABEL_STYLE: CSSProperties = {
  color: "var(--ui-color-neutral-2)",
};

/**
 * Draw one display axis: its name and one button per value.
 *
 * A pressed button rather than a select: three short option sets that a user can
 * compare at a glance, and the pressed state is what makes the current value
 * readable without opening anything. `aria-pressed` carries that state for a screen
 * reader, which is also what a test reads instead of a class name.
 *
 * @param props the axis id, its resolved name and its buttons
 * @returns the axis group
 */
function AxisRow({
  testId,
  label,
  buttons,
}: {
  readonly testId: string;
  readonly label: string;
  readonly buttons: readonly AxisButton[];
}): ReactElement {
  return (
    <div data-testid={testId} role="group" aria-label={label} style={AXIS_ROW_STYLE}>
      <span style={AXIS_LABEL_STYLE}>{label}</span>
      {buttons.map((button) => (
        <Button
          key={button.key}
          size="sm"
          variant={button.pressed ? "primary" : "ghost"}
          aria-pressed={button.pressed}
          onClick={button.select}
        >
          {button.label}
        </Button>
      ))}
    </div>
  );
}

/** The legend reads as four rows of a definition list. */
const SLOT_LEGEND_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--ui-space-3)",
  margin: "0 0 var(--ui-space-4)",
};

/** Name and hint inside one slot row. */
const SLOT_ROW_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-1)",
};

/** The hint under a slot name; a `dd` has a default indent the grid would double. */
const SLOT_HINT_STYLE: CSSProperties = {
  margin: 0,
};

/** The two demos sit side by side so the policy difference is one glance. */
const DEMO_ROW_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--ui-space-4)",
};

/**
 * The height a nested surface is given.
 *
 * A surface is `height: 100%` by contract, so the demo container is what bounds it.
 * Without a height here the nested surface would take its content's height and the
 * gallery's own scroll would no longer be the only thing that scrolls.
 *
 * Tall enough for four lines of body text at a narrow page width, because the
 * `page` demo's body does not scroll: content taller than its frame would spill over
 * the section below, which is the one way this demonstration could look broken.
 */
const DEMO_FRAME_STYLE: CSSProperties = {
  height: "calc(var(--ui-space-12) * 4)",
  border: "1px solid var(--ui-color-neutral-3)",
};

/** The body text of a demo, kept short so neither demo overflows its frame. */
const DEMO_BODY_STYLE: CSSProperties = {
  margin: 0,
  padding: "var(--ui-space-2) var(--ui-space-3)",
};

/**
 * The slot legend.
 *
 * The ids live on these rows rather than inside the slot elements for one reason:
 * the title slot takes a string, so `PageSurface` renders it from text the page
 * cannot wrap, and `PageSurface` is not this page's file to change. The demo below
 * fills all four slots, and the test pins that by structure; these ids name the
 * slot a capture or a walkthrough wants to point at.
 *
 * @returns the four slot rows
 */
function SlotLegend(): ReactElement {
  const t = useT();

  return (
    <dl style={SLOT_LEGEND_STYLE}>
      <SlotRow
        testId="patterns-slot-title"
        name={t("page.patterns.slot.title")}
        hint={t("page.patterns.slotHint.title")}
      />
      <SlotRow
        testId="patterns-slot-toolbar"
        name={t("page.patterns.slot.toolbar")}
        hint={t("page.patterns.slotHint.toolbar")}
      />
      <SlotRow
        testId="patterns-slot-body"
        name={t("page.patterns.slot.body")}
        hint={t("page.patterns.slotHint.body")}
      />
      <SlotRow
        testId="patterns-slot-footer"
        name={t("page.patterns.slot.footer")}
        hint={t("page.patterns.slotHint.footer")}
      />
    </dl>
  );
}

/**
 * One row of the slot legend: the slot's name and what it holds.
 *
 * @param props the row's test id and its two resolved strings
 * @returns the row
 */
function SlotRow({
  testId,
  name,
  hint,
}: {
  readonly testId: string;
  readonly name: string;
  readonly hint: string;
}): ReactElement {
  return (
    <div data-testid={testId} style={SLOT_ROW_STYLE}>
      <dt>{name}</dt>
      <dd style={SLOT_HINT_STYLE}>{hint}</dd>
    </div>
  );
}

/**
 * One surface with all four slots filled, bounded by its frame.
 *
 * @param props the policy, the demo's testid and the body sentence
 * @returns the demo frame holding the surface
 */
function SlotDemo({
  testId,
  policy,
  bodyKey,
}: {
  readonly testId: string;
  readonly policy: "surface" | "page";
  readonly bodyKey: MessageKey;
}): ReactElement {
  const t = useT();
  const policyTitle =
    policy === "surface" ? t("page.patterns.policy.surface") : t("page.patterns.policy.page");

  return (
    <div data-testid={testId} style={DEMO_FRAME_STYLE}>
      <PageSurface
        scroll={policy}
        // The policy, not the page title: the demo's own title row has to say which
        // of the two policies is drawn, otherwise the two frames look identical.
        title={policyTitle}
        toolbar={
          <Button size="sm" variant="secondary">
            {t("page.patterns.sample")}
          </Button>
        }
        footer={<Tag text={policyTitle} />}
      >
        <p style={DEMO_BODY_STYLE}>{t(bodyKey)}</p>
      </PageSurface>
    </div>
  );
}

/** One cell of the matrix. */
function GalleryCell({
  rowId,
  state,
  render,
}: {
  readonly rowId: string;
  readonly state: State;
  readonly render: (t: Translator) => CellContent;
}): ReactElement {
  const t = useT();
  const content = render(t);

  return (
    <td
      data-testid={`patterns-${rowId}-${state}`}
      data-applicable={content === null ? "false" : "true"}
      style={CELL_STYLE}
    >
      {content === null ? <p>{t("page.patterns.notApplicable")}</p> : content}
    </td>
  );
}

/**
 * Render the gallery.
 *
 * @returns the gallery inside a surface that owns the scroll
 */
export function PatternsPage(_props: PageProps): ReactElement {
  const t = useT();
  const { theme, fontScale, setTheme, setFontScale } = useDisplayPrefs();

  // The toolbar is where the three axes live: they describe the whole page, so they
  // stay visible while the body scrolls rather than travelling with a section.
  const toolbar = (
    <>
      <AxisRow
        testId="patterns-axis-theme"
        label={t("page.patterns.axis.theme")}
        buttons={MODE_OPTIONS.map((option) => ({
          key: option.value,
          label: t(option.key),
          pressed: theme.mode === option.value,
          select: () => setTheme({ ...theme, mode: option.value }),
        }))}
      />
      <AxisRow
        testId="patterns-axis-contrast"
        label={t("page.patterns.axis.contrast")}
        buttons={CONTRAST_OPTIONS.map((option) => ({
          key: option.value,
          label: t(option.key),
          pressed: theme.contrast === option.value,
          select: () => setTheme({ ...theme, contrast: option.value }),
        }))}
      />
      <AxisRow
        testId="patterns-axis-font-scale"
        label={t("page.patterns.axis.fontScale")}
        buttons={SCALE_OPTIONS.map((option) => ({
          key: option.value,
          label: t(option.key),
          pressed: fontScale === option.value,
          select: () => setFontScale(option.value),
        }))}
      />
    </>
  );

  return (
    // `surface` scroll is the page's decision: the gallery is one long sheet, and
    // a scroll container per row would cut the rows off at different heights and
    // make the four cells of a row hard to compare.
    <PageSurface scroll="surface" toolbar={toolbar}>
      <section aria-label={t("page.patterns.title")}>
        <section data-testid="patterns-section-components">
          <h2>{t("page.patterns.components")}</h2>
          <table style={TABLE_STYLE}>
            <thead>
              <tr>
                {/* The corner is empty: the row header already names the component,
                    and a label here would have to say something about both axes. */}
                <th scope="col" style={CELL_STYLE} />
                {STATES.map(({ state, labelKey }) => (
                  <th key={state} scope="col" style={CELL_STYLE}>
                    {t(labelKey)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GALLERY_ROWS.map((row) => (
                <tr key={row.id} data-testid={`patterns-row-${row.id}`}>
                  <th scope="row" style={CELL_STYLE}>
                    {row.name}
                  </th>
                  {STATES.map(({ state }) => (
                    <GalleryCell
                      key={state}
                      rowId={row.id}
                      state={state}
                      render={row.cells[state]}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section data-testid="patterns-section-states">
          <h2>{t("page.patterns.states")}</h2>
          {/* The three states a page chooses between, shown as the blocks they
              are meant to be. No permission-denied block: the component layer
              has no such component, and a lock icon on an error state would be a
              pattern composed here rather than one the library ships. */}
          <div data-testid="patterns-shared-empty">
            <EmptyState
              title={t("page.patterns.state.empty")}
              description={t("common.state.empty")}
            />
          </div>
          <div data-testid="patterns-shared-loading">
            <Skeleton width="100%" height={16} count={3} />
          </div>
          <div data-testid="patterns-shared-error">
            <ErrorState title={t("page.patterns.state.error")} detail={t("common.state.error")} />
          </div>
        </section>
        <section data-testid="patterns-section-slots">
          <h2>{t("page.patterns.slots")}</h2>
          <p>{t("page.patterns.slotsIntro")}</p>
          <SlotLegend />
          {/* Two instances of the same surface, one per scroll policy. Both are
              bounded by their frame: a nested surface is `height: 100%`, so the
              frame is what keeps this page from gaining a second scroll axis. */}
          <div style={DEMO_ROW_STYLE}>
            <SlotDemo
              testId="patterns-demo-surface"
              policy="surface"
              bodyKey="page.patterns.slotHint.body"
            />
            <SlotDemo
              testId="patterns-demo-page"
              policy="page"
              bodyKey="page.patterns.slotHint.body"
            />
          </div>
        </section>
      </section>
    </PageSurface>
  );
}

/**
 * Registration for the pattern gallery.
 *
 * `allowMultiple: false` because a reference sheet is only useful once: a second
 * copy shows the same rows and doubles the cost of every screenshot comparison.
 */
export const patternsPage: PageDefinition = {
  id: "patterns",
  titleKey: "page.patterns.title",
  icon: "file",
  allowMultiple: false,
  component: PatternsPage,
};
