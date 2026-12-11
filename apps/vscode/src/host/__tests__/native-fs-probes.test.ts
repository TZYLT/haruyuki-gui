/**
 * The two filesystem probes the native commands are given.
 *
 * The read is mocked rather than exercised on disk: the interesting cases are the
 * classified failures (`ENOENT`, `EACCES`, an error with no code), and a real
 * permission denial cannot be produced portably on every machine that runs this
 * suite. What is asserted is the classification, which is the whole of the
 * module, and that one `stat` is all it costs.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { statMock } = vi.hoisted(() => ({ statMock: vi.fn() }));

vi.mock("node:fs/promises", () => ({
  stat: (...args: unknown[]) => statMock(...args) as Promise<unknown>,
}));

import { probeMemoryFolder, probeNativeFile } from "../native-fs-probes.js";

/** A `Stats`-shaped answer; only the members the probes read are present. */
function stats(options: { readonly directory: boolean; readonly size?: number }): unknown {
  return {
    isDirectory: () => options.directory,
    isFile: () => !options.directory,
    size: options.size ?? 0,
  };
}

/** One filesystem error, as Node attaches its `code`. */
function failed(code: string | undefined): Error {
  const error = new Error(code ?? "no code") as Error & { code?: string };

  if (code !== undefined) error.code = code;

  return error;
}

beforeEach(() => {
  statMock.mockReset();
});

describe("probeMemoryFolder", () => {
  it("answers a directory", async () => {
    statMock.mockResolvedValue(stats({ directory: true }));

    await expect(probeMemoryFolder("/home/haruyuki/agents/a/memory")).resolves.toEqual({
      kind: "directory",
    });
    expect(statMock).toHaveBeenCalledWith("/home/haruyuki/agents/a/memory");
  });

  it("answers a path that exists but is not a directory", async () => {
    statMock.mockResolvedValue(stats({ directory: false, size: 3 }));

    await expect(probeMemoryFolder("/home/file")).resolves.toEqual({ kind: "not-directory" });
  });

  it("answers a missing path and a denied path apart", async () => {
    statMock.mockRejectedValueOnce(failed("ENOENT"));

    await expect(probeMemoryFolder("/missing")).resolves.toEqual({ kind: "missing" });

    statMock.mockRejectedValueOnce(failed("ENOTDIR"));

    await expect(probeMemoryFolder("/missing")).resolves.toEqual({ kind: "missing" });

    statMock.mockRejectedValueOnce(failed("EACCES"));

    await expect(probeMemoryFolder("/denied")).resolves.toEqual({ kind: "denied" });

    statMock.mockRejectedValueOnce(failed("EPERM"));

    await expect(probeMemoryFolder("/denied")).resolves.toEqual({ kind: "denied" });
  });

  it("answers an unrecognised failure as unknown", async () => {
    statMock.mockRejectedValueOnce(failed("EIO"));

    await expect(probeMemoryFolder("/odd")).resolves.toEqual({ kind: "unknown" });

    statMock.mockRejectedValueOnce(new Error("not a filesystem error"));

    await expect(probeMemoryFolder("/odd")).resolves.toEqual({ kind: "unknown" });
  });
});

describe("probeNativeFile", () => {
  it("answers a file and its size", async () => {
    statMock.mockResolvedValue(stats({ directory: false, size: 2048 }));

    await expect(probeNativeFile("/notes/a.md")).resolves.toEqual({ kind: "file", size: 2048 });
  });

  it("answers a directory as a directory", async () => {
    statMock.mockResolvedValue(stats({ directory: true }));

    await expect(probeNativeFile("/notes")).resolves.toEqual({ kind: "directory" });
  });

  it("classifies the same failures as the directory probe", async () => {
    statMock.mockRejectedValueOnce(failed("ENOENT"));

    await expect(probeNativeFile("/missing")).resolves.toEqual({ kind: "missing" });

    statMock.mockRejectedValueOnce(failed("EACCES"));

    await expect(probeNativeFile("/denied")).resolves.toEqual({ kind: "denied" });

    statMock.mockRejectedValueOnce(failed(undefined));

    await expect(probeNativeFile("/odd")).resolves.toEqual({ kind: "unknown" });
  });
});
