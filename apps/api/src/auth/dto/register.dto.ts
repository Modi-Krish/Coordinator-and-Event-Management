import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { CleanText, Lowercase } from '../../common/transforms';

export class RegisterDto {
  @Lowercase()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  /** Policy applies to new passwords only (bcrypt ignores bytes past 72). */
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password!: string;

  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;
}
