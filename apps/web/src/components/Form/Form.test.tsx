import { CombinedGraphQLErrors } from '@apollo/client';
import { ErrorCode } from '@generated/codegen/enums';
import { render, requestError, screen, userEvent } from '@test-utils';
import { TextInput } from '@mantine/core';
import { type FormError } from '@/errors/errorMessages';
import Form from './Form';

const initialValues = { first: '', second: '' };

const formErrors: FormError<typeof initialValues> = {
  [ErrorCode.USER_EXISTED]: [
    { fieldName: 'first', message: 'First is taken' },
    { fieldName: 'second', message: 'Second is taken' },
  ],
};

const graphQLError = (extensions: Record<string, unknown>) =>
  new CombinedGraphQLErrors({ errors: [{ message: 'taken', extensions }] });

const renderForm = (onSubmit: () => Promise<void>) =>
  render(
    <Form initialValues={initialValues} formErrors={formErrors} onSubmit={onSubmit}>
      {(form) => (
        <>
          <TextInput label="First" key={form.key('first')} {...form.getInputProps('first')} />
          <TextInput label="Second" key={form.key('second')} {...form.getInputProps('second')} />
        </>
      )}
    </Form>
  );

const renderFailingForm = (extensions: Record<string, unknown>) =>
  renderForm(() => Promise.reject(graphQLError(extensions)));

describe('Form', () => {
  it('shows only the message for the field the error names, on that field', async () => {
    // The first entry, not the last: writing every message to `where` would leave the last one there
    renderFailingForm({ code: ErrorCode.USER_EXISTED, where: 'first' });

    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));

    expect(await screen.findByText('First is taken')).toBeInTheDocument();
    expect(screen.getByLabelText('First')).toHaveAccessibleDescription('First is taken');
    expect(screen.getByLabelText('Second')).not.toHaveAccessibleDescription();
    expect(screen.queryByText('Second is taken')).not.toBeInTheDocument();
  });

  it('shows every message for the code, each on its own field, when the error names no field', async () => {
    renderFailingForm({ code: ErrorCode.USER_EXISTED });

    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));

    expect(await screen.findByText('First is taken')).toBeInTheDocument();
    expect(screen.getByLabelText('First')).toHaveAccessibleDescription('First is taken');
    expect(screen.getByLabelText('Second')).toHaveAccessibleDescription('Second is taken');
  });

  it('shows an error it has no field for under the fields, instead of dropping it', async () => {
    renderFailingForm({ code: ErrorCode.SOMETHING_WENT_WRONG });

    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
  });

  it('shows a request that failed on the way (the API unreachable) as the generic banner', async () => {
    const failure = await requestError('network');
    renderForm(() => Promise.reject(failure));

    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
  });

  it('clears the banner when the next submit succeeds', async () => {
    const onSubmit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(graphQLError({ code: ErrorCode.SOMETHING_WENT_WRONG }))
      .mockResolvedValueOnce();
    renderForm(onSubmit);

    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));

    await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('lets a bug in onSubmit surface instead of showing it as a failed request', async () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'y')");
    // Mantine's onSubmit doesn't await the handler, so the rethrow ends as an unhandled rejection: catch it here
    // instead of vitest's own listener, which would fail the run
    const vitestListeners = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    const surfaced = new Promise((resolve) => process.once('unhandledRejection', resolve));
    try {
      renderForm(() => Promise.reject(bug));
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));

      expect(await surfaced).toBe(bug);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      vitestListeners.forEach((listener) => process.on('unhandledRejection', listener));
    }
  });
});
