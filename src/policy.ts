import { z } from "zod";

/**
 * Per-account write policy, stored in accounts.policy (JSONB).
 * Anything missing or invalid falls back to the safest value, so a bad row can never widen access.
 */
export const POLICY_MODES = ["read_only", "draft_only", "confirm_send"] as const;
export type PolicyMode = (typeof POLICY_MODES)[number];

export interface Policy {
  mode: PolicyMode;
  /** Chat JIDs this account may message. Empty = only chats it has messaged with before. */
  allowlist: string[];
  maxPerHour: number;
  maxPerDay: number;
  allowGroups: false;
}

export const DEFAULT_POLICY: Policy = {
  mode: "read_only",
  allowlist: [],
  maxPerHour: 20,
  maxPerDay: 50,
  allowGroups: false,
};

/** Hard ceilings: policy can lower these, never raise them. */
export const CAP_CEILING = { maxPerHour: 20, maxPerDay: 50 } as const;

const raw = z
  .object({
    mode: z.enum(POLICY_MODES).catch("read_only"),
    allowlist: z.array(z.string().min(1).max(100)).max(200).catch([]),
    maxPerHour: z.number().int().min(0).catch(DEFAULT_POLICY.maxPerHour),
    maxPerDay: z.number().int().min(0).catch(DEFAULT_POLICY.maxPerDay),
  })
  .partial();

export function parsePolicy(value: unknown): Policy {
  const r = raw.safeParse(value ?? {});
  const p = r.success ? r.data : {};
  return {
    mode: p.mode ?? DEFAULT_POLICY.mode,
    allowlist: p.allowlist ?? [],
    maxPerHour: Math.min(p.maxPerHour ?? DEFAULT_POLICY.maxPerHour, CAP_CEILING.maxPerHour),
    maxPerDay: Math.min(p.maxPerDay ?? DEFAULT_POLICY.maxPerDay, CAP_CEILING.maxPerDay),
    allowGroups: false,
  };
}

export const canDraft = (p: Policy) => p.mode === "draft_only" || p.mode === "confirm_send";
export const canSend = (p: Policy) => p.mode === "confirm_send";
export const isGroupJid = (jid: string) => jid.endsWith("@g.us");
