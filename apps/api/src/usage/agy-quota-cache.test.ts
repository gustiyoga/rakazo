import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGY_QUOTA_CACHE_FILE,
  loadAgyQuotaCache,
  parseAgyQuotaCache,
  saveAgyQuotaCache,
} from "./agy-quota-cache.js";

const reading = {
  name: "main",
  email: "main@example.com",
  status: "ok" as const,
  entries: [
    {
      group: "Gemini Models",
      limit: "Weekly Limit",
      percentRemaining: 97,
      resetsAt: "2026-12-08T15:40:33.000Z",
    },
  ],
  checkedAt: "2026-12-02T02:00:00.000Z",
  message: null,
};

describe("parseAgyQuotaCache", () => {
  it("keeps only quota fields and drops token-like properties", () => {
    const parsed = parseAgyQuotaCache({
      version: 1,
      token: "secret",
      accounts: [{ ...reading, token: "secret", refresh_token: "nope" }],
    });
    expect(parsed).toEqual({ version: 1, accounts: [reading] });
    expect(JSON.stringify(parsed)).not.toContain("token");
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });

  it("ignores an unknown version, a non-object, and an invalid account name", () => {
    expect(parseAgyQuotaCache({ version: 2, accounts: [reading] })).toBeNull();
    expect(parseAgyQuotaCache(null)).toBeNull();
    expect(parseAgyQuotaCache({ version: 1, accounts: [{ ...reading, name: "../etc" }] })).toEqual({
      version: 1,
      accounts: [],
    });
  });
});

describe("loadAgyQuotaCache", () => {
  it("returns null for a missing or unreadable file", () => {
    expect(loadAgyQuotaCache("/nonexistent/agy-accounts")).toBeNull();
  });

  it("returns null for corrupt JSON without throwing", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-cache-"));
    writeFileSync(join(root, AGY_QUOTA_CACHE_FILE), "{ nope");
    expect(loadAgyQuotaCache(root)).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });
});

describe("saveAgyQuotaCache", () => {
  it("round-trips a reading and does not write unknown fields", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-cache-"));
    saveAgyQuotaCache(root, { version: 1, accounts: [reading] });
    expect(loadAgyQuotaCache(root)).toEqual({ version: 1, accounts: [reading] });
    rmSync(root, { recursive: true, force: true });
  });
});
