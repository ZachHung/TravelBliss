import { decodeIdToken, Google } from 'arctic';
import {
  callbackUrl,
  SignInProviderName,
  type ProviderProfile,
  type SignInProvider,
} from './sign-in-provider';

type GoogleClaims = { sub: string; email?: string; email_verified?: unknown; name?: string };

/** The profile in Google's id token. Verified only when the claim is exactly `true`: anything else keeps no email. */
export const googleProfile = ({
  sub,
  email,
  email_verified: emailVerified,
  name,
}: GoogleClaims): ProviderProfile => ({
  providerUserId: sub,
  email: email ?? null,
  emailVerified: emailVerified === true,
  fullName: name ?? email ?? 'Google user',
});

export const google = (clientId: string, clientSecret: string): SignInProvider => {
  const client = new Google(clientId, clientSecret, callbackUrl(SignInProviderName.GOOGLE));
  return {
    name: SignInProviderName.GOOGLE,
    authorizationUrl: (state, codeVerifier) =>
      client.createAuthorizationURL(state, codeVerifier, ['openid', 'email', 'profile']),
    fetchProfile: async (code, codeVerifier) => {
      const tokens = await client.validateAuthorizationCode(code, codeVerifier);
      // Received straight from Google's token endpoint over TLS, so the signature needs no check (OIDC Core 3.1.3.7)
      return googleProfile(decodeIdToken(tokens.idToken()) as GoogleClaims);
    },
  };
};
