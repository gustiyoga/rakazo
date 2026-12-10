import type { AgyAccounts, AgyAccountUsage, AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import type { QueryKey } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import type { SpaceQueries } from "../../lib/query/query";
import { useSpaceQueries } from "../../lib/query/query";

export interface AgyUsageQuery {
  data: AgyUsage | undefined;
  isPending: boolean;
  isError: boolean;
  queryKey: QueryKey;
  queries: SpaceQueries;
}

/** The shared Antigravity quota query: one load, then only manual refreshes. */
export function useAgyUsageQuery(): AgyUsageQuery {
  const queries = useSpaceQueries();
  const options = queries.usage.agy.queryOptions({ input: {} });
  const { data, isPending, isError } = useQuery({
    ...options,
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    retry: false,
  });
  return { data, isPending, isError, queryKey: options.queryKey, queries };
}

/** The tightest Gemini weekly or five-hour remainder, else the tightest of any allowance. */
export function agyHeadlinePercent(entries: AgyUsageEntry[]): number | null {
  const gemini = entries.filter((entry) => entry.group === "Gemini Models");
  const pool = gemini.length > 0 ? gemini : entries;
  if (pool.length === 0) return null;
  return Math.min(...pool.map((entry) => entry.percentRemaining));
}

export type AgyQuotaPair = { weekly: number | null; fiveHour: number | null };

function percentFor(entries: AgyUsageEntry[], group: string, limit: string): number | null {
  const entry = entries.find((candidate) => candidate.group === group && candidate.limit === limit);
  return entry ? entry.percentRemaining : null;
}

/** The four standard Antigravity allowances, or null for any the CLI did not report. */
export function agyQuotaPairs(entries: AgyUsageEntry[]): {
  gemini: AgyQuotaPair;
  claude: AgyQuotaPair;
} {
  return {
    gemini: {
      weekly: percentFor(entries, "Gemini Models", "Weekly Limit"),
      fiveHour: percentFor(entries, "Gemini Models", "Five Hour Limit"),
    },
    claude: {
      weekly: percentFor(entries, "Claude and GPT models", "Weekly Limit"),
      fiveHour: percentFor(entries, "Claude and GPT models", "Five Hour Limit"),
    },
  };
}

/**
 * Applies a newly saved active account to a cached quota reading, without starting a CLI run.
 * The newly active account keeps its last reading, or empty entries if it has never been read.
 */
export function applyAgyAccounts(usage: AgyUsage, listed: AgyAccounts): AgyUsage {
  const previous = new Map((usage.accounts ?? []).map((account) => [account.name, account]));
  const accounts: AgyAccountUsage[] = listed.accounts.map((account) => {
    const reading = previous.get(account.name);
    return {
      ...account,
      status: reading?.status ?? "ok",
      entries: reading?.entries ?? [],
      fetchedAt: reading?.fetchedAt ?? null,
      message: reading?.message ?? null,
    };
  });
  const active = accounts.find((account) => account.active);
  return {
    status: active?.status ?? (accounts.length ? "error" : usage.status),
    entries: active?.entries ?? [],
    fetchedAt: active?.fetchedAt ?? null,
    message: active ? active.message : "No Antigravity account is signed in.",
    accounts,
    requestedAccount: listed.requestedAccount,
  };
}
