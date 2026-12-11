/**
 * The workspace channels' request narrowing.
 *
 * The route forwards a body to the engine client, so a body with a wrong type is a
 * caller bug the client's refusal cannot describe. These cases pin that each
 * channel refuses it here, before any engine call, while leaving the absolute-path
 * and depth rules where they live: in the client.
 */

import { describe, expect, it } from "vitest";

import {
  WORKSPACE_TREE_CHANNELS,
  readWorkspaceFileRequest,
  readWorkspaceListProbeRequest,
  readWorkspaceTreeRequest,
} from "../workspace-tree.js";

describe("the workspace channels", () => {
  it("names one subtree read, one file read and one listing probe", () => {
    expect(WORKSPACE_TREE_CHANNELS).toEqual({
      tree: "bridge:control.workspace.tree",
      file: "bridge:control.workspace.file",
      list: "bridge:control.workspace.list",
    });
  });
});

describe("readWorkspaceTreeRequest", () => {
  it("reads a path alone", () => {
    expect(readWorkspaceTreeRequest({ path: "D:/work" })).toEqual({ path: "D:/work" });
  });

  it("keeps a positive whole depth", () => {
    expect(readWorkspaceTreeRequest({ path: "/work", depth: 1 })).toEqual({
      path: "/work",
      depth: 1,
    });
  });

  it("refuses a missing or blank path", () => {
    expect(readWorkspaceTreeRequest({})).toBeNull();
    expect(readWorkspaceTreeRequest({ path: "" })).toBeNull();
    expect(readWorkspaceTreeRequest({ path: "   " })).toBeNull();
  });

  it("refuses a depth that is not a positive whole number", () => {
    expect(readWorkspaceTreeRequest({ path: "/work", depth: 0 })).toBeNull();
    expect(readWorkspaceTreeRequest({ path: "/work", depth: 1.5 })).toBeNull();
    expect(readWorkspaceTreeRequest({ path: "/work", depth: "2" })).toBeNull();
  });

  it("refuses anything that is not a record", () => {
    expect(readWorkspaceTreeRequest(undefined)).toBeNull();
    expect(readWorkspaceTreeRequest([])).toBeNull();
    expect(readWorkspaceTreeRequest("D:/work")).toBeNull();
  });
});

describe("readWorkspaceFileRequest", () => {
  it("reads a path alone as text", () => {
    expect(readWorkspaceFileRequest({ path: "/work/a.md" })).toEqual({ path: "/work/a.md" });
  });

  it("keeps either stated encoding", () => {
    expect(readWorkspaceFileRequest({ path: "/a", encoding: "utf8" })).toEqual({
      path: "/a",
      encoding: "utf8",
    });
    expect(readWorkspaceFileRequest({ path: "/a", encoding: "base64" })).toEqual({
      path: "/a",
      encoding: "base64",
    });
  });

  it("refuses an encoding this channel does not send", () => {
    expect(readWorkspaceFileRequest({ path: "/a", encoding: "hex" })).toBeNull();
    expect(readWorkspaceFileRequest({ path: "/a", encoding: null })).toBeNull();
  });

  it("refuses a blank path and a non-record body", () => {
    expect(readWorkspaceFileRequest({ path: "" })).toBeNull();
    expect(readWorkspaceFileRequest(null)).toBeNull();
  });
});

describe("the home a request names", () => {
  it("carries the renderer's opaque home token on any of the three reads", () => {
    expect(readWorkspaceTreeRequest({ path: "src", home: "dh-0123456789abcdef" })).toEqual({
      path: "src",
      home: "dh-0123456789abcdef",
    });
    expect(readWorkspaceFileRequest({ path: "a.md", home: "dh-0123456789abcdef" })).toEqual({
      path: "a.md",
      home: "dh-0123456789abcdef",
    });
    expect(readWorkspaceListProbeRequest({ path: "src", home: "dh-0123456789abcdef" })).toEqual({
      path: "src",
      home: "dh-0123456789abcdef",
    });
  });

  it("refuses a home that is present but unreadable, rather than treating it as absent", () => {
    for (const home of [7, "", "   ", null, {}]) {
      expect(readWorkspaceTreeRequest({ path: "src", home })).toBeNull();
      expect(readWorkspaceFileRequest({ path: "a.md", home })).toBeNull();
      expect(readWorkspaceListProbeRequest({ path: "src", home })).toBeNull();
    }
  });
});

describe("readWorkspaceListProbeRequest", () => {
  it("reads a path alone", () => {
    expect(readWorkspaceListProbeRequest({ path: "src" })).toEqual({ path: "src" });
  });

  it("refuses a blank path and a non-record body", () => {
    expect(readWorkspaceListProbeRequest({ path: "" })).toBeNull();
    expect(readWorkspaceListProbeRequest(null)).toBeNull();
    expect(readWorkspaceListProbeRequest([])).toBeNull();
  });
});
