import { z } from 'zod';

export const sdkUserContextSchema = z.object({
  key: z.string().optional(),
  attributes: z.record(z.unknown()).optional(),
});

export const evaluateRequestSchema = z.object({
  flagKey: z.string().trim().min(1, 'flagKey is required'),
  user: sdkUserContextSchema.optional().default({}),
  defaultValue: z.unknown().optional(),
});

export const evaluateAllRequestSchema = z.object({
  user: sdkUserContextSchema.optional().default({}),
});

export type EvaluateRequestInput = z.infer<typeof evaluateRequestSchema>;
export type EvaluateAllRequestInput = z.infer<typeof evaluateAllRequestSchema>;
