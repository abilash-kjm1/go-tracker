import { z } from 'zod';
import { idSchema } from './api';

/** The parts of a commute its two read-only routes take from the address. */
export const commuteQuery = z.object({
  from: idSchema,
  to: idSchema,
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** "12345" for Monday to Friday. */
  days: z
    .string()
    .regex(/^[0-6]{1,7}$/)
    .transform((s) => [...new Set([...s].map(Number))]),
  services: z
    .string()
    .max(64)
    .default('')
    .transform((s) => s.split(',').filter(Boolean)),
});

export const parseCommuteQuery = (request: Request) =>
  commuteQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
