import { Facebook } from 'arctic';
import { LinkedSignInFailedException } from '@/modules/linked-sign-in/linked-sign-in.exception';
import {
  callbackUrl,
  SignInProviderName,
  type ProviderProfile,
  type SignInProvider,
} from './sign-in-provider';

type FacebookMe = { id: string; name: string; email?: string };

/** The profile in Facebook's /me. It confirms most addresses but never says which, so none counts as verified (ADR 0005). */
export const facebookProfile = ({ id, name, email }: FacebookMe): ProviderProfile => ({
  providerUserId: id,
  email: email ?? null,
  emailVerified: false,
  fullName: name,
});

export const facebook = (appId: string, appSecret: string): SignInProvider => {
  const client = new Facebook(appId, appSecret, callbackUrl(SignInProviderName.FACEBOOK));
  return {
    name: SignInProviderName.FACEBOOK,
    authorizationUrl: (state) => client.createAuthorizationURL(state, ['email', 'public_profile']),
    fetchProfile: async (code) => {
      const tokens = await client.validateAuthorizationCode(code);
      const response = await fetch('https://graph.facebook.com/me?fields=id,name,email', {
        headers: { authorization: `Bearer ${tokens.accessToken()}` },
      });
      if (!response.ok) {
        throw new LinkedSignInFailedException();
      }
      // No email for accounts registered by phone, or when the user declines to share it
      return facebookProfile((await response.json()) as FacebookMe);
    },
  };
};
