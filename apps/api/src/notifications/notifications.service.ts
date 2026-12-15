import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeGateway: RealtimeGateway,
  ) {}

  async createNotification(data: {
    recipientId: string;
    type: string;
    title: string;
    message: string;
    referenceType?: string;
    referenceId?: string;
  }) {
    const notification = await this.prisma.notification.create({ data });

    // Delivered only to the recipient's private room.
    this.realtimeGateway.server
      ?.to(`user:${data.recipientId}`)
      .emit('notification:new', notification);

    return notification;
  }

  async getUserNotifications(userId: string) {
    return this.prisma.notification.findMany({
      where: { recipientId: userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /**
   * Scoped to the recipient in the query itself, so another user's
   * notification id behaves exactly like a non-existent one (404).
   */
  async markAsRead(userId: string, notificationId: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { id: notificationId, recipientId: userId },
      data: { isRead: true, readAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Notification not found');

    return this.prisma.notification.findFirstOrThrow({
      where: { id: notificationId, recipientId: userId },
    });
  }
}
