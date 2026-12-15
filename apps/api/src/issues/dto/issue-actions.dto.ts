import { IssueStatus, IssueType, Priority } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { BlankToUndefined, CleanText } from '../../common/transforms';

export class UpdateStatusDto {
  @IsEnum(IssueStatus)
  status!: IssueStatus;

  @IsOptional()
  @CleanText({ blankToUndefined: true })
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class AssignIssueDto {
  @IsUUID()
  assigneeId!: string;

  @IsOptional()
  @CleanText({ blankToUndefined: true })
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class UpdatePriorityDto {
  @IsEnum(Priority)
  priority!: Priority;
}

export class ListIssuesQueryDto {
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(IssueType)
  type?: IssueType;
}
