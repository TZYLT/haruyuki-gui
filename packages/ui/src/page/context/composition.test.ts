/**
 * The composition rules, as functions.
 *
 * The page's bars are drawn from these three things and nothing else -- a tone per
 * category, a row per category, and the sentence the bar is announced with -- so
 * the rules that keep them honest are pinned here rather than only through a
 * render: a share computed from the wrong denominator, a category silently
 * dropped, or two categories sharing one tone are all one-line mistakes that a
 * screenshot looks fine beside.
 */

import { describe, expect, it } from "vitest";

import { createTranslator } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";

import {
  PART_TONES,
  USAGE_BUCKET_TONES,
  bucketRows,
  compositionSummary,
  partRows,
} from "./composition.js";
import {
  USAGE_BUCKET_NAMES,
  bucketFigure,
  costText,
  costToShow,
  type UsageBucketName,
} from "./contract.js";

const t = createTranslator("en");

describe("the cost figure", () => {
  it("draws a positive figure and refuses everything else", () => {
    expect(costToShow(12.4)).toBe(12.4);
    expect(costToShow(0.0001)).toBe(0.0001);
    // Two absences, one answer: the engine omits the split when it has no price,
    // and it reports zero when the turn cost nothing. Neither is a row.
    expect(costToShow(null)).toBeNull();
    expect(costToShow(undefined)).toBeNull();
    expect(costToShow(0)).toBeNull();
    expect(costToShow(-1)).toBeNull();
    expect(costToShow(Number.NaN)).toBeNull();
    expect(costToShow(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("prints two decimals, as the engine's own formatter does", () => {
    expect(costText(12.4)).toBe("$ 12.40");
    expect(costText(0.125)).toBe("$ 0.13");
  });

  it("prints a sub-cent figure as a bound, not as zero", () => {
    // `$ 0.00` would say the tokens were free; the bound says they were cheap.
    expect(costText(0.00115212)).toBe("$ <0.01");
    expect(costText(0.004)).toBe("$ <0.01");
    // Half a cent is where the bound stops: from there the figure rounds up.
    expect(costText(0.005)).toBe("$ 0.01");
  });
});

describe("one bucket of a usage reading", () => {
  it("keeps a measured zero and names an absent bucket", () => {
    const buckets = { prompt: 0, cachedInput: 4 };

    expect(bucketFigure(buckets, "prompt")).toBe(0);
    expect(bucketFigure(buckets, "cachedInput")).toBe(4);
    expect(bucketFigure(buckets, "cacheWrite")).toBeNull();
  });

  it("answers null for a reading that carried no buckets at all", () => {
    expect(bucketFigure(undefined, "prompt")).toBeNull();
    expect(bucketFigure(null, "completion")).toBeNull();
  });

  it("refuses a figure that cannot be a count", () => {
    expect(bucketFigure({ cacheWrite: -1 }, "cacheWrite")).toBeNull();
    expect(bucketFigure({ cacheWrite: Number.NaN }, "cacheWrite")).toBeNull();
  });
});

describe("the tone of a category", () => {
  it("gives every bucket and every part a tone of its own", () => {
    const buckets = Object.values(USAGE_BUCKET_TONES);
    const parts = Object.values(PART_TONES);

    expect(new Set(buckets).size).toBe(buckets.length);
    expect(new Set(parts).size).toBe(parts.length);
  });

  it("leaves danger off both ramps", () => {
    // A category of a measurement is not a problem, and the ramp has no rung that
    // would say one was reported.
    expect(Object.values(USAGE_BUCKET_TONES)).not.toContain("danger");
    expect(Object.values(PART_TONES)).not.toContain("danger");
  });
});

describe("the rows of a composition", () => {
  it("takes every part's share from the measured total, not from their sum", () => {
    const rows = partRows(t, { system: 703, tools: 22400, messages: 60 }, 30000);

    expect(rows.map((row) => row.key)).toEqual(["system", "tools", "messages"]);
    // 703 / 30,000, not 703 / 23,163.
    expect(rows[0]?.shareText).toBe("2.3%");
    expect(rows[1]?.shareText).toBe("74.7%");
    expect(rows[2]?.shareText).toBe("0.2%");
  });

  it("names a component the report did not carry, and gives it no tone", () => {
    const rows = partRows(t, { system: 703 }, 30000);
    const tools = rows.find((row) => row.key === "tools");

    expect(tools?.value).toBeNull();
    expect(tools?.valueText).toBe(en["page.context.ratio.notReported"]);
    // No tone means no slice: an absent figure is not a zero-wide one.
    expect(tools?.tone).toBeNull();
    expect(tools?.shareText).toBeNull();
  });

  it("draws no share when the engine reported no total", () => {
    const rows = partRows(t, { system: 703, tools: 22400, messages: 60 }, null);

    expect(rows.every((row) => row.shareText === null)).toBe(true);
    expect(rows.every((row) => row.value !== null)).toBe(true);
  });

  it("gives every bucket a row, in receipt order, with its share of the total", () => {
    const total = 19;
    const buckets: Record<UsageBucketName, number> = {
      prompt: 10,
      cachedInput: 2,
      cacheWrite: 3,
      completion: 4,
    };
    const rows = bucketRows(t, buckets, total);

    expect(rows.map((row) => row.key)).toEqual([...USAGE_BUCKET_NAMES]);
    expect(rows.map((row) => row.value)).toEqual([10, 2, 3, 4]);
    // 10 / 19 = 52.6%: the host's own sum, used as the denominator.
    expect(rows[0]?.shareText).toBe("52.6%");
    expect(rows.every((row) => row.tone !== null)).toBe(true);
  });

  it("keeps a bucket that did not arrive as a row without a slice", () => {
    const rows = bucketRows(t, { prompt: 10, completion: 9 }, 19);

    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.tone)).toEqual([
      USAGE_BUCKET_TONES.prompt,
      null,
      null,
      USAGE_BUCKET_TONES.completion,
    ]);
  });
});

describe("the sentence a bar is announced with", () => {
  it("names every reported category with its figure and its share", () => {
    const rows = partRows(t, { system: 703, tools: 22400, messages: 60 }, 30000);
    const summary = compositionSummary(en["page.context.parts.chart"], rows);

    expect(summary).toBe(
      "Where the reported total went: System (including memory) 703 tokens (2.3%); Tools 22,400 tokens (74.7%); Messages 60 tokens (0.2%)",
    );
  });

  it("describes the picture, so it leaves an unreported category out", () => {
    const rows = partRows(t, { tools: 22400 }, 30000);
    const summary = compositionSummary(en["page.context.parts.chart"], rows);

    // The bar has one slice; the legend right after it says the other two were not
    // reported, which is where an absence belongs.
    expect(summary).toContain("Tools 22,400 tokens (74.7%)");
    expect(summary).not.toContain(en["page.context.parts.system"]);
    expect(summary).not.toContain(en["page.context.ratio.notReported"]);
  });

  it("omits the share when there is no total to be a share of", () => {
    const rows = partRows(t, { tools: 22400 }, null);

    expect(compositionSummary(en["page.context.parts.chart"], rows)).toBe(
      "Where the reported total went: Tools 22,400 tokens",
    );
  });
});
