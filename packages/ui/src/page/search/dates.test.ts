/**
 * Tests for reading the form's two date bounds.
 *
 * What is pinned: a blank field is an absent bound rather than an empty string,
 * a readable pair is forwarded unchanged (no conversion, no timezone), an
 * unreadable bound is refused, and a start later than its end is refused. The
 * engine's own rules are the reference: it ignores a bound `Date.parse` cannot
 * read, so a form that forwarded one would search a wider range than the reader
 * asked for.
 */

import { describe, expect, it } from "vitest";

import { MAX_SEARCH_DATE_CHARS, readSearchDateRange } from "./dates.js";

describe("mapping the fields onto a request range", () => {
  it("forwards both bounds exactly as typed", () => {
    expect(readSearchDateRange("2026-01-01", "2026-01-31")).toEqual({
      ok: true,
      range: { startDate: "2026-01-01", endDate: "2026-01-31" },
    });
  });

  it("forwards an instant with its own zone unchanged", () => {
    const start = "2026-03-01T08:30:00+08:00";
    const end = "2026-03-02T09:00:00.000Z";

    expect(readSearchDateRange(start, end)).toEqual({
      ok: true,
      range: { startDate: start, endDate: end },
    });
  });

  it("treats a blank field as an absent bound, never an empty string", () => {
    expect(readSearchDateRange("", "")).toEqual({ ok: true, range: {} });
  });

  it("keeps a one-ended range one-ended", () => {
    expect(readSearchDateRange("2026-01-01", "")).toEqual({
      ok: true,
      range: { startDate: "2026-01-01" },
    });
    expect(readSearchDateRange("", "2026-01-31")).toEqual({
      ok: true,
      range: { endDate: "2026-01-31" },
    });
  });

  it("ignores surrounding whitespace rather than sending it", () => {
    expect(readSearchDateRange("  2026-01-01 ", "2026-01-31  ")).toEqual({
      ok: true,
      range: { startDate: "2026-01-01", endDate: "2026-01-31" },
    });
  });

  it("accepts a pair that names the same instant", () => {
    // One-instant window: the engine's own rule, and only the engine decides
    // whether an endpoint falls inside it.
    expect(readSearchDateRange("2026-01-01", "2026-01-01")).toEqual({
      ok: true,
      range: { startDate: "2026-01-01", endDate: "2026-01-01" },
    });
  });
});

describe("refusing a pair that cannot be sent", () => {
  it("refuses a bound that does not read as a date", () => {
    expect(readSearchDateRange("not-a-date", "2026-01-31")).toEqual({
      ok: false,
      problem: "unreadable",
    });
    expect(readSearchDateRange("2026-01-01", "31/01/2026")).toEqual({
      ok: false,
      problem: "unreadable",
    });
  });

  it("refuses a bound longer than the transport's room", () => {
    const tooLong = "9".repeat(MAX_SEARCH_DATE_CHARS + 1);

    expect(readSearchDateRange(tooLong, "")).toEqual({ ok: false, problem: "unreadable" });
  });

  it("refuses a start later than its end", () => {
    expect(readSearchDateRange("2026-02-01", "2026-01-01")).toEqual({
      ok: false,
      problem: "reversed",
    });
  });

  it("compares the instants, not the spelling of the zones", () => {
    // 02:00 at +08:00 is 18:00 the day before in UTC: the reader's pair is
    // ordered in time even though the date strings sort the other way.
    expect(readSearchDateRange("2026-01-02T02:00:00+08:00", "2026-01-01T18:00:00Z")).toEqual({
      ok: true,
      range: {
        startDate: "2026-01-02T02:00:00+08:00",
        endDate: "2026-01-01T18:00:00Z",
      },
    });
  });
});
