/**
 * The Postgres unique-constraint error a write hit (23505), or undefined for any other error. Its `detail` names the
 * key, e.g. `Key (email)=(an@example.com) already exists.`
 */
export const uniqueViolation = (error: unknown): { detail?: string } | undefined => {
  const driverError = (error as { driverError?: { code?: string; detail?: string } } | null)
    ?.driverError;
  return driverError?.code === '23505' ? { detail: driverError.detail } : undefined;
};
