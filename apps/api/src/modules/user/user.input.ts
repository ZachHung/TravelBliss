import { IsDate, IsEmail, IsOptional, MinLength, ValidateBy } from 'class-validator';
import { Field, InputType } from 'type-graphql';
import { User } from './user.entity';

/**
 * Every password a user sets (registering, changing, setting): 8 characters to 72 bytes of UTF-8. bcrypt reads only
 * the first 72 bytes, so a longer one would be accepted and partly ignored. Counted in bytes, so a password in a
 * non-Latin script reaches the limit in fewer characters. Sign-in doesn't check it: a too-long password just fails.
 */
const IsNewPassword = (): PropertyDecorator => (target, property) => {
  MinLength(8)(target, property);
  // Buffer.byteLength, not class-validator's IsByteLength: that uses encodeURI, which throws on a lone surrogate
  ValidateBy({
    name: 'maxBytes',
    validator: {
      validate: (value) => typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 72,
      defaultMessage: () => '$property must be at most 72 bytes',
    },
  })(target, property);
};

@InputType()
export class RegisterInput implements Partial<User> {
  @IsDate()
  @Field()
  public readonly birthday: Date;

  @IsEmail()
  @Field()
  public readonly email: string;

  @Field()
  public readonly fullName: string;

  @Field()
  public readonly phoneNumber: string;

  @IsNewPassword()
  @Field()
  public readonly password: string;

  @Field()
  public readonly username: string;
}

@InputType()
export class LoginInput implements Readonly<Pick<User, 'password'>> {
  @Field()
  public readonly password: string;

  @Field()
  public readonly usernameOrEmailOrPhone: string;

  @Field({ nullable: true })
  public readonly hasRefresh?: boolean;
}

@InputType()
export class EditInfoInput implements Partial<RegisterInput> {
  @IsOptional()
  @IsDate()
  @Field({ nullable: true })
  public readonly birthday?: Date;

  @IsOptional()
  @IsEmail()
  @Field({ nullable: true })
  public readonly email?: string;

  @Field({ nullable: true })
  public readonly fullName?: string;

  @Field({ nullable: true })
  public readonly username?: string;
}

@InputType()
export class ChangePasswordInput {
  @MinLength(8)
  @Field()
  public readonly oldPassword!: string;

  @IsNewPassword()
  @Field()
  public readonly newPassword!: string;
}

@InputType()
export class SetPasswordInput {
  @IsNewPassword()
  @Field()
  public readonly password!: string;
}
