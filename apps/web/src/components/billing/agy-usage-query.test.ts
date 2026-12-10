import type { AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { agyHeadlinePercent, agyQuotaPairs, applyAgyAccounts } from "./agy-usage-query";

const entry = (group: string, limit: string, percentRemaining: number): AgyUsageEntry => ({
  group,
  limit,
  percentRemaining,
  resetsAt: null,
});

const geminiWeekly = entry("Gemini Models", "Weekly Limit", 97);
const geminiFive = entry("Gemini Models", "Five Hour Limit", 40);
const claudeWeekly = entry("Claude and GPT models", "Weekly Limit", 90);
const claudeFive = entry("Claude and GPT models", "Five Hour Limit", 12);

it("uses the tighter of the Gemini weekly and five-hour remainders", () => {
  expect(agyHeadlinePercent([geminiWeekly, geminiFive, claudeWeekly])).toBe(40);
});

it("falls back to the tightest of any allowance when Gemini is missing", () => {
  expect(agyHeadlinePercent([claudeWeekly, claudeFive])).toBe(12);
});

it("returns null without any allowances", () => {
  expect(agyHeadlinePercent([])).toBeNull();
});

it("picks the four standard Gemini and Claude allowances", () => {
  expect(agyQuotaPairs([geminiWeekly, geminiFive, claudeWeekly, claudeFive])).toEqual({
    gemini: { weekly: 97, fiveHour: 40 },
    claude: { weekly: 90, fiveHour: 12 },
  });
  expect(agyQuotaPairs([])).toEqual({
    gemini: { weekly: null, fiveHour: null },
    claude: { weekly: null, fiveHour: null },
  });
});

it("flips the active account on a cached reading without changing the stored quotas", () => {
  const usage: AgyUsage = {
    status: "ok",
    fetchedAt: "2026-12-02T02:00:00.000Z",
    message: null,
    entries: [geminiWeekly],
    accounts: [
      {
        name: "main",
        signedIn: true,
        active: true,
        email: "main@example.com",
        status: "ok",
        fetchedAt: "2026-12-02T02:00:00.000Z",
        message: null,
        entries: [geminiWeekly],
      },
      {
        name: "work",
        signedIn: true,
        active: false,
        email: "work@example.com",
        status: "ok",
        fetchedAt: "2026-12-02T02:00:00.000Z",
        message: null,
        entries: [geminiFive],
      },
    ],
    requestedAccount: null,
  };
  const next = applyAgyAccounts(usage, {
    accounts: [
      { name: "main", signedIn: true, active: false, email: "main@example.com" },
      { name: "work", signedIn: true, active: true, email: "work@example.com" },
    ],
    requestedAccount: null,
  });
  expect(next.accounts?.map((account) => ({ name: account.name, active: account.active }))).toEqual(
    [
      { name: "main", active: false },
      { name: "work", active: true },
    ],
  );
  expect(next.entries).toEqual([geminiFive]);
  expect(next.accounts?.find((account) => account.name === "main")?.entries).toEqual([
    geminiWeekly,
  ]);
});
