import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  classifyHome,
  decideHomeSelection,
  discoverHomes,
  ENGINE_HOME_MARKERS,
  hasEngineHomeMarkers,
  resolveTuiHomeDir,
  TUI_HOME_DIR_NAME,
  TUI_HOME_ENV,
  type HomeCandidateView,
  type HomeDiscovery,
  type HomeObservation,
  type HomeRefusal,
  type HomeStatus,
  type HomeProbe,
} from "./home-discovery.js";

/**
 * Absolute fixture paths without touching the disk.
 *
 * The model under test does no filesystem work, and neither do these cases: a
 * probe is always a hand-built answer, so nothing here can read a real home or
 * the credentials its settings file may hold. The paths only need to be
 * absolute, so the root comes from the current drive rather than a POSIX
 * literal that `path.isAbsolute` would reject on Windows.
 */
const FIXTURE_ROOT = path.join(path.parse(process.cwd()).root, "haruyuki-home-discovery-fixture");

function fixture(...segments: readonly string[]): string {
  return path.join(FIXTURE_ROOT, ...segments);
}

/** An answer for a usable, recognisable, unclaimed directory. */
function observation(overrides: Partial<HomeObservation> = {}): HomeObservation {
  return {
    entry: "directory",
    accessible: true,
    recognisable: true,
    claimed: false,
    ...overrides,
  };
}

/** A probe backed by a path-to-answer table; an unlisted path is a test bug. */
function probeOf(answers: Readonly<Record<string, HomeObservation>>): HomeProbe {
  return (home) => {
    const answer = answers[home];

    if (answer === undefined) {
      throw new Error(`the test did not describe ${home}`);
    }

    return answer;
  };
}

/** One candidate view, for decision cases that do not need a full discovery. */
function candidate(
  status: HomeStatus,
  overrides: Partial<HomeCandidateView> = {},
): HomeCandidateView {
  return {
    origin: "standard",
    path: fixture("tui-home"),
    status,
    isCurrent: false,
    adoptable: status === "ready",
    ...overrides,
  };
}

/** A discovery whose current home stays constant across decision cases. */
function discoveryWith(
  standard: HomeCandidateView | null,
  picked: HomeCandidateView | null = null,
): HomeDiscovery {
  return {
    current: { path: fixture("shell-home"), status: "unrecognised" },
    standard,
    picked,
  };
}

describe("the standard terminal home path", () => {
  it("uses the engine's own names", () => {
    // These are the strings the locked engine reads; a shell that invents a
    // second spelling would inspect a directory the child never uses.
    expect(TUI_HOME_ENV).toBe("HARUYUKI_HOME");
    expect(TUI_HOME_DIR_NAME).toBe(".haruyuki");
  });

  it("lets a non-empty HARUYUKI_HOME win, trimmed, exactly as the engine does", () => {
    const home = fixture("chosen-home");

    expect(
      resolveTuiHomeDir({
        env: { [TUI_HOME_ENV]: `  ${home}  ` },
        osHomeDir: fixture("os-home"),
      }),
    ).toBe(home);
  });

  it("appends .haruyuki to HOME before USERPROFILE before the operating-system home", () => {
    const home = fixture("home");
    const profile = fixture("profile");
    const osHome = fixture("os-home");

    expect(
      resolveTuiHomeDir({ env: { HOME: home, USERPROFILE: profile }, osHomeDir: osHome }),
    ).toBe(path.join(home, TUI_HOME_DIR_NAME));
    expect(resolveTuiHomeDir({ env: { USERPROFILE: profile }, osHomeDir: osHome })).toBe(
      path.join(profile, TUI_HOME_DIR_NAME),
    );
    expect(resolveTuiHomeDir({ env: {}, osHomeDir: osHome })).toBe(
      path.join(osHome, TUI_HOME_DIR_NAME),
    );
  });

  it("skips blank values rather than yielding a home rooted at an empty string", () => {
    // The engine uses `?.trim() ||`, so whitespace falls through to the next
    // source. Treating " " as a real HOME would inspect the wrong directory.
    const profile = fixture("profile");

    expect(
      resolveTuiHomeDir({
        env: { [TUI_HOME_ENV]: "   ", HOME: "  ", USERPROFILE: profile },
        osHomeDir: fixture("os-home"),
      }),
    ).toBe(path.join(profile, TUI_HOME_DIR_NAME));
  });

  it("does not normalise a relative override, mirroring the engine's join", () => {
    // The engine returns the override as written. Resolving it here would make
    // this model disagree with the child about which directory is meant.
    expect(
      resolveTuiHomeDir({
        env: { [TUI_HOME_ENV]: "relative/home" },
        osHomeDir: fixture("os-home"),
      }),
    ).toBe("relative/home");
  });
});

describe("recognising an engine home by its entries", () => {
  it("recognises every marker the engine's home scope defines", () => {
    for (const marker of ENGINE_HOME_MARKERS) {
      expect(hasEngineHomeMarkers([marker]), marker).toBe(true);
    }
  });

  it("keeps the identity file and the local backend as markers on their own", () => {
    // These two are the engine's own anchors: initialisation writes
    // `settings.json`, and every home that has run an agent locally has
    // `lc-local-backend`. A mutation that drops either must fail here rather
    // than merely shorten the loop above.
    expect(hasEngineHomeMarkers(["settings.json"])).toBe(true);
    expect(hasEngineHomeMarkers(["lc-local-backend"])).toBe(true);
  });

  it("recognises a realistic terminal home layout", () => {
    // An isolated fixture, not the machine's real home: these are the names the
    // engine writes, supplied as a list rather than read from disk.
    expect(
      hasEngineHomeMarkers([
        "settings.json",
        "sessions.jsonl",
        "schedules.json",
        "lc-local-backend",
        "agents",
        "logs",
      ]),
    ).toBe(true);
  });

  it("does not mistake a project folder's generic directories for a home", () => {
    // `logs`, `cache`, `bin` and `agents` can all belong to a checkout; calling
    // one a terminal home would point the engine's writes at a project.
    expect(hasEngineHomeMarkers(["logs", "cache", "bin", "agents", "src"])).toBe(false);
  });

  it("matches whole entry names, not substrings or lookalikes", () => {
    expect(hasEngineHomeMarkers(["old-settings.json", "settings.json.bak"])).toBe(false);
    expect(hasEngineHomeMarkers([])).toBe(false);
  });
});

describe("classifying one probe answer", () => {
  it("reports what is at the path before what it contains", () => {
    expect(classifyHome(observation({ entry: "absent" }))).toBe("missing");
    expect(classifyHome(observation({ entry: "file" }))).toBe("not-directory");
    // Even contradictory extra answers cannot turn a non-directory into a home.
    expect(classifyHome(observation({ entry: "absent", recognisable: true, claimed: true }))).toBe(
      "missing",
    );
  });

  it("reports an unusable directory as unreadable, not unrecognised", () => {
    expect(classifyHome(observation({ accessible: false }))).toBe("unreadable");
    expect(classifyHome(observation({ accessible: false, recognisable: false }))).toBe(
      "unreadable",
    );
  });

  it("reports a readable directory with no markers as unrecognised", () => {
    expect(classifyHome(observation({ recognisable: false }))).toBe("unrecognised");
    expect(classifyHome(observation({ recognisable: false, claimed: true }))).toBe("unrecognised");
  });

  it("reports a recognisable home with an existing claim as occupied", () => {
    expect(classifyHome(observation({ claimed: true }))).toBe("occupied");
  });

  it("reports a recognisable, accessible, unclaimed directory as ready", () => {
    expect(classifyHome(observation())).toBe("ready");
  });
});

describe("discovering candidates without enabling one", () => {
  it("keeps the current home active while offering a ready standard home", async () => {
    const currentHome = fixture("shell-home");
    const standardHome = fixture("tui-home");
    const discovery = await discoverHomes(
      { currentHome, standardHome },
      probeOf({
        [currentHome]: observation({ recognisable: false }),
        [standardHome]: observation(),
      }),
    );

    // The candidate is visible and adoptable, but the current home is still the
    // only selection: inspecting a directory must never switch the shell.
    expect(discovery.current).toEqual({ path: currentHome, status: "unrecognised" });
    expect(discovery.standard).toEqual({
      origin: "standard",
      path: standardHome,
      status: "ready",
      isCurrent: false,
      adoptable: true,
    });
    expect(discovery.picked).toBeNull();
  });

  it("does not offer the standard home when it is the configured home", async () => {
    const home = fixture("tui-home");
    const probe = vi.fn(() => observation());
    const discovery = await discoverHomes({ currentHome: home, standardHome: home }, probe);

    expect(discovery.standard?.isCurrent).toBe(true);
    expect(discovery.standard?.adoptable).toBe(false);
    // The same path is observed once, not once per input field.
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("uses the requested case rule for path identity and probes the path once", async () => {
    const currentHome = fixture("Tui-Home");
    const standardHome = fixture("tui-home");

    const insensitive = await discoverHomes(
      { currentHome, standardHome, caseInsensitivePaths: true },
      probeOf({ [currentHome]: observation() }),
    );
    expect(insensitive.standard?.isCurrent).toBe(true);
    expect(insensitive.standard?.adoptable).toBe(false);

    const sensitive = await discoverHomes(
      { currentHome, standardHome, caseInsensitivePaths: false },
      probeOf({ [currentHome]: observation(), [standardHome]: observation() }),
    );
    expect(sensitive.standard?.isCurrent).toBe(false);
    expect(sensitive.standard?.adoptable).toBe(true);
  });

  it("offers a picked directory without adopting it", async () => {
    const currentHome = fixture("shell-home");
    const pickedHome = fixture("picked-home");
    const discovery = await discoverHomes(
      { currentHome, pickedHome },
      probeOf({ [currentHome]: observation(), [pickedHome]: observation() }),
    );

    expect(discovery.current.path).toBe(currentHome);
    expect(discovery.picked).toEqual({
      origin: "picked",
      path: pickedHome,
      status: "ready",
      isCurrent: false,
      adoptable: true,
    });
  });

  it("maps each inaccessible or occupied candidate to a status, not a throw", async () => {
    const currentHome = fixture("shell-home");
    const unreadable = fixture("unreadable");
    const unrecognised = fixture("unrecognised");
    const occupied = fixture("occupied");
    const discovery = await discoverHomes(
      { currentHome, standardHome: occupied },
      probeOf({
        [currentHome]: observation(),
        [unreadable]: observation({ accessible: false }),
        [unrecognised]: observation({ recognisable: false }),
        [occupied]: observation({ claimed: true }),
      }),
    );

    expect(discovery.standard?.status).toBe("occupied");

    const other = await discoverHomes(
      { currentHome, pickedHome: unreadable },
      probeOf({ [currentHome]: observation(), [unreadable]: observation({ accessible: false }) }),
    );
    expect(other.picked?.status).toBe("unreadable");

    const third = await discoverHomes(
      { currentHome, pickedHome: unrecognised },
      probeOf({
        [currentHome]: observation(),
        [unrecognised]: observation({ recognisable: false }),
      }),
    );
    expect(third.picked?.status).toBe("unrecognised");
  });

  it("treats an omitted, null or blank optional candidate as not offered", async () => {
    const currentHome = fixture("shell-home");
    const probe = vi.fn(() => observation());

    const omitted = await discoverHomes({ currentHome }, probe);
    expect(omitted.standard).toBeNull();
    expect(omitted.picked).toBeNull();

    for (const blank of [null, "   "] as const) {
      const discovery = await discoverHomes({ currentHome, standardHome: blank }, probe);
      expect(discovery.standard).toBeNull();
      expect(discovery.picked).toBeNull();
    }

    for (const blank of [null, "\t"] as const) {
      const discovery = await discoverHomes({ currentHome, pickedHome: blank }, probe);
      expect(discovery.standard).toBeNull();
      expect(discovery.picked).toBeNull();
    }
  });

  it("refuses a relative path instead of resolving it against the shell's cwd", async () => {
    // A relative home would mean a different directory in the shell and in the
    // child, so this is an input error rather than a candidate to show.
    await expect(discoverHomes({ currentHome: "shell-home" }, () => observation())).rejects.toThrow(
      TypeError,
    );
    await expect(
      discoverHomes({ currentHome: fixture("shell-home"), standardHome: "tui-home" }, () =>
        observation(),
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      discoverHomes({ currentHome: fixture("shell-home"), pickedHome: "../picked" }, () =>
        observation(),
      ),
    ).rejects.toThrow(TypeError);
  });
});

describe("deciding whether to adopt a candidate", () => {
  it("adopts a ready standard candidate only when the user confirms it", async () => {
    const currentHome = fixture("shell-home");
    const standardHome = fixture("tui-home");
    const discovery = await discoverHomes(
      { currentHome, standardHome },
      probeOf({ [currentHome]: observation(), [standardHome]: observation() }),
    );

    // Discovery alone changed nothing...
    expect(discovery.current.path).toBe(currentHome);

    // ...and the explicit decision is what moves the selection.
    expect(decideHomeSelection(discovery, { kind: "confirm", path: standardHome })).toEqual({
      kind: "adopted",
      selection: { path: standardHome, origin: "standard" },
    });
  });

  it("adopts a ready picked candidate with its own origin", async () => {
    const currentHome = fixture("shell-home");
    const pickedHome = fixture("picked-home");
    const discovery = await discoverHomes(
      { currentHome, pickedHome },
      probeOf({ [currentHome]: observation(), [pickedHome]: observation() }),
    );

    expect(decideHomeSelection(discovery, { kind: "confirm", path: pickedHome })).toEqual({
      kind: "adopted",
      selection: { path: pickedHome, origin: "picked" },
    });
  });

  it("keeps the current selection when the user declines", () => {
    const discovery = discoveryWith(candidate("ready"));

    expect(decideHomeSelection(discovery, { kind: "decline" })).toEqual({
      kind: "kept",
      selection: { path: fixture("shell-home"), origin: "current" },
    });
  });

  it("keeps the current selection and names why for every non-ready candidate", () => {
    const refusals: readonly (readonly [Exclude<HomeStatus, "ready">, HomeRefusal])[] = [
      ["missing", "missing"],
      ["not-directory", "not-directory"],
      ["unreadable", "unreadable"],
      ["unrecognised", "unrecognised"],
      ["occupied", "occupied"],
    ];

    for (const [status, refusal] of refusals) {
      const discovery = discoveryWith(candidate(status));

      expect(
        decideHomeSelection(discovery, { kind: "confirm", path: fixture("tui-home") }),
      ).toEqual({
        kind: "refused",
        refusal,
        selection: { path: fixture("shell-home"), origin: "current" },
      });
    }
  });

  it("refuses the directory already in use", () => {
    const discovery = discoveryWith(candidate("ready", { isCurrent: true, adoptable: false }));

    expect(decideHomeSelection(discovery, { kind: "confirm", path: fixture("tui-home") })).toEqual({
      kind: "refused",
      refusal: "already-current",
      selection: { path: fixture("shell-home"), origin: "current" },
    });
  });

  it("refuses a path that was not part of the discovery", () => {
    // A page passes `candidate.path`; a hand-typed or stale path must not be
    // adopted just because it looks absolute.
    const discovery = discoveryWith(candidate("ready"));

    expect(
      decideHomeSelection(discovery, { kind: "confirm", path: fixture("other-home") }),
    ).toEqual({
      kind: "refused",
      refusal: "not-offered",
      selection: { path: fixture("shell-home"), origin: "current" },
    });
    expect(
      decideHomeSelection(discoveryWith(null), {
        kind: "confirm",
        path: fixture("tui-home"),
      }),
    ).toEqual({
      kind: "refused",
      refusal: "not-offered",
      selection: { path: fixture("shell-home"), origin: "current" },
    });
  });

  it("matches the candidate the page rendered, even when standard and picked share a path", () => {
    // The standard view is found first; either way the selection names the same
    // directory, and the origin is the first input that offered it.
    const shared = candidate("ready");
    const picked = candidate("ready", { origin: "picked" });
    const discovery = discoveryWith(shared, picked);

    expect(decideHomeSelection(discovery, { kind: "confirm", path: shared.path })).toEqual({
      kind: "adopted",
      selection: { path: shared.path, origin: "standard" },
    });
  });
});
