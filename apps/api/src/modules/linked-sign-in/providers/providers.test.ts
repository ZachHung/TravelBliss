import { dev } from './dev';
import { facebookProfile } from './facebook';
import { googleProfile } from './google';

describe('provider profiles', () => {
  it("Google: verified only when the id token's email_verified is exactly true", () => {
    const claims = { sub: 'g-1', email: 'an@example.com', name: 'An' };

    expect(googleProfile({ ...claims, email_verified: true })).toEqual({
      providerUserId: 'g-1',
      email: 'an@example.com',
      emailVerified: true,
      fullName: 'An',
    });
    for (const emailVerified of [false, undefined, 'true']) {
      expect(googleProfile({ ...claims, email_verified: emailVerified }).emailVerified).toBe(false);
    }
  });

  it('Facebook: never verified, since its API does not say', () => {
    expect(facebookProfile({ id: 'f-1', name: 'An', email: 'an@example.com' })).toEqual({
      providerUserId: 'f-1',
      email: 'an@example.com',
      emailVerified: false,
      fullName: 'An',
    });
  });
});

describe('dev provider', () => {
  it('returns the profile picked on its consent page', async () => {
    const profile = { providerUserId: 'd-1', email: '', fullName: 'Dev' };
    const devCode = Buffer.from(JSON.stringify(profile)).toString('base64url');

    expect(await dev().fetchProfile(devCode, '')).toEqual({
      ...profile,
      email: null,
      emailVerified: false,
    });
  });
});
