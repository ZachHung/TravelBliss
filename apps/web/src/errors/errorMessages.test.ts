import { CombinedGraphQLErrors } from '@apollo/client';
import { ErrorCode } from '@generated/codegen/enums';
import { requestError } from '@test-utils';
import { errorDisplay, errorMessage, isRequestError, type FormError } from './errorMessages';

const formErrors: FormError<{ first: string; second: string }> = {
  [ErrorCode.USER_EXISTED]: [
    { fieldName: 'first', message: 'First is taken' },
    { fieldName: 'second', message: 'Second is taken' },
  ],
};

const failed = (...extensions: Record<string, unknown>[]) =>
  new CombinedGraphQLErrors({
    errors: extensions.map((ext) => ({ message: 'x', extensions: ext })),
  });

describe('errorDisplay', () => {
  it('puts an expected code on the field `where` names, or on every field for it when it names none', () => {
    expect(
      errorDisplay(failed({ code: ErrorCode.USER_EXISTED, where: 'second' }), formErrors)
    ).toEqual({
      fields: [{ fieldName: 'second', message: 'Second is taken' }],
      banner: undefined,
    });
    expect(errorDisplay(failed({ code: ErrorCode.USER_EXISTED }), formErrors).fields).toHaveLength(
      2
    );
  });

  it('shows an error with no field as a banner: every error is read, not just the first', () => {
    const shown = errorDisplay(
      failed(
        { code: ErrorCode.USER_EXISTED, where: 'first' },
        { code: ErrorCode.LINKED_SIGN_IN_TAKEN }
      ),
      formErrors
    );

    expect(shown.fields).toEqual([{ fieldName: 'first', message: 'First is taken' }]);
    expect(shown.banner).toBe(errorMessage({ code: ErrorCode.LINKED_SIGN_IN_TAKEN }));
  });

  it('gives a network error, an unknown code, or a `where` with no message for it a generic banner', async () => {
    const generic = 'Something went wrong. Please try again.';
    expect(errorDisplay(await requestError('network')).banner).toBe(generic);
    expect(errorDisplay(failed({ code: 'MADE_UP' }), formErrors).banner).toBe(generic);
    expect(
      errorDisplay(failed({ code: ErrorCode.USER_EXISTED, where: 'phone' }), formErrors)
    ).toEqual({ fields: [], banner: generic });
  });
});

describe('errorMessage', () => {
  it('tells a rate-limited guest how many minutes to wait, rounded up', () => {
    expect(errorMessage({ code: ErrorCode.TOO_MANY_ATTEMPTS, retryAfterSeconds: 61 })).toBe(
      'Too many attempts. Please try again in 2 minutes.'
    );
    expect(errorMessage({ code: ErrorCode.TOO_MANY_ATTEMPTS, retryAfterSeconds: 5 })).toBe(
      'Too many attempts. Please try again in 1 minute.'
    );
  });
});

describe('isRequestError', () => {
  it("is the API's errors or a request that failed on the way, not a bug in the caller's own code", async () => {
    expect(isRequestError(failed({ code: ErrorCode.USER_EXISTED }))).toBe(true);
    // What Apollo rejects with, unwrapped: the fetch's own TypeError, and a ServerError for a 500
    expect(isRequestError(await requestError('network'))).toBe(true);
    expect(isRequestError(await requestError('server'))).toBe(true);
    expect(isRequestError(new TypeError("Cannot read properties of undefined (reading 'y')"))).toBe(
      false
    );
  });
});
