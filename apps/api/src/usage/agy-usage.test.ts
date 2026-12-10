import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  AGY_QUOTA_CACHE_FILE,
  AGY_QUOTA_CACHE_MAX_BYTES,
  loadAgyQuotaCache,
} from "./agy-quota-cache.js";
import {
  AGY_ACCOUNT_GAP_MS,
  createAgyAccountsUsageReader,
  createAgyUsageReader,
  findAgyBinary,
  parseAgyUsage,
  readAgyAccounts,
} from "./agy-usage.js";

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

describe("createAgyAccountsUsageReader", () => {
  const binaryPath = process.execPath;

  function accountsRoot(accounts: Record<string, boolean>) {
    const root = mkdtempSync(join(tmpdir(), "agy-accounts-"));
    for (const [name, signedIn] of Object.entries(accounts)) {
      const cli = join(root, name, ".gemini", "antigravity-cli");
      mkdirSync(cli, { recursive: true });
      if (signedIn) writeFileSync(join(cli, "antigravity-oauth-token"), "x");
    }
    return root;
  }

  it("reads the server user's own sign-in while there are no account folders", async () => {
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: "/nonexistent/agy" }, gapMs: 0 },
    );
    const unused = await reader.get();
    expect(unused.status).toBe("ok");
    expect(unused.message).toBe("Not checked yet.");
    expect(unused.accounts).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    const usage = await reader.get(true);
    expect(usage.status).toBe("ok");
    expect(usage.accounts).toBeUndefined();
    expect(run).toHaveBeenCalledWith(binaryPath, undefined);
  });

  it("reads every signed-in account with its folder as HOME, and none that is signed out", async () => {
    const root = accountsRoot({ main: true, spare: false, work: true });
    const env = { ANTIGRAVITY_ACCOUNTS_DIR: root };
    writeFileSync(join(root, ".active"), "work\n");
    const run = vi.fn(async (_binary: string, account?: { name: string }) =>
      account?.name === "work" ? SAMPLE.replace("97%", "40%") : SAMPLE,
    );
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env, gapMs: 0 },
    );
    const usage = await reader.get(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.map(([, account]) => account?.name)).toEqual(["main", "work"]);
    expect(
      usage.accounts?.map(({ name, signedIn, active, status, email }) => ({
        name,
        signedIn,
        active,
        status,
        email,
      })),
    ).toEqual([
      { name: "main", signedIn: true, active: false, status: "ok", email: null },
      { name: "spare", signedIn: false, active: false, status: "error", email: null },
      { name: "work", signedIn: true, active: true, status: "ok", email: null },
    ]);
    // The top-level reading is the active account's.
    expect(usage.entries[0]?.percentRemaining).toBe(40);
    expect(usage.requestedAccount).toBeNull();
    // Each account keeps its own one-minute cache.
    await reader.get();
    expect(run).toHaveBeenCalledTimes(2);
    rmSync(root, { recursive: true, force: true });
  });

  it("names the saved account when it is signed out and another runs the bots", () => {
    const root = accountsRoot({ main: true, work: false });
    writeFileSync(join(root, ".active"), "work\n");
    expect(readAgyAccounts({ ANTIGRAVITY_ACCOUNTS_DIR: root })).toEqual({
      accounts: [
        { name: "main", signedIn: true, active: true, email: null },
        { name: "work", signedIn: false, active: false, email: null },
      ],
      requestedAccount: "work",
    });
    rmSync(root, { recursive: true, force: true });
  });

  it("includes each account's Google address when the sign-in records one", () => {
    const root = accountsRoot({ main: true, work: true });
    writeFileSync(
      join(root, "main", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: "secret", id_token_email: "main@example.com" }),
    );
    writeFileSync(
      join(root, "work", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: "secret", id_token_email: "work@example.com" }),
    );
    expect(readAgyAccounts({ ANTIGRAVITY_ACCOUNTS_DIR: root }).accounts).toEqual([
      { name: "main", signedIn: true, active: true, email: "main@example.com" },
      { name: "work", signedIn: true, active: false, email: "work@example.com" },
    ]);
    rmSync(root, { recursive: true, force: true });
  });

  it("reads signed-in accounts one at a time, with a pause between CLI runs", async () => {
    const root = accountsRoot({ main: true, spare: false, work: true });
    let concurrent = 0;
    let maxConcurrent = 0;
    const run = vi.fn(async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await Promise.resolve();
      concurrent -= 1;
      return SAMPLE;
    });
    const sleep = vi.fn(async () => undefined);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, sleep },
    );
    await reader.get(true);
    expect(maxConcurrent).toBe(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(AGY_ACCOUNT_GAP_MS);
    // A later look uses the one-minute cache and does not wait or run again.
    await reader.get();
    expect(run).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    rmSync(root, { recursive: true, force: true });
  });

  it("an explicit refresh still walks accounts one at a time, and shares one walk", async () => {
    const root = accountsRoot({ main: true, work: true });
    const sleep = vi.fn(async () => undefined);
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, sleep },
    );
    await reader.get(true);
    expect(run).toHaveBeenCalledTimes(2);
    await Promise.all([reader.get(true), reader.get(true)]);
    expect(run).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(2);
    rmSync(root, { recursive: true, force: true });
  });

  it("re-reads only the named account, leaving the others in cache, with no pause", async () => {
    const root = accountsRoot({ main: true, spare: false, work: true });
    writeFileSync(join(root, ".active"), "work\n");
    const run = vi.fn(async (_binary: string, account?: { name: string }) =>
      account?.name === "work" ? SAMPLE.replace("97%", "40%") : SAMPLE,
    );
    const sleep = vi.fn(async () => undefined);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, sleep },
    );
    await reader.get(true);
    expect(run).toHaveBeenCalledTimes(2);
    run.mockClear();
    sleep.mockClear();
    run.mockImplementation(async (_binary: string, account?: { name: string }) =>
      account?.name === "work" ? SAMPLE.replace("97%", "11%") : SAMPLE,
    );
    const usage = await reader.getAccount("work");
    expect(run.mock.calls.map(([, account]) => account?.name)).toEqual(["work"]);
    expect(sleep).not.toHaveBeenCalled();
    expect(
      usage.accounts?.find((account) => account.name === "work")?.entries[0]?.percentRemaining,
    ).toBe(11);
    expect(
      usage.accounts?.find((account) => account.name === "main")?.entries[0]?.percentRemaining,
    ).toBe(97);
    expect(usage.accounts?.find((account) => account.name === "spare")?.message).toBe(
      "Not signed in.",
    );
    // The top-level reading is still the active account's (work).
    expect(usage.entries[0]?.percentRemaining).toBe(11);
    rmSync(root, { recursive: true, force: true });
  });

  it("rejects a name that is not an account folder", async () => {
    const root = accountsRoot({ main: true });
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run: vi.fn().mockResolvedValue(SAMPLE), env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    await expect(reader.getAccount("nope")).rejects.toThrow(
      'There is no Antigravity account "nope".',
    );
    rmSync(root, { recursive: true, force: true });
  });

  it("shares one run per account with a walk, and never runs the same account twice at once", async () => {
    const root = accountsRoot({ main: true, work: true });
    let releaseMain!: (value: string) => void;
    const blockedMain = new Promise<string>((resolve) => {
      releaseMain = resolve;
    });
    const concurrent = new Map<string, number>();
    let overlap = 0;
    const started: string[] = [];
    const run = vi.fn(async (_binary: string, account?: { name: string }) => {
      const name = account?.name ?? "";
      started.push(name);
      concurrent.set(name, (concurrent.get(name) ?? 0) + 1);
      overlap = Math.max(overlap, concurrent.get(name) ?? 0);
      try {
        if (name === "main") return await blockedMain;
        return SAMPLE;
      } finally {
        concurrent.set(name, (concurrent.get(name) ?? 0) - 1);
      }
    });
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    const walk = reader.get(true);
    await vi.waitFor(() => expect(started).toEqual(["main"]));
    const same = reader.getAccount("main");
    const later = reader.getAccount("work");
    await vi.waitFor(() => expect(started).toEqual(["main", "work"]));
    releaseMain(SAMPLE);
    const [all, mainOnly, workOnly] = await Promise.all([walk, same, later]);
    expect(run.mock.calls.map(([, account]) => account?.name)).toEqual(["main", "work"]);
    expect(overlap).toBe(1);
    expect(all.accounts?.map((account) => account.name)).toEqual(["main", "work"]);
    expect(mainOnly.accounts?.find((account) => account.name === "main")?.status).toBe("ok");
    expect(workOnly.accounts?.find((account) => account.name === "work")?.status).toBe("ok");
    // The walk must not re-run work after the per-account refresh already did.
    expect(run).toHaveBeenCalledTimes(2);
    rmSync(root, { recursive: true, force: true });
  });

  it("an ordinary load reuses a past reading after the one-minute cache expires, without a new run", async () => {
    const root = accountsRoot({ main: true, work: true });
    let time = 1_000;
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0, now: () => time },
    );
    await reader.get(true);
    expect(run).toHaveBeenCalledTimes(2);
    time += 61_000;
    await reader.get();
    expect(run).toHaveBeenCalledTimes(2);
    await reader.get(true);
    expect(run).toHaveBeenCalledTimes(4);
    rmSync(root, { recursive: true, force: true });
  });

  it("does not start the CLI on an ordinary load when nothing has been checked", async () => {
    const root = accountsRoot({ main: true, work: true });
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    const usage = await reader.get();
    expect(run).not.toHaveBeenCalled();
    expect(
      usage.accounts?.map(({ name, message, entries }) => ({
        name,
        message,
        entries: entries.length,
      })),
    ).toEqual([
      { name: "main", message: "Not checked yet.", entries: 0 },
      { name: "work", message: "Not checked yet.", entries: 0 },
    ]);
    rmSync(root, { recursive: true, force: true });
  });

  it("writes a mode-600 cache of the last reading, without token fields, and reloads it after a restart", async () => {
    const root = accountsRoot({ main: true, work: true });
    writeFileSync(join(root, ".active"), "work\n");
    writeFileSync(
      join(root, "main", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: "secret", id_token_email: "main@example.com" }),
    );
    writeFileSync(
      join(root, "work", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: "secret", id_token_email: "work@example.com" }),
    );
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const first = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    await first.get(true);
    expect(run).toHaveBeenCalledTimes(2);
    const path = join(root, AGY_QUOTA_CACHE_FILE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain("token");
    expect(raw).not.toContain("secret");
    const saved = loadAgyQuotaCache(root);
    expect(
      saved?.accounts.map(({ name, email, checkedAt }) => ({ name, email, checkedAt })),
    ).toEqual([
      { name: "main", email: "main@example.com", checkedAt: expect.any(String) },
      { name: "work", email: "work@example.com", checkedAt: expect.any(String) },
    ]);

    const runAgain = vi.fn().mockResolvedValue(SAMPLE);
    const restarted = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run: runAgain, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    const usage = await restarted.get();
    expect(runAgain).not.toHaveBeenCalled();
    expect(usage.accounts?.find((account) => account.name === "work")?.active).toBe(true);
    expect(usage.entries[0]?.percentRemaining).toBe(97);
    expect(usage.fetchedAt).toBe(
      saved?.accounts.find((account) => account.name === "work")?.checkedAt,
    );
    expect(usage.accounts?.find((account) => account.name === "main")?.email).toBe(
      "main@example.com",
    );
    rmSync(root, { recursive: true, force: true });
  });

  it("ignores a corrupt or oversized cache file and still does not start the CLI", async () => {
    const root = accountsRoot({ main: true });
    writeFileSync(join(root, AGY_QUOTA_CACHE_FILE), "{ not json", { mode: 0o600 });
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const broken = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    const usage = await broken.get();
    expect(run).not.toHaveBeenCalled();
    expect(usage.accounts?.[0]?.message).toBe("Not checked yet.");

    writeFileSync(join(root, AGY_QUOTA_CACHE_FILE), "x".repeat(AGY_QUOTA_CACHE_MAX_BYTES + 8));
    const oversized = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    const again = await oversized.get();
    expect(run).not.toHaveBeenCalled();
    expect(again.accounts?.[0]?.message).toBe("Not checked yet.");
    rmSync(root, { recursive: true, force: true });
  });

  it("drops cache entries for account folders that no longer exist", async () => {
    const root = accountsRoot({ main: true, work: true });
    const run = vi.fn().mockResolvedValue(SAMPLE);
    const reader = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    await reader.get(true);
    expect(loadAgyQuotaCache(root)?.accounts.map((account) => account.name)).toEqual([
      "main",
      "work",
    ]);
    rmSync(join(root, "work"), { recursive: true, force: true });
    const runAgain = vi.fn().mockResolvedValue(SAMPLE);
    const restarted = createAgyAccountsUsageReader(
      { binaryPath, defaultProvider: "antigravity-cli" },
      { run: runAgain, env: { ANTIGRAVITY_ACCOUNTS_DIR: root }, gapMs: 0 },
    );
    const usage = await restarted.get();
    expect(runAgain).not.toHaveBeenCalled();
    expect(usage.accounts?.map((account) => account.name)).toEqual(["main"]);
    expect(loadAgyQuotaCache(root)?.accounts.map((account) => account.name)).toEqual(["main"]);
    expect(run).toHaveBeenCalledTimes(2);
    rmSync(root, { recursive: true, force: true });
  });
});
