import { z } from 'zod';

const optionalDateParam = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'Invalid ISO date or timestamp',
  })
  .optional();

export const listAuditLogsQuerySchema = z.object({
  flagId: z.string().uuid('Invalid flagId').optional(),
  actor: z.string().trim().min(1).optional(),
  from: optionalDateParam,
  to: optionalDateParam,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
