import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CallStatus, type Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth-user';
import { AuthorizationService } from '../auth/authorization.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import type { InitiateCallDto } from './dto/calls.dto';

type CallParty = 'INITIATOR' | 'RECIPIENT';

/** Legal call state changes and who may make them. */
const CALL_TRANSITIONS: Partial<Record<CallStatus, Partial<Record<CallStatus, CallParty[]>>>> = {
  [CallStatus.RINGING]: {
    [CallStatus.ACCEPTED]: ['RECIPIENT'],
    [CallStatus.REJECTED]: ['RECIPIENT'],
    [CallStatus.MISSED]: ['INITIATOR'],
    [CallStatus.ENDED]: ['INITIATOR'], // caller hangs up before an answer
    [CallStatus.FAILED]: ['INITIATOR', 'RECIPIENT'],
  },
  [CallStatus.ACCEPTED]: {
    [CallStatus.ENDED]: ['INITIATOR', 'RECIPIENT'],
    [CallStatus.FAILED]: ['INITIATOR', 'RECIPIENT'],
  },
};

const FINISHED: CallStatus[] = [
  CallStatus.ENDED,
  CallStatus.REJECTED,
  CallStatus.MISSED,
  CallStatus.FAILED,
];

@Injectable()
export class CallsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeGateway: RealtimeGateway,
    private readonly authorizationService: AuthorizationService,
  ) {}

  /** The people this user may call, for the contact list of the calls page. */
  async getContacts(caller: AuthUser) {
    return this.prisma.user.findMany({
      where: this.authorizationService.getCallContactsFilter(caller),
      orderBy: { name: 'asc' },
      select: { id: true, name: true, roles: true, designations: true },
    });
  }

  async initiateCall(caller: AuthUser, dto: InitiateCallDto) {
    if (dto.recipientId === caller.userId) {
      throw new BadRequestException('You cannot call yourself');
    }

    const recipient = await this.prisma.user.findUnique({
      where: { id: dto.recipientId },
      select: { id: true, isActive: true },
    });
    if (!recipient?.isActive) throw new NotFoundException('Recipient not found');

    if (!(await this.authorizationService.canInitiateCall(caller, recipient.id))) {
      throw new ForbiddenException('You are not allowed to call this user');
    }

    const call = await this.prisma.call.create({
      data: {
        initiatedById: caller.userId,
        recipientId: recipient.id,
        callType: dto.callType,
      },
      include: { initiatedBy: { select: { id: true, name: true } } },
    });

    // Ring the recipient (their private room only).
    this.realtimeGateway.server?.to(`user:${recipient.id}`).emit('call:incoming', {
      callId: call.id,
      callType: call.callType,
      caller: { id: call.initiatedBy.id, name: call.initiatedBy.name },
    });

    return call;
  }

  /** Only the two participants may touch a call, and only along legal transitions. */
  async updateCallStatus(user: AuthUser, callId: string, status: CallStatus) {
    const call = await this.prisma.call.findUnique({ where: { id: callId } });
    // Strangers get the same answer as for a call that does not exist.
    if (!call || (call.initiatedById !== user.userId && call.recipientId !== user.userId)) {
      throw new NotFoundException('Call not found');
    }

    const party: CallParty = call.initiatedById === user.userId ? 'INITIATOR' : 'RECIPIENT';
    const allowed = CALL_TRANSITIONS[call.status]?.[status];
    if (!allowed) {
      throw new ConflictException(`Cannot change a call from ${call.status} to ${status}`);
    }
    if (!allowed.includes(party)) {
      throw new ForbiddenException('You are not allowed to make this change to the call');
    }

    const now = new Date();
    const data: Prisma.CallUpdateManyMutationInput = { status };
    if (status === CallStatus.ACCEPTED) data.startedAt = now;
    if (FINISHED.includes(status)) data.endedAt = now;
    if (status === CallStatus.ENDED && call.startedAt) {
      data.durationSeconds = Math.max(
        0,
        Math.round((now.getTime() - call.startedAt.getTime()) / 1000),
      );
    }

    const { count } = await this.prisma.call.updateMany({
      where: { id: callId, status: call.status },
      data,
    });
    if (count === 0) throw new ConflictException('The call was changed by someone else');

    return this.prisma.call.findUniqueOrThrow({ where: { id: callId } });
  }

  async getCallHistory(userId: string) {
    return this.prisma.call.findMany({
      where: { OR: [{ initiatedById: userId }, { recipientId: userId }] },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        initiatedBy: { select: { name: true } },
        recipient: { select: { name: true } },
      },
    });
  }
}
