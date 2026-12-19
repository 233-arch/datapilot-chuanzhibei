import { z } from "zod";
import { LIMITS } from "./data-engine";
import { MAX_COMPARE_FIELDS } from "./reconcile";

const pair = z.object({ left: z.string().min(1), right: z.string().min(1) });
const policy = z.object({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(100),
  version: z.string().min(1).max(40),
  source: z.string().min(1).max(180),
  section: z.string().max(100).optional(),
  index: z.number().int().min(1).max(12000),
  quoteIndex: z.number().int().nonnegative().max(250),
  quote: z.string().min(4).max(300),
});

export const reconcileRulesSchema = z.object({
  keys: z.array(pair).min(1).max(2),
  fields: z.array(pair.extend({ kind: z.enum(["text", "number"]), tolerance: z.string().max(100), policy: policy.optional() })).min(1).max(MAX_COMPARE_FIELDS),
  trimKeys: z.boolean(),
  mode: z.literal("sum").optional(),
});

export const reconcilePlanSchema = reconcileRulesSchema.extend({
  manualPairs: z.array(z.object({
    leftRow: z.number().int().nonnegative().max(LIMITS.rows - 1),
    rightRow: z.number().int().nonnegative().max(LIMITS.rows - 1),
  }).strict()).max(LIMITS.rows).optional(),
});
