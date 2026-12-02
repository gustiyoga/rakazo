// @vitest-environment jsdom

import type { AgyAccountUsage, AgyUsage } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type * as QueryModule from "../../lib/query/query";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { locale: "en" },
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const agy = vi.hoisted(() => ({ read: vi.fn(), call: vi.fn(), setActive: vi.fn() }));

vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof QueryModule>()),
  useSpaceQueries: () => ({
    usage: {
      agy: {
        queryOptions: () => ({ queryKey: ["agy"], queryFn: () => agy.read() }),
        call: agy.call,
      },
      agySetActive: { call: agy.setActive },
    },
  }),
}));

import { TooltipProvider } from "@rakazo/ui-web";
import { AgyQuota } from "./AgyQuota";
import { AgyQuotaHint } from "./AgyQuotaHint";

const settle = () => act(flush);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reading: AgyUsage = {
  status: "ok",
  fetchedAt: "2026-12-02T02:00:00.000Z",
  message: null,
  entries: [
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
  ],
};

async function show() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AgyQuota />
      </QueryClientProvider>,
    );
  });
  await settle();
  return { container, root };
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

it("shows each limit's share left and refreshes on request", async () => {
  agy.read.mockResolvedValue(reading);
  agy.call.mockResolvedValue({
    ...reading,
    entries: [{ ...reading.entries[0], percentRemaining: 50 }],
  });
  const { container, root } = await show();
  expect(container.textContent).toContain("Gemini Models");
  expect(container.textContent).toContain("97% left");
  expect(container.textContent).toContain("96% left");
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid=agy-refresh-all]")?.click();
  });
  await settle();
  expect(agy.call).toHaveBeenCalledWith({ refresh: true });
  expect(container.textContent).toContain("50% left");
  act(() => root.unmount());
});

it("shows nothing when the deployment does not run agy", async () => {
  agy.read.mockResolvedValue({ status: "disabled", entries: [], fetchedAt: null, message: null });
  const { container, root } = await show();
  expect(container.querySelector("[data-testid=agy-quota]")).toBeNull();
  act(() => root.unmount());
});

it("shows the reason when agy fails", async () => {
  agy.read.mockResolvedValue({
    status: "error",
    entries: [],
    fetchedAt: null,
    message: "agy did not answer in time or failed to run.",
  });
  const { container, root } = await show();
  expect(container.querySelector("[role=alert]")?.textContent).toContain("did not answer");
  act(() => root.unmount());
});

const account = (name: string, extra: Partial<AgyAccountUsage> = {}): AgyAccountUsage => ({
  ...reading,
  name,
  signedIn: true,
  active: false,
  email: null,
  ...extra,
});

it("lists every account, marks the active one, and switches all bots to another", async () => {
  const before = {
    ...reading,
    accounts: [
      account("main", { active: true }),
      account("work", { entries: [{ ...reading.entries[0]!, percentRemaining: 12 }] }),
      account("spare", { signedIn: false, status: "error" as const, entries: [] }),
    ],
    requestedAccount: null,
  };
  agy.read.mockResolvedValue(before);
  agy.setActive.mockResolvedValue({
    accounts: [
      { name: "main", signedIn: true, active: false, email: null },
      { name: "work", signedIn: true, active: true, email: null },
      { name: "spare", signedIn: false, active: false, email: null },
    ],
    requestedAccount: null,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <TooltipProvider delay={0}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <AgyQuotaHint onOpenUsage={() => {}} />
          <AgyQuota />
        </QueryClientProvider>
      </TooltipProvider>,
    );
  });
  await settle();
  const work = () => container.querySelector("[data-testid=agy-account-work]")!;
  expect(container.querySelector("[data-testid=agy-account-main]")?.textContent).toContain(
    "Active",
  );
  expect(work().textContent).toContain("12% left");
  const spare = container.querySelector("[data-testid=agy-account-spare]")!;
  expect(spare.textContent).toContain("Not signed in");
  expect(spare.querySelector<HTMLButtonElement>("[data-testid=agy-activate-spare]")?.disabled).toBe(
    true,
  );
  expect(spare.querySelector<HTMLButtonElement>("[data-testid=agy-refresh-spare]")?.disabled).toBe(
    true,
  );

  await act(async () => {
    work().querySelector<HTMLButtonElement>("[data-testid=agy-activate-work]")?.click();
  });
  await settle();
  expect(agy.setActive).toHaveBeenCalledWith({ name: "work" });
  expect(agy.call).not.toHaveBeenCalled();
  expect(agy.read).toHaveBeenCalledTimes(1);
  expect(work().textContent).toContain("Active");
  expect(container.querySelector("[data-testid=agy-hint-name]")?.textContent).toBe("work");
  act(() => root.unmount());
});

it("says when the saved account is signed out, and why a switch failed", async () => {
  agy.read.mockResolvedValue({
    ...reading,
    accounts: [account("main", { active: true }), account("work")],
    requestedAccount: "spare",
  });
  agy.setActive.mockRejectedValue(new Error('The Antigravity account "work" is not signed in.'));
  const { container, root } = await show();
  expect(container.textContent).toContain("spare is not signed in");
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid=agy-activate-work]")?.click();
  });
  await settle();
  expect(container.querySelector("[role=alert]")?.textContent).toContain("is not signed in");
  act(() => root.unmount());
});

it("shows each Google address and names the active account in the header", async () => {
  agy.read.mockResolvedValue({
    ...reading,
    accounts: [
      account("main", { active: true, email: "main@example.com" }),
      account("work", { email: "work@example.com" }),
      account("spare", { signedIn: false, status: "error", entries: [] }),
    ],
    requestedAccount: null,
  });
  const { container, root } = await show();
  expect(container.querySelector("[data-testid=agy-active-account]")?.textContent).toBe(
    "Active: main (main@example.com)",
  );
  expect(container.querySelector("[data-testid=agy-account-main]")?.textContent).toContain(
    "main@example.com",
  );
  expect(container.querySelector("[data-testid=agy-account-work]")?.textContent).toContain(
    "work@example.com",
  );
  expect(container.querySelector("[data-testid=agy-account-spare]")?.textContent).not.toContain(
    "@",
  );
  act(() => root.unmount());
});

it("refreshes one account without asking for the rest", async () => {
  const before = {
    ...reading,
    accounts: [
      account("main", { active: true }),
      account("work", { entries: [{ ...reading.entries[0]!, percentRemaining: 12 }] }),
    ],
    requestedAccount: null,
  };
  agy.read.mockResolvedValue(before);
  agy.call.mockResolvedValue({
    ...before,
    accounts: [
      before.accounts[0]!,
      account("work", { entries: [{ ...reading.entries[0]!, percentRemaining: 44 }] }),
    ],
  });
  const { container, root } = await show();
  const work = container.querySelector("[data-testid=agy-account-work]")!;
  expect(work.textContent).toContain("12% left");
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid=agy-refresh-work]")?.click();
  });
  await settle();
  expect(agy.call).toHaveBeenCalledWith({ account: "work" });
  expect(agy.call).not.toHaveBeenCalledWith({ refresh: true });
  expect(work.textContent).toContain("44% left");
  expect(container.querySelector("[data-testid=agy-account-main]")?.textContent).toContain(
    "97% left",
  );
  act(() => root.unmount());
});
