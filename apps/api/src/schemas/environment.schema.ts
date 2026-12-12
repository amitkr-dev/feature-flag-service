import { z } from 'zod';

export const ENVIRONMENT_KEY_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const environmentParamsSchema = z.object({
  projectId: z.string().uuid('Invalid projectId'),
  environmentId: z.string().uuid('Invalid environmentId'),
});

export const createEnvironmentSchema = z.object({
  key: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'Environment key must be at least 2 characters')
    .max(50)
    .regex(ENVIRONMENT_KEY_REGEX, 'Environment key must be lowercase alphanumeric with hyphens'),
  name: z.string().trim().min(1).max(100).optional(),
});

export const updateEnvironmentSchema = z
  .object({
    key: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(50)
      .regex(ENVIRONMENT_KEY_REGEX, 'Environment key must be lowercase alphanumeric with hyphens')
      .optional(),
    name: z.string().trim().min(1, 'Environment name cannot be empty').max(100).optional(),
  })
  .refine((data) => data.key !== undefined || data.name !== undefined, {
    message: 'At least one field (key or name) must be provided',
  });

export type CreateEnvironmentInput = z.infer<typeof createEnvironmentSchema>;
export type UpdateEnvironmentInput = z.infer<typeof updateEnvironmentSchema>;
