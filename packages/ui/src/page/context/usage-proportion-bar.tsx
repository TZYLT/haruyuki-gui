/**
 * Tall proportion bar with embedded labels/shares for the Context & Usage page.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";

import { StackedBar, type StackedBarSlice } from "../../components/index.js";

import type { CompositionRow } from "./composition.js";
import { formatCompactCount } from "./usage-analytics.js";

/** Minimum share (%) to render full two-line label + count/share when pixel width is unknown. */
const FULL_COPY_MIN_PCT = 14;
/** Minimum share (%) to render compact share/count when pixel width is unknown. */
const COMPACT_COPY_MIN_PCT = 7;

/** Minimum estimated slice width (px) to render full two-line copy. */
const FULL_COPY_MIN_PX = 96;
/** Minimum estimated slice width (px) to render compact single-line copy. */
const COMPACT_COPY_MIN_PX = 44;

export function UsageProportionBar({
  rows,
  total,
  label,
  "data-testid": testId,
}: {
  readonly rows: readonly CompositionRow[];
  readonly total: number;
  readonly label: string;
  readonly "data-testid"?: string | undefined;
}): ReactElement | null {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [trackWidth, setTrackWidth] = useState<number | null>(null);

  useEffect(() => {
    const node = containerRef.current;
    if (node === null) return;

    const readWidth = (): void => {
      const next = Math.round(node.clientWidth);
      if (next > 0) {
        setTrackWidth((current) => (current === next ? current : next));
      }
    };

    readWidth();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => readWidth());
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const slices: StackedBarSlice[] = rows.flatMap((row) => {
    if (row.tone === null || row.value === null) return [];
    const sharePct = total > 0 ? (row.value / total) * 100 : 0;
    const compact = formatCompactCount(row.value);
    const metaText = row.shareText !== null ? `${compact} · ${row.shareText}` : compact;
    const title =
      row.shareText !== null
        ? `${row.label}: ${row.valueText} (${row.shareText})`
        : `${row.label}: ${row.valueText}`;

    const mode: "full" | "compact" | "none" =
      trackWidth !== null && trackWidth > 0
        ? (sharePct / 100) * trackWidth >= FULL_COPY_MIN_PX
          ? "full"
          : (sharePct / 100) * trackWidth >= COMPACT_COPY_MIN_PX
            ? "compact"
            : "none"
        : sharePct >= FULL_COPY_MIN_PCT
          ? "full"
          : sharePct >= COMPACT_COPY_MIN_PCT
            ? "compact"
            : "none";

    const content =
      mode === "full" ? (
        <span className="hz-context__proportion-copy" aria-hidden="true">
          <span className="hz-context__proportion-title">{row.label}</span>
          <span className="hz-context__proportion-meta">{metaText}</span>
        </span>
      ) : mode === "compact" ? (
        <span className="hz-context__proportion-copy" aria-hidden="true">
          <span className="hz-context__proportion-meta">{row.shareText ?? compact}</span>
        </span>
      ) : undefined;

    return [
      {
        key: row.key,
        tone: row.tone,
        value: row.value,
        title,
        ...(content === undefined ? {} : { content }),
      },
    ];
  });

  return (
    <div ref={containerRef} className="hz-context__proportion-wrap">
      <StackedBar
        className="hz-context__proportion-bar"
        slices={slices}
        total={total}
        label={label}
        {...(testId === undefined ? {} : { "data-testid": testId })}
      />
    </div>
  );
}
