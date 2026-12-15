import { Priority, Role } from '@prisma/client';
import {
  IsEnum,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BlankToUndefined, CleanText } from '../../common/transforms';

const FINITE = { allowNaN: false, allowInfinity: false } as const;

/**
 * Body of `POST /issues`. Clients can no longer choose `type`, `restrictToRole`
 * or location-hierarchy ids: everything not declared here is stripped by the
 * global ValidationPipe (`whitelist`).
 */
export class ReportIssueDto {
  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @CleanText({ blankToUndefined: true })
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @CleanText({ blankToUndefined: true })
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsEnum(Priority)
  priority?: Priority;

  @IsOptional()
  @IsNumber(FINITE)
  @Min(-90)
  @Max(90)
  locationLat?: number;

  @IsOptional()
  @IsNumber(FINITE)
  @Min(-180)
  @Max(180)
  locationLng?: number;

  @IsOptional()
  @CleanText({ blankToUndefined: true })
  @IsString()
  @MaxLength(500)
  address?: string;

  /** Direct assignment by an authorised user (otherwise round-robin applies). */
  @IsOptional()
  @BlankToUndefined()
  @IsUUID()
  assignedToId?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsISO8601({ strict: true })
  deadline?: string;
}

/** Body of `POST /issues/tasks`. */
export class CreateTaskDto extends ReportIssueDto {
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(Role)
  restrictToRole?: Role;
}
