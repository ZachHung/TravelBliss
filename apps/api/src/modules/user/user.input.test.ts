import { validate } from 'class-validator';
import { ChangePasswordInput, RegisterInput, SetPasswordInput } from './user.input';

// Built at runtime: secret scanners flag password-like literals, even in tests
const ascii = (length: number) => 'a'.repeat(length);
// '€' is 1 character and 3 bytes of UTF-8
const euros = (count: number) => '€'.repeat(count);

/** Whether `field` of a fresh `Input` holding `value` passes its own validation. */
const accepts = async (Input: new () => object, field: string, value: string) =>
  (await validate(Object.assign(new Input(), { [field]: value }))).every(
    ({ property }) => property !== field
  );

describe('a new password', () => {
  it('is 8 characters to 72 bytes, counted in bytes', async () => {
    const setPassword = (value: string) => accepts(SetPasswordInput, 'password', value);

    expect(await setPassword(ascii(7))).toBe(false);
    expect(await setPassword(ascii(8))).toBe(true);
    expect(await setPassword(ascii(72))).toBe(true);
    expect(await setPassword(ascii(73))).toBe(false);
    // 24 and 25 characters: under 72 by characters, but 72 and 75 bytes
    expect(await setPassword(euros(24))).toBe(true);
    expect(await setPassword(euros(25))).toBe(false);
  });

  it('counts a malformed password (a lone surrogate, 3 bytes) without throwing, so it gets a validation error', async () => {
    await expect(accepts(SetPasswordInput, 'password', `${ascii(8)}\ud800`)).resolves.toBe(true);
    await expect(accepts(SetPasswordInput, 'password', `${ascii(71)}\ud800`)).resolves.toBe(false);
  });

  it('is checked the same way when registering, changing and setting a password', async () => {
    for (const [Input, field] of [
      [RegisterInput, 'password'],
      [ChangePasswordInput, 'newPassword'],
      [SetPasswordInput, 'password'],
    ] as const) {
      expect(await accepts(Input, field, euros(25))).toBe(false);
      expect(await accepts(Input, field, ascii(7))).toBe(false);
    }
  });

  it("doesn't limit the old password a change confirms, which may predate the rule", async () => {
    expect(await accepts(ChangePasswordInput, 'oldPassword', ascii(100))).toBe(true);
  });
});
