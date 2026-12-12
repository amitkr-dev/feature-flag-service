import { FLAG_KEY_REGEX, ruleInputSchema, variantsListSchema } from '@ffs/shared';
import { z } from 'zod';

export const flagIdParamsSchema = z.object({
  flagId: z.string().uuid('Invalid flagId'),
});

export const flagEnvironmentParamsSchema = z.object({
  flagId: z.string().uuid('Invalid flagId'),
  envId: z.string().uuid('Invalid envId'),
});

export const listFlagsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  archived: z.enum(['true', 'false', 'all']).default('false'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const createFlagSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1, 'Flag key is required')
      .max(100)
      .regex(FLAG_KEY_REGEX, 'Flag key must match ^[a-z0-9-]+$'),
    name: z.string().trim().min(1, 'Flag name is required').max(100),
    description: z.string().trim().max(500).optional().default(''),
    type: z.enum(['boolean', 'variant']),
    defaultValue: z.unknown().refine((v) => v !== undefined, 'defaultValue is required'),
    offVariantKey: z.string().trim().min(1).max(100).nullable().optional(),
    variants: variantsListSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.type === 'boolean') {
      if (typeof data.defaultValue !== 'boolean') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['defaultValue'],
          message: 'Boolean flags require a boolean defaultValue',
        });
      }
      if (data.offVariantKey !== undefined && data.offVariantKey !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['offVariantKey'],
          message: 'Boolean flags cannot set offVariantKey',
        });
      }
      if (data.variants !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variants'],
          message: 'Boolean flags cannot define variants',
        });
      }
    }

    if (
      data.type === 'variant' &&
      data.offVariantKey &&
      data.variants &&
      !data.variants.some((v) => v.key === data.offVariantKey)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['offVariantKey'],
        message: `offVariantKey "${data.offVariantKey}" must match one of the defined variants`,
      });
    }
  });

export const updateFlagSchema = z
  .object({
    name: z.string().trim().min(1, 'Flag name cannot be empty').max(100).optional(),
    description: z.string().trim().max(500).optional(),
    defaultValue: z.unknown().optional(),
    offVariantKey: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.defaultValue !== undefined ||
      data.offVariantKey !== undefined,
    {
      message: 'At least one field must be provided to update a flag',
    },
  );

export const updateFlagStateSchema = z.object({
  enabled: z.boolean(),
  rolloutPercentage: z
    .number()
    .int('rolloutPercentage must be an integer')
    .min(0, 'rolloutPercentage must be between 0 and 100')
    .max(100, 'rolloutPercentage must be between 0 and 100'),
  variants: variantsListSchema.optional(),
  rules: z.array(ruleInputSchema),
});

export const toggleFlagStateSchema = z.object({
  enabled: z.boolean().optional(),
});

export type ListFlagsQuery = z.infer<typeof listFlagsQuerySchema>;
export type CreateFlagInput = z.infer<typeof createFlagSchema>;
export type UpdateFlagInput = z.infer<typeof updateFlagSchema>;
export type UpdateFlagStateInput = z.infer<typeof updateFlagStateSchema>;
export type ToggleFlagStateInput = z.infer<typeof toggleFlagStateSchema>;
