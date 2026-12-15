import { credentialModule } from './credential';
import { healthModule } from './health';
import { linkedSignInModule } from './linked-sign-in';
import { rateLimitModule } from './rate-limit';
import { sessionModule } from './session';
import { userModule } from './user';

/** Every API module: the container, the GraphQL schema and the Express routes are all built from this list. */
export const modules = [
  rateLimitModule,
  userModule,
  sessionModule,
  credentialModule,
  linkedSignInModule,
  healthModule,
];
