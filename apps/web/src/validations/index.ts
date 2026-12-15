import { z } from 'zod';

const createValidationSchema = <TValues>(obj: Record<keyof TValues, z.ZodTypeAny>) => z.object(obj);

/**
 * A password the user sets, checked as the API checks it: 8 characters to 72 bytes of UTF-8, which is all bcrypt
 * reads. Bytes, not characters: in a non-Latin script the limit comes sooner.
 */
export const newPassword = z
  .string()
  .min(8, 'Password should have at least 8 characters')
  .refine(
    (password) => new TextEncoder().encode(password).length <= 72,
    'Password is too long: at most 72 bytes, so fewer characters in some scripts'
  );

export default createValidationSchema;
