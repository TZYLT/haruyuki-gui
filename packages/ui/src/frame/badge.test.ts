/**
 * The badge store.
 *
 * One number per tab, written by the page through `setBadge` and read by the tab
 * header. The tests pin the two properties the frame relies on: no notification
 * for an unchanged count (a streaming page would otherwise re-render its tab on
 * every tick), and `null` as the only clear signal.
 */

import { describe, expect, it, vi } from "vitest";

import { badgeText, createBadgeStore } from "./badge.js";

describe("createBadgeStore", () => {
  it("starts every unknown tab at no badge", () => {
    const store = createBadgeStore();

    expect(store.get("tab-a")).toBeNull();
  });

  it("publishes one count and clears it with null", () => {
    const store = createBadgeStore();

    store.set("tab-a", 3);
    expect(store.get("tab-a")).toBe(3);

    store.set("tab-a", null);
    expect(store.get("tab-a")).toBeNull();
  });

  it("notifies only when the count changes", () => {
    const store = createBadgeStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe("tab-a", listener);

    store.set("tab-a", 2);
    store.set("tab-a", 2);
    expect(listener).toHaveBeenCalledTimes(1);

    store.set("tab-a", null);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    store.set("tab-a", 5);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps each tab's count separate", () => {
    const store = createBadgeStore();

    store.set("tab-a", 1);
    store.set("tab-b", 9);

    expect(store.get("tab-a")).toBe(1);
    expect(store.get("tab-b")).toBe(9);
  });
});

describe("badgeText", () => {
  it("renders no text for no badge", () => {
    expect(badgeText(null)).toBeNull();
  });

  it("renders the count, shortening beyond the tab's room", () => {
    expect(badgeText(0)).toBe("0");
    expect(badgeText(7)).toBe("7");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(120)).toBe("99+");
  });
});
