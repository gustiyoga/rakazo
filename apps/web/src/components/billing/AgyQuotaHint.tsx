import { useLingui } from "@lingui/react/macro";
import type { AgyAccountUsage, AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import type { AgyQuotaPair } from "./agy-usage-query";
import { agyQuotaPairs, useAgyUsageQuery } from "./agy-usage-query";

function resetLabel(entry: AgyUsageEntry, locale: string): string | null {
  if (!entry.resetsAt) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(entry.resetsAt),
  );
}

function minutesSince(fetchedAt: string | null | undefined, now: number): number | null {
  if (!fetchedAt) return null;
  const at = Date.parse(fetchedAt);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.round((now - at) / 60_000));
}

function activeReading(data: AgyUsage): {
  name?: string;
  status: string;
  entries: AgyUsageEntry[];
  fetchedAt: string | null;
} {
  const active: AgyAccountUsage | undefined = data.accounts?.find((account) => account.active);
  return active ?? data;
}

function QuotaValue({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">—</span>;
  const left = Math.round(value);
  return <span className={`tabular-nums ${left <= 20 ? "text-destructive" : ""}`}>{left}</span>;
}

function QuotaPair({ abbr, pair, label }: { abbr: string; pair: AgyQuotaPair; label: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1">
      <span className="sr-only">{label}</span>
      <span className="text-muted-foreground" aria-hidden="true">
        {abbr}
      </span>
      <QuotaValue value={pair.weekly} />
      <span className="text-muted-foreground">·</span>
      <QuotaValue value={pair.fiveHour} />
    </span>
  );
}

/** Compact remaining-quota control for the sidebar; hidden when the user cannot see it. */
export function AgyQuotaHint({
  mini = false,
  onOpenUsage,
  now = Date.now,
}: {
  mini?: boolean;
  onOpenUsage: () => void;
  now?: () => number;
}) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const { data, isError, queryKey, queries } = useAgyUsageQuery();
  const [refreshing, setRefreshing] = useState(false);
  if (isError || !data || data.status === "disabled") return null;
  const reading = activeReading(data);
  const name = reading.name;
  const pairs = agyQuotaPairs(reading.entries);
  const hasPairs =
    pairs.gemini.weekly !== null ||
    pairs.gemini.fiveHour !== null ||
    pairs.claude.weekly !== null ||
    pairs.claude.fiveHour !== null;
  if (reading.status === "error" && reading.entries.length === 0 && !name) return null;
  if (!hasPairs && !name) return null;
  const label = name ? t`Antigravity quota for ${name}` : t`Antigravity quota`;
  const geminiLabel = t`Gemini weekly and five-hour remaining`;
  const claudeLabel = t`Claude and GPT weekly and five-hour remaining`;
  const minutes = minutesSince(reading.fetchedAt, now());
  const relative =
    minutes !== null && minutes >= 1
      ? new Intl.RelativeTimeFormat(i18n.locale, { numeric: "always" }).format(-minutes, "minute")
      : null;
  const checked = minutes === null ? null : relative ? t`Checked ${relative}` : t`Checked just now`;

  const refreshActive = async () => {
    if (!name) return;
    setRefreshing(true);
    try {
      queryClient.setQueryData(queryKey, await queries.usage.agy.call({ account: name }));
    } finally {
      setRefreshing(false);
    }
  };

  const pairsBlock = (
    <span className={`flex flex-col ${mini ? "items-center leading-none" : "items-start gap-0"}`}>
      <QuotaPair abbr="G" pair={pairs.gemini} label={geminiLabel} />
      <QuotaPair abbr="C" pair={pairs.claude} label={claudeLabel} />
    </span>
  );

  return (
    <div
      data-testid="agy-quota-hint"
      className={mini ? "flex justify-center px-1 pb-1" : "flex items-start gap-0.5 px-2.5 pb-1"}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size={mini ? "icon-sm" : "sm"}
              aria-label={label}
              onClick={onOpenUsage}
              className={
                mini
                  ? // off-scale: the sidebar badge must stay tiny
                    "h-auto min-h-8 flex-col gap-0 px-0.5 py-0.5 text-[10px] leading-tight"
                  : "h-auto min-w-0 flex-1 flex-col items-stretch gap-0.5 px-2 py-1"
              }
            >
              {mini ? (
                pairsBlock
              ) : (
                <>
                  <span
                    data-testid="agy-hint-name"
                    className="min-w-0 truncate text-start text-body-sm text-foreground"
                  >
                    {name ?? t`Antigravity quota`}
                  </span>
                  <span className="flex flex-wrap gap-x-2 text-label">{pairsBlock}</span>
                </>
              )}
            </Button>
          }
        />
        <TooltipContent
          side={mini ? "right" : "top"}
          arrow={!mini}
          className="flex max-w-72 flex-col items-stretch gap-1.5 py-2"
        >
          {name ? <div className="text-label font-medium text-background">{name}</div> : null}
          {reading.entries.length ? (
            reading.entries.map((entry) => {
              const reset = resetLabel(entry, i18n.locale);
              return (
                <div key={`${entry.group}:${entry.limit}`} className="min-w-0 text-label">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate">
                      {entry.group} · {entry.limit}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {Math.round(entry.percentRemaining)}%
                    </span>
                  </div>
                  {reset ? <div className="truncate opacity-80">{t`Resets ${reset}`}</div> : null}
                </div>
              );
            })
          ) : (
            <div className="text-label opacity-80">
              <span>{t`Not yet read.`}</span>
            </div>
          )}
          {checked ? (
            <div data-testid="agy-quota-checked" className="text-label opacity-80">
              {t`Checked ${checked}`}
            </div>
          ) : null}
        </TooltipContent>
      </Tooltip>
      {mini || !name ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          data-testid="agy-hint-refresh"
          aria-label={t`Refresh ${name} quota`}
          disabled={refreshing}
          className="mt-0.5 shrink-0"
          onClick={() => void refreshActive()}
        >
          <RefreshCw className={refreshing ? "animate-spin" : undefined} aria-hidden />
        </Button>
      )}
    </div>
  );
}
