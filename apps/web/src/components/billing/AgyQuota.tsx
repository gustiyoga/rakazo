import { Trans, useLingui } from "@lingui/react/macro";
import type { AgyAccountUsage, AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import { Badge, Button, Progress, SectionHeading } from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { applyAgyAccounts, useAgyUsageQuery } from "./agy-usage-query";

function groupEntries(entries: AgyUsageEntry[]) {
  const groups = new Map<string, AgyUsageEntry[]>();
  for (const entry of entries) groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry]);
  return [...groups];
}

function QuotaRow({ entry }: { entry: AgyUsageEntry }) {
  const { t, i18n } = useLingui();
  const left = Math.round(entry.percentRemaining);
  const reset = entry.resetsAt
    ? new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(entry.resetsAt),
      )
    : null;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-body-sm">
        <span className="truncate text-muted-foreground">{entry.limit}</span>
        <span className="tabular-nums text-foreground">{t`${left}% left`}</span>
      </div>
      <Progress
        value={left}
        aria-label={entry.limit}
        className="mt-1.5 [&_[data-slot=progress-indicator]]:bg-link"
      />
      {reset ? (
        <p className="mt-1.5 truncate text-label text-muted-foreground">{t`Resets ${reset}`}</p>
      ) : null}
    </div>
  );
}

/** One reading's allowances by model group, or why they could not be read. */
function QuotaReading({
  reading,
}: {
  reading: { status: string; entries: AgyUsageEntry[]; message: string | null } | undefined;
}) {
  const { t } = useLingui();
  if (reading?.status === "error") {
    return (
      <p className="px-4 py-3 text-body text-destructive" role="alert">
        {reading.message ?? t`The quota could not be read.`}
      </p>
    );
  }
  if (reading?.message && (reading.entries?.length ?? 0) === 0) {
    return <p className="px-4 py-3 text-body text-muted-foreground">{reading.message}</p>;
  }
  return (
    <div className="divide-y divide-border">
      {groupEntries(reading?.entries ?? []).map(([group, entries]) => (
        <div key={group} className="px-4 py-3">
          <div className="mb-2.5 text-body font-medium text-foreground">{group}</div>
          <div className="grid grid-cols-2 gap-x-5 gap-y-3">
            {entries.map((entry) => (
              <QuotaRow key={entry.limit} entry={entry} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** One Google account folder: its quota, whether bots run on it, and a way to make them. */
function AccountQuota({
  account,
  switching,
  refreshing,
  onActivate,
  onRefresh,
}: {
  account: AgyAccountUsage;
  switching: boolean;
  refreshing: boolean;
  onActivate: (name: string) => void;
  onRefresh: (name: string) => void;
}) {
  const { t } = useLingui();
  const name = account.name;
  return (
    <div data-testid={`agy-account-${name}`} className="border-t border-border">
      <div className="flex items-center justify-between gap-3 px-4 pt-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body font-medium text-foreground">{account.name}</span>
            {account.active ? (
              <Badge variant="secondary">
                <Trans>Active</Trans>
              </Badge>
            ) : null}
          </div>
          {account.email ? (
            <div className="truncate text-body-sm text-muted-foreground">{account.email}</div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid={`agy-refresh-${account.name}`}
            aria-label={t`Refresh ${name} quota`}
            disabled={refreshing || !account.signedIn}
            onClick={() => onRefresh(account.name)}
          >
            <RefreshCw className={refreshing ? "animate-spin" : undefined} aria-hidden />
          </Button>
          {account.active ? null : (
            <Button
              variant="outline"
              size="sm"
              data-testid={`agy-activate-${account.name}`}
              disabled={!account.signedIn || switching}
              onClick={() => onActivate(account.name)}
            >
              <Trans>Use for all bots</Trans>
            </Button>
          )}
        </div>
      </div>
      {account.signedIn ? (
        <QuotaReading reading={account} />
      ) : (
        <p className="px-4 py-3 text-body text-muted-foreground">
          <Trans>Not signed in. Sign this account in on the server to use it.</Trans>
        </p>
      )}
    </div>
  );
}

/** What the Antigravity CLI on this server has left; absent on deployments that don't run it. */
export function AgyQuota() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const { data, isPending, isError, queryKey, queries } = useAgyUsageQuery();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshingAccount, setRefreshingAccount] = useState<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState<string | null>(null);

  if (data?.status === "disabled") return null;
  // A member who may not see it (403) gets no card rather than an error.
  if (isError && !data) return null;

  const refresh = async () => {
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      queryClient.setQueryData(queryKey, await queries.usage.agy.call({ refresh: true }));
    } catch {
      setRefreshFailed(true);
    } finally {
      setRefreshing(false);
    }
  };

  const refreshAccount = async (name: string) => {
    setRefreshingAccount(name);
    setRefreshFailed(false);
    try {
      queryClient.setQueryData(queryKey, await queries.usage.agy.call({ account: name }));
    } catch {
      setRefreshFailed(true);
    } finally {
      setRefreshingAccount(null);
    }
  };

  const activate = async (name: string) => {
    setSwitching(true);
    setSwitchFailed(null);
    try {
      const listed = await queries.usage.agySetActive.call({ name });
      // Flip the active flag on the cached reading so the card and sidebar badge update
      // immediately, without starting a new quota walk.
      queryClient.setQueryData(queryKey, (current: AgyUsage | undefined) =>
        current ? applyAgyAccounts(current, listed) : current,
      );
    } catch (error) {
      setSwitchFailed(
        error instanceof Error && error.message
          ? error.message
          : t`The account could not be switched.`,
      );
      setSwitching(false);
      return;
    }
    setSwitching(false);
  };

  const requested = data?.requestedAccount;
  const activeAccount = data?.accounts?.find((account) => account.active);
  const activeName = activeAccount?.name;
  const activeEmail = activeAccount?.email;
  const fetchedAt = data?.fetchedAt
    ? new Intl.DateTimeFormat(i18n.locale, { timeStyle: "short" }).format(new Date(data.fetchedAt))
    : null;

  return (
    <div data-testid="agy-quota" className="mb-3 rounded-xl border border-border">
      <div className="flex items-center justify-between gap-3 px-4 pt-3">
        <SectionHeading variant="label">
          <Trans>Antigravity quota</Trans>
        </SectionHeading>
        <div className="flex items-center gap-2">
          {fetchedAt ? (
            <span className="text-label text-muted-foreground">{t`Updated ${fetchedAt}`}</span>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="agy-refresh-all"
            aria-label={t`Refresh Antigravity quota`}
            disabled={refreshing || isPending}
            onClick={() => void refresh()}
          >
            <RefreshCw className={refreshing ? "animate-spin" : undefined} aria-hidden />
          </Button>
        </div>
      </div>
      {isPending ? (
        <p className="px-4 py-3 text-body text-muted-foreground" role="status">
          <Trans>Reading the quota…</Trans>
        </p>
      ) : data?.accounts?.length ? (
        <div className="mt-3">
          {activeAccount ? (
            <p data-testid="agy-active-account" className="px-4 pb-3 text-body-sm text-foreground">
              {activeEmail ? t`Active: ${activeName} (${activeEmail})` : t`Active: ${activeName}`}
            </p>
          ) : null}
          {requested ? (
            <p className="px-4 pb-3 text-body-sm text-muted-foreground" role="status">
              {t`${requested} is not signed in, so bots use the first signed-in account.`}
            </p>
          ) : null}
          {data.accounts.map((account) => (
            <AccountQuota
              key={account.name}
              account={account}
              switching={switching}
              refreshing={refreshingAccount === account.name}
              onActivate={(name) => void activate(name)}
              onRefresh={(name) => void refreshAccount(name)}
            />
          ))}
        </div>
      ) : (
        <QuotaReading reading={data} />
      )}
      {switchFailed ? (
        <p className="px-4 pb-3 text-body-sm text-destructive" role="alert">
          {switchFailed}
        </p>
      ) : null}
      {refreshFailed ? (
        <p className="px-4 pb-3 text-body-sm text-destructive" role="alert">
          <Trans>Refreshing failed. Showing the last reading.</Trans>
        </p>
      ) : null}
    </div>
  );
}
