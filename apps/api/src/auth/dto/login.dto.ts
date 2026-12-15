import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Lowercase } from '../../common/transforms';

export class LoginDto {
  @Lowercase()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  /** No strength policy here: accounts created under older rules must still sign in. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}
