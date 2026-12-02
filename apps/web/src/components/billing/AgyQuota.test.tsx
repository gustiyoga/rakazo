// @vitest-environment jsdom

import type { AgyUsage } from "@rakazo/contracts";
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

import { AgyQuota } from "./AgyQuota";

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
    container.querySelector<HTMLButtonElement>("button")?.click();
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
