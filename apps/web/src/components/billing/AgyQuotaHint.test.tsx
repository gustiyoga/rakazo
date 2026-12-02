// @vitest-environment jsdom

import type { AgyAccountUsage, AgyUsage } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { TooltipProvider } from "@rakazo/ui-web";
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

const agy = vi.hoisted(() => ({ read: vi.fn(), call: vi.fn() }));

vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof QueryModule>()),
  useSpaceQueries: () => ({
    usage: {
      agy: {
        queryOptions: () => ({ queryKey: ["agy"], queryFn: () => agy.read() }),
        call: agy.call,
      },
    },
  }),
}));

import { AgyQuotaHint } from "./AgyQuotaHint";

const settle = () => act(flush);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entries: AgyUsage["entries"] = [
  {
    group: "Gemini Models",
    limit: "Weekly Limit",
    percentRemaining: 97,
    resetsAt: "2026-12-08T15:40:33.000Z",
  },
  {
    group: "Gemini Models",
    limit: "Five Hour Limit",
    percentRemaining: 40,
    resetsAt: "2026-12-02T03:51:46.000Z",
  },
  {
    group: "Claude and GPT models",
    limit: "Weekly Limit",
    percentRemaining: 90,
    resetsAt: "2026-12-08T18:24:27.000Z",
  },
  {
    group: "Claude and GPT models",
    limit: "Five Hour Limit",
    percentRemaining: 89,
    resetsAt: "2026-12-02T06:19:39.000Z",
  },
];

const account = (name: string, extra: Partial<AgyAccountUsage> = {}): AgyAccountUsage => ({
  status: "ok",
  fetchedAt: "2026-12-02T02:00:00.000Z",
  message: null,
  entries,
  name,
  signedIn: true,
  active: false,
  email: null,
  ...extra,
});

const NOW = Date.parse("2026-12-02T02:03:00.000Z");

async function show(onOpenUsage = vi.fn(), mini = false) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <TooltipProvider delay={0}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <AgyQuotaHint mini={mini} onOpenUsage={onOpenUsage} now={() => NOW} />
        </QueryClientProvider>
      </TooltipProvider>,
    );
  });
  await settle();
  return { container, root, onOpenUsage };
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

it("shows the active account and its tightest Gemini remainder, and opens Usage on click", async () => {
  agy.read.mockResolvedValue({
    status: "ok",
    fetchedAt: "2026-12-02T02:00:00.000Z",
    message: null,
    entries,
    accounts: [account("main", { active: true }), account("work", { entries: [] })],
    requestedAccount: null,
  });
  const { container, root, onOpenUsage } = await show();
  const hint = container.querySelector("[data-testid=agy-quota-hint]")!;
  expect(hint.querySelector("[data-testid=agy-hint-name]")?.textContent).toBe("main");
  expect(hint.textContent).toMatch(/G\s*97\s*·\s*40/);
  expect(hint.textContent).toMatch(/C\s*90\s*·\s*89/);
  expect(hint.querySelector("[data-testid=agy-hint-name]")?.textContent).not.toBe("work");
  const button = hint.querySelector("button")!;
  expect(button.getAttribute("aria-label")).toBe("Antigravity quota for main");
  expect(hint.querySelector("[data-testid=agy-hint-refresh]")).not.toBeNull();
  await act(async () => button.click());
  expect(onOpenUsage).toHaveBeenCalledOnce();
  act(() => root.unmount());
});

it("lists every limit in the tooltip", async () => {
  agy.read.mockResolvedValue({
    status: "ok",
    fetchedAt: "2026-12-02T02:00:00.000Z",
    message: null,
    entries,
    accounts: [account("main", { active: true })],
    requestedAccount: null,
  });
  const { container, root } = await show();
  const button = container.querySelector("[data-testid=agy-quota-hint] button")!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  const tooltip = await vi.waitFor(() => {
    const node = document.querySelector("[data-slot=tooltip-content]");
    expect(node?.textContent).toContain("Weekly Limit");
    return node!;
  });
  expect(tooltip.textContent).toContain("Five Hour Limit");
  expect(tooltip.textContent).toContain("Claude and GPT models");
  expect(tooltip.textContent).toContain("40%");
  expect(tooltip.textContent).toContain("Resets");
  expect(tooltip.textContent).toContain("Checked 3 minutes ago");
  act(() => root.unmount());
});

it("hides when the deployment does not run agy or the user cannot see it", async () => {
  agy.read.mockResolvedValue({ status: "disabled", entries: [], fetchedAt: null, message: null });
  const disabled = await show();
  expect(disabled.container.querySelector("[data-testid=agy-quota-hint]")).toBeNull();
  act(() => disabled.root.unmount());

  agy.read.mockRejectedValue(new Error("forbidden"));
  const hidden = await show();
  expect(hidden.container.querySelector("[data-testid=agy-quota-hint]")).toBeNull();
  act(() => hidden.root.unmount());
});

it("fits the collapsed rail with stacked compact numbers and no account name", async () => {
  agy.read.mockResolvedValue({
    status: "ok",
    fetchedAt: "2026-12-02T02:00:00.000Z",
    message: null,
    entries,
    accounts: [account("main", { active: true })],
    requestedAccount: null,
  });
  const { container, root } = await show(vi.fn(), true);
  const hint = container.querySelector("[data-testid=agy-quota-hint]")!;
  expect(hint.textContent).toMatch(/G\s*97\s*·\s*40/);
  expect(hint.textContent).toMatch(/C\s*90\s*·\s*89/);
  expect(hint.querySelector("[data-testid=agy-hint-name]")).toBeNull();
  expect(hint.querySelector("[data-testid=agy-hint-refresh]")).toBeNull();
  act(() => root.unmount());
});

it("refreshes only the active account from the badge", async () => {
  agy.read.mockResolvedValue({
    status: "ok",
    fetchedAt: "2026-12-02T02:00:00.000Z",
    message: null,
    entries,
    accounts: [account("main", { active: true }), account("work")],
    requestedAccount: null,
  });
  agy.call.mockResolvedValue({
    status: "ok",
    fetchedAt: "2026-12-02T02:03:00.000Z",
    message: null,
    entries: [{ ...entries[0]!, percentRemaining: 50 }, ...entries.slice(1)],
    accounts: [
      account("main", {
        active: true,
        entries: [{ ...entries[0]!, percentRemaining: 50 }, ...entries.slice(1)],
      }),
      account("work"),
    ],
    requestedAccount: null,
  });
  const { container, root } = await show();
  await act(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid=agy-hint-refresh]")?.click();
  });
  await settle();
  expect(agy.call).toHaveBeenCalledWith({ account: "main" });
  expect(agy.call).not.toHaveBeenCalledWith({ refresh: true });
  expect(container.querySelector("[data-testid=agy-quota-hint]")?.textContent).toMatch(
    /G\s*50\s*·\s*40/,
  );
  act(() => root.unmount());
});
