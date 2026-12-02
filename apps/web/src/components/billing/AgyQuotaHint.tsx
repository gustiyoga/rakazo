import { useLingui } from "@lingui/react/macro";
import type { AgyAccountUsage, AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@rakazo/ui-web";
import { agyHeadlinePercent, useAgyUsageQuery } from "./agy-usage-query";

function resetLabel(entry: AgyUsageEntry, locale: string): string | null {
  if (!entry.resetsAt) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(entry.resetsAt),
  );
}

function activeReading(data: AgyUsage): {
  name?: string;
  status: string;
  entries: AgyUsageEntry[];
} {
  const active: AgyAccountUsage | undefined = data.accounts?.find((account) => account.active);
  return active ?? data;
}

/** Compact remaining-quota control for the sidebar; hidden when the user cannot see it. */
export function AgyQuotaHint({
  mini = false,
  onOpenUsage,
}: {
  mini?: boolean;
  onOpenUsage: () => void;
}) {
  const { t, i18n } = useLingui();
  const { data, isError } = useAgyUsageQuery();
  if (isError || !data || data.status === "disabled") return null;
  const reading = activeReading(data);
  if (reading.status === "error" && reading.entries.length === 0) return null;
  const name = reading.name;
  const remaining = agyHeadlinePercent(reading.entries);
  if (remaining === null) return null;
  const left = Math.round(remaining);
  const low = left <= 20;
  const label = name ? t`Antigravity quota for ${name}` : t`Antigravity quota`;

  return (
    <div
      data-testid="agy-quota-hint"
      className={mini ? "flex justify-center px-1 pb-1" : "px-2.5 pb-1"}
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
                  ? "flex-col gap-0 px-1 text-label"
                  : "h-auto w-full flex-col items-stretch gap-1 px-2.5 py-1.5"
              }
            >
              {mini ? (
                <span className={`tabular-nums ${low ? "text-destructive" : "text-foreground"}`}>
                  {left}%
                </span>
              ) : (
                <>
                  <span className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-body-sm text-foreground">
                      {name ?? t`Antigravity quota`}
                    </span>
                    <span
                      className={`shrink-0 tabular-nums text-body-sm ${low ? "text-destructive" : "text-muted-foreground"}`}
                    >
                      {t`${left}% left`}
                    </span>
                  </span>
                  <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className={`block h-full ${low ? "bg-destructive" : "bg-link"}`}
                      style={{ width: `${left}%` }}
                    />
                  </span>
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
          {reading.entries.map((entry) => {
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
          })}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
