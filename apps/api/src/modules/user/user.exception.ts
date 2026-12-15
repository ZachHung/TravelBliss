import { ErrorCode } from '@/core/shared/error-code';
import { BaseException } from '@/core/shared/exception';
import { type User } from './user.entity';

export class UserNotFoundException extends BaseException<User> {
  constructor() {
    super('User not found', ErrorCode.USER_NOT_FOUND);
  }
}

export class UserExistException extends BaseException<User> {
  constructor(where?: keyof User) {
    super('User already exist', ErrorCode.USER_EXISTED, where);
  }
}

export class WrongPassException extends BaseException<User> {
  constructor() {
    super('Wrong password', ErrorCode.WRONG_PASSWORD);
  }
}

/** A failed sign-in: an unknown account and a wrong password look the same, so the form can't reveal who has one. */
export class InvalidCredentialsException extends BaseException<User> {
  constructor() {
    super('Wrong username or password', ErrorCode.INVALID_CREDENTIALS);
  }
}

export class PasswordAlreadySetException extends BaseException<User> {
  constructor() {
    super('This user already has a password', ErrorCode.PASSWORD_ALREADY_SET, 'password');
  }
}
