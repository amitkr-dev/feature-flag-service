import { z } from 'zod';

export const apiKeyScopeSchema = z.enum(['admin', 'server', 'client']);

export const apiKeyParamsSchema = z.object({
  projectId: z.string().uuid('Invalid projectId'),
  environmentId: z.string().uuid('Invalid environmentId'),
  keyId: z.string().uuid('Invalid keyId'),
});

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'API key name is required').max(100),
  type: apiKeyScopeSchema,
});

export const verifyApiKeySchema = z.object({
  key: z.string().min(1).optional(),
  requiredScope: apiKeyScopeSchema.optional(),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
export type VerifyApiKeyInput = z.infer<typeof verifyApiKeySchema>;
