import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

function build() {
  const prisma: any = {
    notification: {
      create: vi.fn(async ({ data }: any) => ({ id: 'n-1', ...data })),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'n-1', isRead: true }),
    },
  };
  const emit = vi.fn();
  const to = vi.fn(() => ({ emit }));
  const realtime: any = { server: { to } };
  return { service: new NotificationsService(prisma, realtime), prisma, to, emit, realtime };
}

describe('NotificationsService', () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  it('delivers a new notification only to the recipient\'s private room', async () => {
    await h.service.createNotification({
      recipientId: 'user-7',
      type: 'ISSUE_ASSIGNED',
      title: 't',
      message: 'm',
    });
    expect(h.to).toHaveBeenCalledWith('user:user-7');
    expect(h.emit).toHaveBeenCalledWith('notification:new', expect.objectContaining({ recipientId: 'user-7' }));
  });

  it('survives the socket server not being up yet', async () => {
    h.realtime.server = undefined;
    await expect(
      h.service.createNotification({ recipientId: 'u', type: 't', title: 't', message: 'm' }),
    ).resolves.toBeDefined();
  });

  it('lists only the caller\'s own notifications', async () => {
    await h.service.getUserNotifications('user-1');
    expect(h.prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { recipientId: 'user-1' }, take: 50 }),
    );
  });

  describe('markAsRead (no IDOR)', () => {
    it('scopes the write to the recipient inside the query itself', async () => {
      await h.service.markAsRead('user-1', 'n-1');
      expect(h.prisma.notification.updateMany).toHaveBeenCalledWith({
        where: { id: 'n-1', recipientId: 'user-1' },
        data: { isRead: true, readAt: expect.any(Date) },
      });
    });

    it("answers 404 for someone else's notification — indistinguishable from one that does not exist", async () => {
      h.prisma.notification.updateMany.mockResolvedValue({ count: 0 });
      await expect(h.service.markAsRead('attacker', 'n-1')).rejects.toThrow(NotFoundException);
      // And it never reads the row back, so nothing leaks.
      expect(h.prisma.notification.findFirstOrThrow).not.toHaveBeenCalled();
    });

    it('re-reads the row scoped to the recipient too', async () => {
      await h.service.markAsRead('user-1', 'n-1');
      expect(h.prisma.notification.findFirstOrThrow).toHaveBeenCalledWith({
        where: { id: 'n-1', recipientId: 'user-1' },
      });
    });
  });
});
