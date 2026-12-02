import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAgyUsageReader, findAgyBinary, parseAgyUsage } from "./agy-usage.js";

const SAMPLE = [
  "Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-08T15:40:33Z",
  "Gemini Models\tFive Hour Limit Remaining\t96%\t2026-12-02T03:51:46Z",
  "Claude and GPT models\tWeekly Limit Remaining\t90%\tnot-a-date",
  "banner line without tabs",
  "",
].join("\n");

describe("parseAgyUsage", () => {
  it("reads quota lines and skips everything else", () => {
    expect(parseAgyUsage(SAMPLE)).toEqual([
      {
        group: "Gemini Models",
        limit: "Weekly Limit",
        percentRemaining: 97,
        resetsAt: "2026-12-08T15:40:33.000Z",
      },
      {
        group: "Gemini Models",
        limit: "Five Hour Limit",
        percentRemaining: 96,
        resetsAt: "2026-12-02T03:51:46.000Z",
      },
      {
        group: "Claude and GPT models",
        limit: "Weekly Limit",
        percentRemaining: 90,
        resetsAt: null,
      },
    ]);
  });
});

describe("createAgyUsageReader", () => {
  const binaryPath = process.execPath;

  it("caches a good reading, and refresh bypasses the cache", async () => {
    const run = vi.fn().mockResolvedValue(SAMPLE);
    let time = 1_000;
    const reader = createAgyUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, now: () => time },
    );
    const first = await reader.get();
    expect(first.status).toBe("ok");
    await reader.get();
    expect(run).toHaveBeenCalledTimes(1);
    time += 61_000;
    await reader.get();
    expect(run).toHaveBeenCalledTimes(2);
    await reader.get(true);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("shares one run between simultaneous callers", async () => {
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const reader = createAgyUsageReader({ binaryPath, defaultProvider: "x" }, { run });
    await Promise.all([reader.get(true), reader.get(true)]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reports an error when the CLI fails or prints nothing useful", async () => {
    const failing = createAgyUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run: () => Promise.reject(new Error("boom")) },
    );
    expect((await failing.get()).status).toBe("error");
    const empty = createAgyUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run: () => Promise.resolve("nothing here") },
    );
    expect((await empty.get()).status).toBe("error");
  });

  it("is disabled without the CLI unless antigravity-cli is the provider", async () => {
    const binaryPath = "/nonexistent/agy";
    const run = vi.fn();
    const other = createAgyUsageReader({ binaryPath, defaultProvider: "openai" }, { run });
    expect((await other.get()).status).toBe("disabled");
    const expected = createAgyUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run },
    );
    expect((await expected.get()).status).toBe("error");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("findAgyBinary", () => {
  it("prefers PATH, then the home bin directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-"));
    mkdirSync(join(dir, ".local", "bin"), { recursive: true });
    writeFileSync(join(dir, ".local", "bin", "agy"), "#!/bin/sh\n", { mode: 0o755 });
    expect(findAgyBinary(undefined, "/nonexistent", dir)).toBe(join(dir, ".local", "bin", "agy"));
    writeFileSync(join(dir, "agy"), "#!/bin/sh\n", { mode: 0o755 });
    expect(findAgyBinary(undefined, dir, dir)).toBe(join(dir, "agy"));
    expect(findAgyBinary(undefined, "/nonexistent", "/nonexistent")).toBeNull();
  });
});
