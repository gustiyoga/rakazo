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

const AgyReadingShape = {
  /** `disabled` when this deployment does not run the Antigravity CLI. */
  status: z.enum(["ok", "disabled", "error"]),
  entries: z.array(AgyUsageEntrySchema),
  fetchedAt: z.string().nullable(),
  message: z.string().nullable(),
};

/** A folder name under the accounts root: lowercase letters, digits and dashes, at most 63. */
export const AgyAccountNameSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62})$/);

/** A Google account folder the CLI can run on, and whether every bot's turns run on it now. */
export const AgyAccountSchema = z.object({
  name: z.string(),
  signedIn: z.boolean(),
  active: z.boolean(),
  /** The Google address on this sign-in, when the CLI recorded one. */
  email: z.string().nullable(),
});
export type AgyAccount = z.infer<typeof AgyAccountSchema>;

export const AgyAccountsSchema = z.object({
  accounts: z.array(AgyAccountSchema),
  /** The account saved as active while another runs because it is missing or signed out. */
  requestedAccount: z.string().nullable(),
});
export type AgyAccounts = z.infer<typeof AgyAccountsSchema>;

export const AgyAccountUsageSchema = AgyAccountSchema.extend(AgyReadingShape);
export type AgyAccountUsage = z.infer<typeof AgyAccountUsageSchema>;

/** The active account's reading; with account folders, every account's too. */
export const AgyUsageSchema = z.object({
  ...AgyReadingShape,
  accounts: z.array(AgyAccountUsageSchema).optional(),
  requestedAccount: z.string().nullable().optional(),
});
export type AgyUsage = z.infer<typeof AgyUsageSchema>;

export const AgyUsageInputSchema = z
  .object({
    /** Re-read every signed-in account, one at a time, skipping the short cache. */
    refresh: z.boolean().optional(),
    /**
     * Re-read only this account, skipping its cache, and leave the others untouched. The
     * response still lists every account; accounts that were not asked for come from cache.
     */
    account: AgyAccountNameSchema.optional(),
  })
  .strict();

export const AgySetActiveInputSchema = z.object({ name: AgyAccountNameSchema }).strict();
