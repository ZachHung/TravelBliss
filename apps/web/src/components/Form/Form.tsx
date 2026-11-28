import React, { useState } from 'react';
import { isFunction } from 'es-toolkit';
import { Box, Button, Center, Stack, Text, type MantineStyleProps } from '@mantine/core';
import { useForm, type UseFormInput, type UseFormReturnType } from '@mantine/form';
import { errorDisplay, isRequestError, type FormError } from '@/errors/errorMessages';

type FormProps<V extends Record<string, any>> = UseFormInput<V> & {
  onSubmit: (values: V, event?: React.FormEvent<HTMLFormElement>) => Promise<void>;
  formErrors?: FormError<V>;
  children: ((formData: UseFormReturnType<V>) => React.ReactElement) | React.ReactElement;
  loading?: boolean;
  footer?: React.ReactElement;
  submitLabel?: string;
  submitFullWidth?: boolean;
} & Pick<MantineStyleProps, 'w'>;

const Form = <V extends Record<string, any>>({
  children,
  onSubmit,
  formErrors,
  footer,
  submitLabel,
  loading,
  submitFullWidth,
  w,
  ...useFormInput
}: FormProps<V>) => {
  const form = useForm<V>({ ...useFormInput, mode: 'uncontrolled' });
  // An error with no field of its own (an unexpected code, the network): shown under the fields
  const [banner, setBanner] = useState<string>();

  const handleFormSubmit = async (
    values: V,
    event: React.FormEvent<HTMLFormElement> | undefined
  ) => {
    setBanner(undefined);
    try {
      await onSubmit(values, event);
    } catch (error) {
      // A bug in onSubmit is not a failed request: let it surface instead of showing it as one (Catch narrowly)
      if (!isRequestError(error)) {
        throw error;
      }
      const shown = errorDisplay(error, formErrors);
      for (const { fieldName, message } of shown.fields) {
        form.setFieldError(String(fieldName), message);
      }
      setBanner(shown.banner);
    }
  };

  return (
    <Box p={16}>
      <form onSubmit={form.onSubmit(handleFormSubmit)}>
        <Stack w={w || 360} justify="center">
          {isFunction(children) ? children(form) : children}
          {banner && (
            <Text c="red" size="sm" role="alert">
              {banner}
            </Text>
          )}
          <Center>
            <Button
              type="submit"
              fw="normal"
              mt="md"
              loading={loading}
              w={submitFullWidth ? '100%' : '25%'}
            >
              {submitLabel || 'Submit'}
            </Button>
          </Center>
          {footer}
        </Stack>
      </form>
    </Box>
  );
};

export default Form;
