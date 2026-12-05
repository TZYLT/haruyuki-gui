/**
 * The typed domain action table: what a declaration must answer before a shell
 * may run it.
 *
 * The cases pin the four things a domain module can get wrong -- an id, a path, a
 * duplicated declaration and an `open-page` action whose page does not exist --
 * plus the one reading a transport performs on an untrusted reference.
 */

import { describe, expect, it } from "vitest";

import {
  createDomainActionCatalog,
  readDomainAction,
  type DomainActionGroup,
} from "./domain-actions.js";

/** One small domain, declared the way a domain module would. */
const SCHEDULE: DomainActionGroup = {
  domain: "schedule",
  actions: [
    { action: "list", kind: "read", path: "schedule list" },
    { action: "add", kind: "write", path: "schedule add" },
    { action: "open", kind: "open-page", path: "schedule page", page: "schedule" },
  ],
};

/** A second domain, so cross-domain lookups have something to find. */
const TOPIC: DomainActionGroup = {
  domain: "topic",
  actions: [{ action: "show", kind: "read", path: "topic show" }],
};

describe("createDomainActionCatalog", () => {
  it("keeps declaration order and answers lookups by path and by typed name", () => {
    const catalog = createDomainActionCatalog(SCHEDULE, TOPIC);

    expect(catalog.actions.map((action) => action.path)).toEqual([
      "schedule list",
      "schedule add",
      "schedule page",
      "topic show",
    ]);
    expect(catalog.has("topic show")).toBe(true);
    expect(catalog.get("schedule add")?.kind).toBe("write");
    expect(catalog.pathOf("topic", "show")).toBe("topic show");
    expect(catalog.pathOf("topic", "list")).toBeUndefined();
  });

  it("keeps the page an open-page action opens, and leaves it off the other kinds", () => {
    const catalog = createDomainActionCatalog(SCHEDULE);

    expect(catalog.get("schedule page")?.page).toBe("schedule");
    expect(catalog.get("schedule list")?.page).toBeUndefined();
  });

  it("groups actions by the gate they pass", () => {
    const catalog = createDomainActionCatalog(SCHEDULE, TOPIC);

    expect(catalog.byKind("read").map((action) => action.action)).toEqual(["list", "show"]);
    expect(catalog.byKind("write").map((action) => action.action)).toEqual(["add"]);
    expect(catalog.byKind("open-page").map((action) => action.action)).toEqual(["open"]);
  });

  it("freezes the table it hands out", () => {
    const catalog = createDomainActionCatalog(SCHEDULE);

    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog.actions)).toBe(true);
    expect(Object.isFrozen(catalog.actions[0])).toBe(true);
  });

  it("refuses two actions that declare one path", () => {
    expect(() =>
      createDomainActionCatalog(SCHEDULE, {
        domain: "other",
        actions: [{ action: "same", kind: "read", path: "schedule list" }],
      }),
    ).toThrow('two actions declare the path "schedule list"');
  });

  it("refuses two actions that declare one typed name", () => {
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [
          { action: "list", kind: "read", path: "schedule list" },
          { action: "list", kind: "write", path: "schedule listing" },
        ],
      }),
    ).toThrow('two actions declare "schedule.list"');
  });

  it("refuses a malformed domain, action or path", () => {
    expect(() => createDomainActionCatalog({ domain: "Schedule", actions: [] })).toThrow(
      '"Schedule" is not a domain id',
    );
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [{ action: "Add", kind: "write", path: "schedule add" }],
      }),
    ).toThrow('"Add" is not an action id in domain "schedule"');
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [{ action: "add", kind: "write", path: "schedule  add" }],
      }),
    ).toThrow('"schedule  add" is not a canonical path in domain "schedule"');
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [{ action: "add", kind: "write", path: "schedule add " }],
      }),
    ).toThrow("is not a canonical path");
  });

  it("refuses an open-page action with no page or an unknown page", () => {
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [{ action: "open", kind: "open-page", path: "schedule page" }],
      }),
    ).toThrow('the open-page action "schedule page" names no page');
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [
          {
            action: "open",
            kind: "open-page",
            path: "schedule page",
            page: "nowhere" as never,
          },
        ],
      }),
    ).toThrow('names the unknown page "nowhere"');
  });

  it("refuses a reading or write action that names a page", () => {
    expect(() =>
      createDomainActionCatalog({
        domain: "schedule",
        actions: [{ action: "list", kind: "read", path: "schedule list", page: "schedule" }],
      }),
    ).toThrow('the read action "schedule list" names a page it cannot open');
  });
});

describe("readDomainAction", () => {
  const catalog = createDomainActionCatalog(SCHEDULE, TOPIC);

  it("reads a canonical path", () => {
    expect(readDomainAction(catalog, "topic show")).toEqual({
      ok: true,
      action: catalog.get("topic show"),
    });
  });

  it("reads a typed reference and ignores its own payload", () => {
    const reading = readDomainAction(catalog, {
      domain: "schedule",
      action: "add",
      input: { prompt: "a long sentence that the 4096-character argument window would truncate" },
    });

    expect(reading.ok && reading.action.path).toBe("schedule add");
  });

  it("reads an object that named its action by path", () => {
    expect(readDomainAction(catalog, { path: "topic show" }).ok).toBe(true);
  });

  it("refuses a path this build did not declare", () => {
    expect(readDomainAction(catalog, "reload")).toEqual({
      ok: false,
      reason: '"reload" is not a declared domain action path',
    });
  });

  it("refuses a typed name this build did not declare", () => {
    expect(readDomainAction(catalog, { domain: "schedule", action: "delete" })).toMatchObject({
      ok: false,
    });
  });

  it("refuses references that name nothing", () => {
    expect(readDomainAction(catalog, null).ok).toBe(false);
    expect(readDomainAction(catalog, 7).ok).toBe(false);
    expect(readDomainAction(catalog, { action: "add" }).ok).toBe(false);
  });
});
