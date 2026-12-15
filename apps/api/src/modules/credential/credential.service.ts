import { type RefreshCookie } from '@/modules/session/refresh-cookie';
import { SessionService } from '@/modules/session/session.service';
import { UserTokens } from '@/modules/session/session.type';
import { passwordMatches } from '@/modules/user/password';
import { User } from '@/modules/user/user.entity';
import { WrongPassException } from '@/modules/user/user.exception';
import { ChangePasswordInput, LoginInput } from '@/modules/user/user.input';
import { UserService } from '@/modules/user/user.service';
import { Inject, Injectable } from '@/types/inversify';

/**
 * The credential events, each with the sessions it starts or ends (ADR 0003). Above both UserService (storage) and
 * SessionService (tokens), which depends on UserService. Disconnecting a linked sign-in is LinkedSignInService's.
 */
@Injectable()
export class CredentialService {
  constructor(
    @Inject(UserService) private readonly users: UserService,
    @Inject(SessionService) private readonly sessions: SessionService
  ) {}

  /** Starts a session, remembered (a refresh cookie) only when asked. `ip` is the client's, for the account's limits. */
  public async signIn(
    input: LoginInput,
    cookie: RefreshCookie,
    ip: string | undefined
  ): Promise<UserTokens> {
    const user = await this.users.authenticate(input, ip);
    return this.sessions.start(user.id, { remember: !!input.hasRefresh }, cookie);
  }

  /** Ends every other session, this device's old token included, and returns fresh tokens for this device. */
  public async changePassword(
    { oldPassword, newPassword }: ChangePasswordInput,
    userId: string,
    cookie: RefreshCookie
  ): Promise<UserTokens> {
    if (!(await passwordMatches(await this.users.findById(userId), oldPassword))) {
      throw new WrongPassException();
    }
    await this.users.writePassword(newPassword, userId);
    return this.sessions.endOtherSessions(userId, cookie);
  }

  /** Ends no session: until now this user could only sign in through a linked sign-in, which a password can't leak. */
  public async setPassword(password: string, userId: string): Promise<User> {
    return this.users.setPassword(password, userId);
  }
}
