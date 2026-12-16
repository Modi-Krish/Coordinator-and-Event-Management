import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CallStatus, Role } from '@prisma/client';
import { CallsService } from './calls.service';

const caller = { userId: 'caller-1', roles: [Role.STAFF], designations: [] as string[] };

function build() {
  const emit = vi.fn();
  const to = vi.fn(() => ({ emit }));
  const prisma: any = {
    user: {
      findUnique: vi.fn().mockResolvedValue({ id: 'callee-1', isActive: true }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    call: {
      create: vi.fn(async ({ data }: any) => ({
        id: 'call-1',
        status: CallStatus.RINGING,
        ...data,
        initiatedBy: { id: data.initiatedById, name: 'Caller' },
      })),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'call-1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
  const realtime: any = { server: { to } };
  const authorization: any = {
    canInitiateCall: vi.fn().mockResolvedValue(true),
    getCallContactsFilter: vi.fn().mockReturnValue({ the: 'policy' }),
  };
  return { service: new CallsService(prisma, realtime, authorization), prisma, to, emit, authorization };
}

const ringing = (overrides: Record<string, unknown> = {}) => ({
  id: 'call-1',
  initiatedById: 'caller-1',
  recipientId: 'callee-1',
  status: CallStatus.RINGING,
  startedAt: null,
  ...overrides,
});

describe('CallsService', () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  describe('initiateCall', () => {
    it('creates the call and rings only the recipient\'s private room', async () => {
      await h.service.initiateCall(caller, { recipientId: 'callee-1', callType: 'VIDEO' } as any);

      expect(h.prisma.call.create.mock.calls[0][0].data).toEqual({
        initiatedById: 'caller-1',
        recipientId: 'callee-1',
        callType: 'VIDEO',
      });
      expect(h.to).toHaveBeenCalledWith('user:callee-1');
      expect(h.emit).toHaveBeenCalledWith(
        'call:incoming',
        expect.objectContaining({ callId: 'call-1', caller: { id: 'caller-1', name: 'Caller' } }),
      );
    });

    it('refuses to call yourself', async () => {
      await expect(
        h.service.initiateCall(caller, { recipientId: 'caller-1', callType: 'AUDIO' } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('404s for an unknown or deactivated recipient', async () => {
      h.prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        h.service.initiateCall(caller, { recipientId: 'ghost', callType: 'AUDIO' } as any),
      ).rejects.toThrow(NotFoundException);

      h.prisma.user.findUnique.mockResolvedValue({ id: 'callee-1', isActive: false });
      await expect(
        h.service.initiateCall(caller, { recipientId: 'callee-1', callType: 'AUDIO' } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('403s when the call policy does not allow it, and rings nobody', async () => {
      h.authorization.canInitiateCall.mockResolvedValue(false);
      await expect(
        h.service.initiateCall(caller, { recipientId: 'callee-1', callType: 'AUDIO' } as any),
      ).rejects.toThrow(ForbiddenException);
      expect(h.prisma.call.create).not.toHaveBeenCalled();
      expect(h.emit).not.toHaveBeenCalled();
    });
  });

  describe('updateCallStatus (no IDOR, legal transitions only)', () => {
    it("404s for a stranger — same answer as a call that does not exist", async () => {
      h.prisma.call.findUnique.mockResolvedValue(ringing());
      const stranger = { userId: 'stranger', roles: [Role.STAFF], designations: [] as string[] };
      await expect(h.service.updateCallStatus(stranger, 'call-1', CallStatus.ENDED)).rejects.toThrow(NotFoundException);
      expect(h.prisma.call.updateMany).not.toHaveBeenCalled();
    });

    it('404s for a missing call', async () => {
      h.prisma.call.findUnique.mockResolvedValue(null);
      await expect(h.service.updateCallStatus(caller, 'nope', CallStatus.ENDED)).rejects.toThrow(NotFoundException);
    });

    it('lets the recipient accept or reject a ringing call, but not the caller', async () => {
      h.prisma.call.findUnique.mockResolvedValue(ringing());
      const callee = { userId: 'callee-1', roles: [Role.STAFF], designations: [] as string[] };

      await expect(h.service.updateCallStatus(callee, 'call-1', CallStatus.ACCEPTED)).resolves.toBeDefined();
      await expect(h.service.updateCallStatus(caller, 'call-1', CallStatus.ACCEPTED)).rejects.toThrow(ForbiddenException);
      await expect(h.service.updateCallStatus(caller, 'call-1', CallStatus.REJECTED)).rejects.toThrow(ForbiddenException);
    });

    it('lets the caller cancel (END) or mark MISSED before an answer, but not the recipient mark MISSED', async () => {
      h.prisma.call.findUnique.mockResolvedValue(ringing());
      const callee = { userId: 'callee-1', roles: [Role.STAFF], designations: [] as string[] };

      await expect(h.service.updateCallStatus(caller, 'call-1', CallStatus.ENDED)).resolves.toBeDefined();
      await expect(h.service.updateCallStatus(caller, 'call-1', CallStatus.MISSED)).resolves.toBeDefined();
      await expect(h.service.updateCallStatus(callee, 'call-1', CallStatus.MISSED)).rejects.toThrow(ForbiddenException);
    });

    it('stamps startedAt on accept and endedAt + duration on end', async () => {
      const callee = { userId: 'callee-1', roles: [Role.STAFF], designations: [] as string[] };

      h.prisma.call.findUnique.mockResolvedValue(ringing());
      await h.service.updateCallStatus(callee, 'call-1', CallStatus.ACCEPTED);
      expect(h.prisma.call.updateMany.mock.calls[0][0].data.startedAt).toBeInstanceOf(Date);

      const startedAt = new Date(Date.now() - 90_000);
      h.prisma.call.findUnique.mockResolvedValue(ringing({ status: CallStatus.ACCEPTED, startedAt }));
      await h.service.updateCallStatus(callee, 'call-1', CallStatus.ENDED);
      const data = h.prisma.call.updateMany.mock.calls[1][0].data;
      expect(data.endedAt).toBeInstanceOf(Date);
      expect(data.durationSeconds).toBeGreaterThanOrEqual(89);
      expect(data.durationSeconds).toBeLessThanOrEqual(92);
    });

    it.each([CallStatus.ENDED, CallStatus.REJECTED, CallStatus.MISSED, CallStatus.FAILED])(
      'a finished call (%s) can never change again',
      async (status) => {
        h.prisma.call.findUnique.mockResolvedValue(ringing({ status }));
        await expect(h.service.updateCallStatus(caller, 'call-1', CallStatus.ACCEPTED)).rejects.toThrow(ConflictException);
      },
    );

    it('cannot jump from RINGING straight to a state that skips acceptance', async () => {
      h.prisma.call.findUnique.mockResolvedValue(ringing());
      const callee = { userId: 'callee-1', roles: [Role.STAFF], designations: [] as string[] };
      await expect(h.service.updateCallStatus(callee, 'call-1', CallStatus.RINGING)).rejects.toThrow(ConflictException);
    });

    it('is a conditional update, so two simultaneous changes cannot both win', async () => {
      h.prisma.call.findUnique.mockResolvedValue(ringing());
      h.prisma.call.updateMany.mockResolvedValue({ count: 0 });
      const callee = { userId: 'callee-1', roles: [Role.STAFF], designations: [] as string[] };

      await expect(h.service.updateCallStatus(callee, 'call-1', CallStatus.ACCEPTED)).rejects.toThrow(ConflictException);
      expect(h.prisma.call.updateMany.mock.calls[0][0].where).toEqual({ id: 'call-1', status: CallStatus.RINGING });
    });
  });

  it('contacts are exactly the people the calling policy allows, without e-mail addresses', async () => {
    await h.service.getContacts(caller);

    expect(h.authorization.getCallContactsFilter).toHaveBeenCalledWith(caller);
    const args = h.prisma.user.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ the: 'policy' });
    expect(args.select).toEqual({ id: true, name: true, roles: true, designations: true });
  });

  it('history is bounded and limited to calls the user took part in', async () => {
    await h.service.getCallHistory('caller-1');
    const args = h.prisma.call.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ OR: [{ initiatedById: 'caller-1' }, { recipientId: 'caller-1' }] });
    expect(args.take).toBe(100);
  });
});
