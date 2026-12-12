import { z } from 'zod';

export const FLAG_KEY_REGEX = /^[a-z0-9-]+$/;

export const RULE_OPERATORS = [
  'equals',
  'notEquals',
  'in',
  'notIn',
  'contains',
  'startsWith',
  'endsWith',
  'gt',
  'lt',
] as const;

export type RuleOperator = (typeof RULE_OPERATORS)[number];

export const ruleOperatorSchema = z.enum(RULE_OPERATORS, {
  errorMap: () => ({
    message: `Operator must be one of: ${RULE_OPERATORS.join(', ')}`,
  }),
});

const primitiveValueSchema = z.union([z.string(), z.number().finite(), z.boolean()]);

export const conditionValueSchema = z.union([
  primitiveValueSchema,
  z.array(primitiveValueSchema).min(1, 'List values must not be empty'),
]);

export const conditionSchema = z
  .object({
    attribute: z.string().trim().min(1, 'Condition attribute is required').max(100),
    operator: ruleOperatorSchema,
    value: conditionValueSchema,
  })
  .superRefine((cond, ctx) => {
    const isArray = Array.isArray(cond.value);
    if ((cond.operator === 'in' || cond.operator === 'notIn') && !isArray) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `Operator "${cond.operator}" requires a non-empty array value`,
      });
    }
    if ((cond.operator === 'equals' || cond.operator === 'notEquals') && isArray) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `Operator "${cond.operator}" requires a scalar value (string, number, or boolean)`,
      });
    }
    if (
      (cond.operator === 'contains' ||
        cond.operator === 'startsWith' ||
        cond.operator === 'endsWith') &&
      typeof cond.value !== 'string'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `Operator "${cond.operator}" requires a string value`,
      });
    }
    if ((cond.operator === 'gt' || cond.operator === 'lt') && typeof cond.value !== 'number') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `Operator "${cond.operator}" requires a numeric value`,
      });
    }
  });

export type RuleCondition = z.infer<typeof conditionSchema>;

export const ruleInputSchema = z
  .object({
    priority: z.number().int().min(0).optional(),
    conditions: z.array(conditionSchema).min(1, 'Rule must have at least one condition'),
    serveValue: z.unknown().optional(),
    serveVariant: z.string().trim().min(1).max(100).nullable().optional(),
    rolloutPercentage: z.number().int().min(0).max(100).nullable().optional(),
  })
  .refine(
    (rule) =>
      rule.serveValue !== undefined ||
      (rule.serveVariant !== undefined && rule.serveVariant !== null),
    {
      message: 'Rule must specify either serveValue or serveVariant',
    },
  );

export type RuleInput = z.infer<typeof ruleInputSchema>;

export const variantInputSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1, 'Variant key is required')
    .max(100)
    .regex(FLAG_KEY_REGEX, 'Variant key must match ^[a-z0-9-]+$'),
  value: z.unknown().refine((v) => v !== undefined, 'Variant value is required'),
  weight: z
    .number()
    .int('Variant weight must be an integer')
    .min(0, 'Variant weight must be between 0 and 100')
    .max(100, 'Variant weight must be between 0 and 100'),
});

export type VariantInput = z.infer<typeof variantInputSchema>;

export const variantsListSchema = z
  .array(variantInputSchema)
  .min(1, 'At least one variant is required')
  .superRefine((variants, ctx) => {
    const seen = new Set<string>();
    let totalWeight = 0;
    for (const [index, variant] of variants.entries()) {
      if (seen.has(variant.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'key'],
          message: `Duplicate variant key "${variant.key}"`,
        });
      }
      seen.add(variant.key);
      totalWeight += variant.weight;
    }

    if (totalWeight !== 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Variant weights must sum to 100 (received ${totalWeight})`,
      });
    }
  });
