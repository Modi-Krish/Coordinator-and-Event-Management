import { CallStatus } from '@prisma/client';
import { IsEnum, IsIn, IsUUID } from 'class-validator';
import { CALL_TYPES } from '../../common/designations';
import { Uppercase } from '../../common/transforms';

export class InitiateCallDto {
  @IsUUID()
  recipientId!: string;

  @Uppercase()
  @IsIn(CALL_TYPES)
  callType!: (typeof CALL_TYPES)[number];
}

export class UpdateCallStatusDto {
  @IsEnum(CallStatus)
  status!: CallStatus;
}
