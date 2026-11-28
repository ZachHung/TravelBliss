import { graphql } from '@generated/codegen';

/** Exchanges the httpOnly refresh cookie for an access token; sent by session/token.ts, outside Apollo. */
export const REFRESH_TOKEN = graphql(`
  mutation RefreshToken {
    refreshToken {
      accessToken
    }
  }
`);
