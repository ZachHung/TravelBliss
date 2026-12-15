import { type BaseEntity } from '@/core/shared/entity';
import { ErrorCode } from '@/core/shared/error-code';
import { BaseException } from '@/core/shared/exception';

export class TooManyAttemptsException extends BaseException<BaseEntity> {
  constructor(retryAfterSeconds: number) {
    super('Too many attempts, try again later', ErrorCode.TOO_MANY_ATTEMPTS);
    // The web app tells the guest how long to wait
    this.extensions.retryAfterSeconds = retryAfterSeconds;
  }
}
