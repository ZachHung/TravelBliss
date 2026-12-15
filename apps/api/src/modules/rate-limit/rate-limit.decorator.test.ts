import { buildSchema } from 'type-graphql';
import { resolversOf } from '@/core/module';
import { modules } from '@/modules';
import { LIMITS } from './rate-limiter';

describe('@RateLimit on the API', () => {
  it("guards each guest's way in by IP", async () => {
    const schema = await buildSchema({ resolvers: resolversOf(modules), authChecker: () => true });
    const limitsOf = (field: string) =>
      schema.getMutationType()!.getFields()[field].extensions.rateLimits;

    expect(limitsOf('login')).toEqual([LIMITS.signInPerIp]);
    expect(limitsOf('register')).toEqual([LIMITS.registerPerIp]);
    expect(limitsOf('startLinkedSignIn')).toEqual([LIMITS.linkedSignInStartPerIp]);
    // Counted where the refresh cookie is read (SessionService.refresh), so a guest's page load isn't
    expect(limitsOf('refreshToken')).toBeUndefined();
  });
});
