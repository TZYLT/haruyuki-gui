/**
 * The memory folder: composed from the served home, the storage override and the
 * selected Agent.
 *
 * This shell serves the local backend, whose tree is `<storage>/memfs`, so the
 * folder is `<storage>/memfs/<agentId>/memory` with `<home>/lc-local-backend` as
 * the storage default. The API backend's `<home>/agents/<agentId>/memory` layout
 * is deliberately not used, and one case pins that so the two cannot be confused
 * again. The other rule worth pinning is the path safety of the Agent id: a value
 * that could make the join leave the storage tree is refused.
 */

import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LOCAL_BACKEND_DIR_NAME,
  MEMFS_DIR_NAME,
  MEMORY_DIR_NAME,
  isUsableAgentSegment,
  memoryDirectoryOf,
} from "../memory-directory.js";

/** A canonical absolute home, as `workspace.connection()` reports one. */
const HOME = "/home/haruyuki";

/** The storage default the local backend uses under a home. */
const STORAGE = join(HOME, LOCAL_BACKEND_DIR_NAME);

describe("memoryDirectoryOf: the composition", () => {
  it("names the Agent's memory directory in the local backend's memfs tree", () => {
    expect(memoryDirectoryOf({ phase: "connected", home: HOME, agentId: "agent-a" })).toEqual({
      kind: "ready",
      directory: join(STORAGE, MEMFS_DIR_NAME, "agent-a", MEMORY_DIR_NAME),
    });
  });

  it("does not use the API backend's layout", () => {
    // The API backend keeps `<home>/agents/<id>/memory`; this shell serves the
    // local backend, and opening the other tree would browse a store the running
    // engine never writes.
    const reading = memoryDirectoryOf({ phase: "connected", home: HOME, agentId: "agent-a" });

    expect(reading.kind).toBe("ready");
    expect(reading.kind === "ready" ? reading.directory : "").not.toContain("/agents/");
  });

  it("follows a storage override the environment names", () => {
    const override = "/opt/haruyuki-local-backend";

    expect(
      memoryDirectoryOf({
        phase: "connected",
        home: HOME,
        agentId: "agent-a",
        localBackendDir: override,
      }),
    ).toEqual({
      kind: "ready",
      directory: join(resolve(override), MEMFS_DIR_NAME, "agent-a", MEMORY_DIR_NAME),
    });
  });

  it("treats an empty override as absent", () => {
    expect(
      memoryDirectoryOf({
        phase: "connected",
        home: HOME,
        agentId: "agent-a",
        localBackendDir: "   ",
      }),
    ).toEqual({
      kind: "ready",
      directory: join(STORAGE, MEMFS_DIR_NAME, "agent-a", MEMORY_DIR_NAME),
    });
  });

  it("pins the directory names the local backend writes", () => {
    expect(LOCAL_BACKEND_DIR_NAME).toBe("lc-local-backend");
    expect(MEMFS_DIR_NAME).toBe("memfs");
    expect(MEMORY_DIR_NAME).toBe("memory");
  });
});

describe("memoryDirectoryOf: the refusals", () => {
  it("refuses before a child is connected", () => {
    for (const phase of ["inactive", "starting", "disconnected", "failed"]) {
      expect(memoryDirectoryOf({ phase, home: HOME, agentId: "agent-a" })).toEqual({
        kind: "unavailable",
        code: "NO_ENGINE",
      });
    }
  });

  it("refuses a home that is not an absolute directory", () => {
    for (const home of ["", "relative/home", "haruyuki"]) {
      expect(memoryDirectoryOf({ phase: "connected", home, agentId: "agent-a" })).toEqual({
        kind: "unavailable",
        code: "NO_ENGINE",
      });
    }
  });

  it("refuses without a selected Agent", () => {
    expect(memoryDirectoryOf({ phase: "connected", home: HOME, agentId: null })).toEqual({
      kind: "unavailable",
      code: "NO_AGENT",
    });
  });

  it("refuses an Agent id that would leave the storage tree", () => {
    const unusable = ["", ".", "..", "a/b", "a\\b", "C:", "C:agent", "\\\\server", "a\0b"];

    for (const agentId of unusable) {
      expect(memoryDirectoryOf({ phase: "connected", home: HOME, agentId })).toEqual({
        kind: "unavailable",
        code: "NO_AGENT",
      });
    }
  });

  it("accepts an ordinary engine id", () => {
    for (const agentId of ["agent-a", "agent_01", "Agent.2", "agent 3"]) {
      expect(isUsableAgentSegment(agentId)).toBe(true);
    }
  });
});
