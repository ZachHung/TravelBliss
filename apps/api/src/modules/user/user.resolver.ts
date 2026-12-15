import { Arg, Authorized, Ctx, Mutation, Query, Resolver } from 'type-graphql';
import { SignedInUser } from '@/core/middlewares/signed-in-user.decorator';
import { CredentialService } from '@/modules/credential/credential.service';
import { RateLimit } from '@/modules/rate-limit/rate-limit.decorator';
import { LIMITS } from '@/modules/rate-limit/rate-limiter';
import { httpRefreshCookie } from '@/modules/session/refresh-cookie';
import { SessionService } from '@/modules/session/session.service';
import { UserTokens } from '@/modules/session/session.type';
import type { Context } from '@/types';
import { Role } from '@/types/enums';
import { Inject, Injectable } from '@/types/inversify';
import { User } from './user.entity';
import {
  ChangePasswordInput,
  EditInfoInput,
  LoginInput,
  RegisterInput,
  SetPasswordInput,
} from './user.input';
import { UserService } from './user.service';

@Injectable()
@Resolver((_type) => User)
export class UserResolver {
  constructor(
    @Inject(UserService) private readonly userService: UserService,
    @Inject(SessionService) private readonly sessionService: SessionService,
    @Inject(CredentialService) private readonly credentials: CredentialService
  ) {}

  @Authorized()
  @Query((_type) => User)
  public me(@SignedInUser() user: User): User {
    return user;
  }

  @Authorized(Role.ADMIN)
  @Query((_type) => [User])
  public async allUser(): Promise<User[]> {
    const response = await this.userService.getAll();
    return response;
  }

  @RateLimit(LIMITS.registerPerIp)
  @Mutation((_type) => User)
  public async register(@Arg('input') input: RegisterInput): Promise<User> {
    const response = await this.userService.register(input);
    return response;
  }

  @RateLimit(LIMITS.signInPerIp)
  @Mutation((_type) => UserTokens)
  public async login(@Arg('input') input: LoginInput, @Ctx() ctx: Context): Promise<UserTokens> {
    return this.credentials.signIn(input, httpRefreshCookie(ctx), ctx.req.ip);
  }

  @RateLimit(LIMITS.refreshPerIp)
  @Mutation((_type) => UserTokens)
  public async refreshToken(@Ctx() ctx: Context): Promise<UserTokens> {
    return this.sessionService.refresh(httpRefreshCookie(ctx));
  }

  @Authorized()
  @Mutation(() => Boolean)
  public async logout(@Ctx() ctx: Required<Context>): Promise<boolean> {
    return this.sessionService.end(ctx.auth, httpRefreshCookie(ctx));
  }

  @Authorized()
  @Mutation((_type) => User)
  public async editInfoUser(
    @Arg('input') input: EditInfoInput,
    @SignedInUser() user: User
  ): Promise<User> {
    const response = await this.userService.editInfo(input, user.id);
    return response;
  }

  // Fresh tokens: changing the password ends every other session, this device's old token included
  @Authorized()
  @Mutation((_type) => UserTokens)
  public async changePasswordUser(
    @Arg('input') input: ChangePasswordInput,
    @Ctx() ctx: Required<Context>
  ): Promise<UserTokens> {
    return this.credentials.changePassword(input, ctx.auth.user.id, httpRefreshCookie(ctx));
  }

  @Authorized()
  @Mutation((_type) => User)
  public async setPassword(
    @Arg('input') input: SetPasswordInput,
    @SignedInUser() user: User
  ): Promise<User> {
    return this.credentials.setPassword(input.password, user.id);
  }
}
