import { defineModule } from '@/core/module';
import { RateLimitMiddleware } from './rate-limit.decorator';
import { RateLimiter } from './rate-limiter';

export const rateLimitModule = defineModule({ services: [RateLimiter, RateLimitMiddleware] });
