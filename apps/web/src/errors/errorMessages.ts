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

/** An error's `extensions`, as the API sends them: its code, and whatever data that code carries. */
export type ErrorExtensions = { code?: unknown; [key: string]: unknown };

/** How long until a rate limit lets the guest try again, rounded up to whole minutes. */
const waitMessage = ({ retryAfterSeconds }: ErrorExtensions): string => {
  const minutes = Math.max(1, Math.ceil(Number(retryAfterSeconds) / 60) || 1);
  return `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
};

// A code whose message needs the error's own data reads it from its extensions
const messages: Partial<Record<ErrorCode, string | ((extensions: ErrorExtensions) => string)>> = {
  [ErrorCode.LINKED_SIGN_IN_FAILED]:
    'Signing in with the provider did not complete. Please try again.',
  [ErrorCode.EMAIL_TAKEN_SIGN_IN_TO_LINK]:
    'An account with this email already exists. Sign in with your password, then connect the provider from your account page.',
  [ErrorCode.LINKED_SIGN_IN_TAKEN]:
    'That provider account is already linked to another TravelBliss user.',
  [ErrorCode.LAST_SIGN_IN_METHOD]: 'Set a password before disconnecting your only way to sign in.',
  [ErrorCode.TOO_MANY_ATTEMPTS]: waitMessage,
};

/** The message for an error shown on its own; anything else (an unknown code, none) gets a generic one. */
export const errorMessage = (extensions: ErrorExtensions = {}): string => {
  const message = messages[extensions.code as ErrorCode];
  return typeof message === 'function'
    ? message(extensions)
    : (message ?? 'Something went wrong. Please try again.');
};

/** Whether a request failed: the API's errors, or anything from Apollo's link chain (the network, a bad response). */
export const isRequestError = (error: unknown): boolean =>
  CombinedGraphQLErrors.is(error) || LinkError.is(error);

/** Each error in a failed request, by its extensions (code, `where`, and any data). A network error has none. */
const errorsOf = (error: unknown): ErrorExtensions[] =>
  CombinedGraphQLErrors.is(error) ? error.errors.map(({ extensions }) => extensions ?? {}) : [{}];

/**
 * Where a failed request's errors show: each on the fields `formErrors` names for its code (only the one `where`
 * names, when it names one), and the first error that has no field as one banner.
 */
export const errorDisplay = <V>(error: unknown, formErrors: FormError<V> = {}) => {
  const fields: { fieldName: keyof V; message: string }[] = [];
  let banner: string | undefined;
  for (const extensions of errorsOf(error)) {
    const { code, where } = extensions;
    const onFields = (formErrors[code as ErrorCode] ?? []).filter(
      ({ fieldName }) => !where || fieldName === where
    );
    fields.push(...onFields);
    if (!onFields.length) {
      banner ??= errorMessage(extensions);
    }
  }
  return { fields, banner };
};
