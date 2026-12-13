// Switchboard's settings schema as Switchboard 1.x ships it (`shared/settings.ts`, MIT, same owner), copied
// once with its comments left out, as the compatibility contract of the messages document: the moved
// schema reads every document this one takes the same way, and refuses more only where SB1 and SB2 say.
// Never change it to match the moved schema.
import { z } from "zod";

const scheduleSchema = z.object({
  scheduleId: z.string().trim().max(200),
  push: z.boolean().default(true),
  since: z.string().max(64).optional().catch(undefined),
});

const pairSchema = z.object({
  fromProject: z.string().trim().max(200),
  toProject: z.string().trim().max(200),
  provider: z.string().trim().max(200),
  model: z.string().trim().max(200),
  mode: z.string().trim().max(200).default("plan"),
  archiveWhenDone: z.boolean().catch(false).default(false),
});

const RATE_LIMIT_MAX = 1000;

const AGENT_SCHEDULE_BOUNDS = {
  cap: { min: 1, max: 20 },
  minIntervalMinutes: { min: 5, max: 7 * 24 * 60 },
  maxExpiryDays: { min: 1, max: 90 },
} as const;

const approvedSchema = z.object({
  provider: z.string().trim().max(200),
  mode: z.string().trim().max(200),
});

const bounded = (bounds: { min: number; max: number }, fallback: number) =>
  z.number().int().min(bounds.min).max(bounds.max).default(fallback);

const agentScheduleRulesSchema = z.object({
  enabled: z.boolean().default(false),
  cap: bounded(AGENT_SCHEDULE_BOUNDS.cap, 3),
  minIntervalMinutes: bounded(AGENT_SCHEDULE_BOUNDS.minIntervalMinutes, 30),
  maxExpiryDays: bounded(AGENT_SCHEDULE_BOUNDS.maxExpiryDays, 30),
  allowed: z.array(approvedSchema).max(50).default([]),
});

const AGENT_SCHEDULE_DEFAULTS = agentScheduleRulesSchema.parse({});

export const originalSettingsSchema = z.object({
  schedules: z.array(scheduleSchema).max(500).default([]),
  pushLanguage: z.enum(["en", "de"]).default("en"),
  stage2Enabled: z.boolean().default(false),
  listenAddress: z.string().trim().max(255).nullable().default(null),
  listenPort: z.number().nullable().default(null),
  agentAddress: z.string().trim().max(255).nullable().default(null),
  allowSameProject: z
    .record(z.string().max(200), z.boolean().catch(false))
    .refine((map) => Object.keys(map).length <= 500, "too many projects")
    .default({}),
  pairs: z.array(pairSchema).max(500).default([]),
  rateLimitPerHour: z.number().int().min(1).max(RATE_LIMIT_MAX).default(6),
  agentSchedules: z
    .record(
      z.string().max(200),
      agentScheduleRulesSchema.catch(() => ({ ...AGENT_SCHEDULE_DEFAULTS, allowed: [] })),
    )
    .refine((map) => Object.keys(map).length <= 500, "too many projects")
    .default({}),
  silentConfirmed: z
    .record(z.string().max(200), z.string().max(64))
    .refine((map) => Object.keys(map).length <= 500, "too many schedules")
    .catch({}),
});
