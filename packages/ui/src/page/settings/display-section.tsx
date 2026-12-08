/**
 * Display settings section: theme mode, colour tone preset, contrast, and text size.
 *
 * Reads and updates the surrounding {@link DisplayPrefsProvider} via
 * {@link useDisplayPrefs} so the page stays independent of which host shell
 * persists the preferences.
 */

import { useId, type ReactElement } from "react";

import { useT, type MessageKey } from "../../i18n/index.js";
import type { FontScale, ThemeContrast, ThemeMode, ThemePreset } from "../../tokens/index.js";
import { useDisplayPrefs } from "../display-prefs.js";

import { ensureSettingsPageStyles } from "./styles.js";

const MODE_OPTIONS: readonly { readonly value: ThemeMode; readonly key: MessageKey }[] = [
  { value: "light", key: "page.patterns.option.light" },
  { value: "dark", key: "page.patterns.option.dark" },
];

const PRESET_OPTIONS: readonly { readonly value: ThemePreset; readonly key: MessageKey }[] = [
  { value: "neutral", key: "page.settings.display.toneNeutral" },
  { value: "warm", key: "page.settings.display.toneWarm" },
  { value: "snow", key: "page.settings.display.toneSnow" },
];

const CONTRAST_OPTIONS: readonly { readonly value: ThemeContrast; readonly key: MessageKey }[] = [
  { value: "normal", key: "page.patterns.option.normal" },
  { value: "high", key: "page.patterns.option.high" },
];

const SCALE_OPTIONS: readonly { readonly value: FontScale; readonly key: MessageKey }[] = [
  { value: "s", key: "page.patterns.option.small" },
  { value: "m", key: "page.patterns.option.medium" },
  { value: "l", key: "page.patterns.option.large" },
];

interface SegmentedRowProps<T extends string> {
  readonly testId: string;
  readonly label: string;
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly key: MessageKey }[];
  readonly onSelect: (next: T) => void;
}

function SegmentedRow<T extends string>({
  testId,
  label,
  value,
  options,
  onSelect,
}: SegmentedRowProps<T>): ReactElement {
  const t = useT();
  const labelId = useId();

  return (
    <div className="hz-settings-display__row" data-testid={testId}>
      <span className="hz-settings-display__label" id={labelId}>
        {label}
      </span>
      <div className="hz-settings-segmented" role="group" aria-labelledby={labelId}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="hz-settings-segmented__option"
            aria-pressed={value === option.value}
            onClick={() => onSelect(option.value)}
          >
            {t(option.key)}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Render the appearance display-preference controls inside the Display route.
 *
 * @returns the appearance section card
 */
export function DisplaySettingsSection(): ReactElement {
  ensureSettingsPageStyles();

  const t = useT();
  const { theme, fontScale, themePreset, setTheme, setFontScale, setThemePreset } =
    useDisplayPrefs();

  return (
    <section className="hz-settings-display__card" data-testid="settings-display-appearance">
      <h2 className="hz-settings-display__section-title">
        {t("page.settings.display.appearance")}
      </h2>
      <div className="hz-settings-display__rows">
        <SegmentedRow
          testId="settings-display-theme"
          label={t("page.patterns.axis.theme")}
          value={theme.mode}
          options={MODE_OPTIONS}
          onSelect={(mode) => setTheme({ ...theme, mode })}
        />
        <SegmentedRow
          testId="settings-display-tone-preset"
          label={t("page.settings.display.tonePreset")}
          value={themePreset}
          options={PRESET_OPTIONS}
          onSelect={setThemePreset}
        />
        <SegmentedRow
          testId="settings-display-contrast"
          label={t("page.patterns.axis.contrast")}
          value={theme.contrast}
          options={CONTRAST_OPTIONS}
          onSelect={(contrast) => setTheme({ ...theme, contrast })}
        />
        <SegmentedRow
          testId="settings-display-font-scale"
          label={t("page.patterns.axis.fontScale")}
          value={fontScale}
          options={SCALE_OPTIONS}
          onSelect={setFontScale}
        />
      </div>
    </section>
  );
}
