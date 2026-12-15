import { CombinedGraphQLErrors } from '@apollo/client';
import { LinkError } from '@apollo/client/errors';
import { ErrorCode } from '@generated/codegen/enums';

/** A form's messages for the error codes it expects, each on the field it belongs to. */
export type FormError<V> = {
  [key in ErrorCode]?: {
    message: string;
    fieldName: keyof V;
  }[];
};

const messages: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.LINKED_SIGN_IN_FAILED]:
    'Signing in with the provider did not complete. Please try again.',
  [ErrorCode.EMAIL_TAKEN_SIGN_IN_TO_LINK]:
    'An account with this email already exists. Sign in with your password, then connect the provider from your account page.',
  [ErrorCode.LINKED_SIGN_IN_TAKEN]:
    'That provider account is already linked to another TravelBliss user.',
  [ErrorCode.LAST_SIGN_IN_METHOD]: 'Set a password before disconnecting your only way to sign in.',
};

/** How long until a rate limit lets the guest try again, rounded up to whole minutes. */
const waitMessage = (retryAfterSeconds: unknown): string => {
  const minutes = Math.max(1, Math.ceil(Number(retryAfterSeconds) / 60) || 1);
  return `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
};

/** The message for an error code shown on its own; anything else (an unknown code, none) gets a generic one. */
export const errorMessage = (code: unknown, retryAfterSeconds?: unknown): string =>
  code === ErrorCode.TOO_MANY_ATTEMPTS
    ? waitMessage(retryAfterSeconds)
    : (messages[code as ErrorCode] ?? 'Something went wrong. Please try again.');

/** Whether a request failed: the API's errors, or anything from Apollo's link chain (the network, a bad response). */
export const isRequestError = (error: unknown): boolean =>
  CombinedGraphQLErrors.is(error) || LinkError.is(error);

/** Each error in a failed request: its code, the field it names (`where`) and how long to wait, if any. */
const errorsOf = (
  error: unknown
): { code?: unknown; where?: unknown; retryAfterSeconds?: unknown }[] =>
  CombinedGraphQLErrors.is(error)
    ? error.errors.map(({ extensions }) => ({
        code: extensions?.code,
        where: extensions?.where,
        retryAfterSeconds: extensions?.retryAfterSeconds,
      }))
    : [{}];

/**
 * Where a failed request's errors show: each on the fields `formErrors` names for its code (only the one `where`
 * names, when it names one), and the first error that has no field as one banner.
 */
export const errorDisplay = <V>(error: unknown, formErrors: FormError<V> = {}) => {
  const fields: { fieldName: keyof V; message: string }[] = [];
  let banner: string | undefined;
  for (const { code, where, retryAfterSeconds } of errorsOf(error)) {
    const onFields = (formErrors[code as ErrorCode] ?? []).filter(
      ({ fieldName }) => !where || fieldName === where
    );
    fields.push(...onFields);
    if (!onFields.length) {
      banner ??= errorMessage(code, retryAfterSeconds);
    }
  }
  return { fields, banner };
};
