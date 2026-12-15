import { Role } from '@prisma/client';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { DESIGNATIONS, type Designation } from '../../common/designations';
import { BlankToUndefined, CleanText, Lowercase, UppercaseEach } from '../../common/transforms';

export class CreateUserDto {
  @Lowercase()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @CleanText({ blankToUndefined: true })
  @IsString()
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsEnum(Role, { each: true })
  roles?: Role[];

  /** Single-role form used by the Team page; `roles` wins when both are sent. */
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(Role)
  role?: Role;

  @IsOptional()
  @UppercaseEach()
  @IsArray()
  @ArrayMaxSize(DESIGNATIONS.length)
  @ArrayUnique()
  @IsIn(DESIGNATIONS, { each: true })
  designations?: Designation[];

  /** Honoured for ADMIN callers only; everyone else becomes the manager. */
  @IsOptional()
  @BlankToUndefined()
  @IsUUID()
  reportingManagerId?: string;
}

export class UpdateRolesDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsEnum(Role, { each: true })
  roles?: Role[];

  @IsOptional()
  @UppercaseEach()
  @IsArray()
  @ArrayMaxSize(DESIGNATIONS.length)
  @ArrayUnique()
  @IsIn(DESIGNATIONS, { each: true })
  designations?: Designation[];
}

export class SetLocationSharingDto {
  @IsBoolean()
  enabled!: boolean;
}
