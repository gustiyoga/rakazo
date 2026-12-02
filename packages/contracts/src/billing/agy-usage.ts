import * as z from "zod";

/** One allowance the Antigravity CLI reports, such as a model group's weekly limit. */
export const AgyUsageEntrySchema = z.object({
  group: z.string(),
  limit: z.string(),
  /** Share of the allowance still available, 0 to 100. */
  percentRemaining: z.number().min(0).max(100),
  /** When the allowance refills, as an ISO time; null when the CLI gave none. */
  resetsAt: z.string().nullable(),
});
export type AgyUsageEntry = z.infer<typeof AgyUsageEntrySchema>;

export const AgyUsageSchema = z.object({
  /** `disabled` when this deployment does not run the Antigravity CLI. */
  status: z.enum(["ok", "disabled", "error"]),
  entries: z.array(AgyUsageEntrySchema),
  fetchedAt: z.string().nullable(),
  message: z.string().nullable(),
});
export type AgyUsage = z.infer<typeof AgyUsageSchema>;

export const AgyUsageInputSchema = z.object({ refresh: z.boolean().optional() }).strict();
