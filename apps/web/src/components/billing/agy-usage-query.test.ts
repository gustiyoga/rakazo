import { expect, it } from "vitest";
import { agyHeadlinePercent } from "./agy-usage-query";

const entry = (group: string, limit: string, percentRemaining: number) => ({
  group,
  limit,
  percentRemaining,
  resetsAt: null,
});

it("uses the tighter of the Gemini weekly and five-hour remainders", () => {
  expect(
    agyHeadlinePercent([
      entry("Gemini Models", "Weekly Limit", 97),
      entry("Gemini Models", "Five Hour Limit", 40),
      entry("Claude and GPT models", "Weekly Limit", 10),
    ]),
  ).toBe(40);
});

it("falls back to the tightest of any allowance when Gemini is missing", () => {
  expect(
    agyHeadlinePercent([
      entry("Claude and GPT models", "Weekly Limit", 90),
      entry("Claude and GPT models", "Five Hour Limit", 12),
    ]),
  ).toBe(12);
});

it("returns null without any allowances", () => {
  expect(agyHeadlinePercent([])).toBeNull();
});
