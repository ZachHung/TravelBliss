import { z } from 'zod';

const createValidationSchema = <TValues>(obj: Record<keyof TValues, z.ZodTypeAny>) => z.object(obj);

/**
 * A password the user sets: 8 characters, not counting spaces at either end (so spaces alone never pass), to 72 bytes
 * of UTF-8 as sent, which is all bcrypt reads and what the API checks. Bytes, not characters: in a non-Latin script
 * the limit comes sooner. Only checked: the password is sent as typed.
 */
export const newPassword = z
  .string()
  .refine((password) => password.trim().length >= 8, 'Password should have at least 8 characters')
  .refine(
    (password) => new TextEncoder().encode(password).length <= 72,
    'Password is too long: at most 72 bytes, so fewer characters in some scripts'
  );

export default createValidationSchema;
