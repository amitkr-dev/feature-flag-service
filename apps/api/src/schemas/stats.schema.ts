import { z } from 'zod';

const optionalDateParam = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'Invalid ISO date or timestamp',
  })
  .optional();

export const statsQuerySchema = z.object({
  env: z.string().trim().min(1).optional(),
  from: optionalDateParam,
  to: optionalDateParam,
});

export type StatsQuery = z.infer<typeof statsQuerySchema>;
