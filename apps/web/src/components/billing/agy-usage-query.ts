import type { AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import type { QueryKey } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import type { SpaceQueries } from "../../lib/query/query";
import { useSpaceQueries } from "../../lib/query/query";

/** How often the web app asks again; the API also keeps each reading for a minute. */
export const AGY_USAGE_POLL_MS = 5 * 60_000;

export interface AgyUsageQuery {
  data: AgyUsage | undefined;
  isPending: boolean;
  isError: boolean;
  queryKey: QueryKey;
  queries: SpaceQueries;
}

/** The shared Antigravity quota query: cache, a slow poll, and a focus refetch when stale. */
export function useAgyUsageQuery(): AgyUsageQuery {
  const queries = useSpaceQueries();
  const options = queries.usage.agy.queryOptions({ input: {} });
  const { data, isPending, isError } = useQuery({
    ...options,
    staleTime: AGY_USAGE_POLL_MS,
    refetchInterval: AGY_USAGE_POLL_MS,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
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
