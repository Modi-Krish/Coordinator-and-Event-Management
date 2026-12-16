import { UseGuards } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { Server, Socket } from 'socket.io';
import { GATEWAY_OPTIONS } from './gateway-options';
import { parseRadioAudio, parseRadioFrequency } from './payloads';
import type { SocketUser } from './realtime.gateway';
import { WsAuthGuard } from './ws-auth.guard';

/** Longest single transmission, so a stuck button cannot block a frequency. */
export const MAX_TALK_MS = 60_000;
/** A speaker whose sound stops arriving (frozen tab, lost network) loses the frequency. */
export const MAX_SILENCE_MS = 3_000;
const AUDIO_WINDOW_MS = 5_000;
const AUDIO_MAX_PER_WINDOW = 150; // the web app sends about 17 packets a second
const JOIN_WINDOW_MS = 10_000;
const JOIN_MAX_PER_WINDOW = 40; // turning the dial

interface Person {
  id: string;
  name: string;
}

interface Speaker extends Person {
  socketId: string;
  talkTimer: NodeJS.Timeout;
  silenceTimer: NodeJS.Timeout;
  windowStart: number;
  packets: number;
}

interface Channel {
  frequency: number;
  /** By socket id. A person has at most one, see `join`. */
  listeners: Map<string, Person>;
  speaker: Speaker | null;
}

const room = (frequency: number) => `radio:${frequency.toFixed(1)}`;

/** Citizens report issues; the radio is for the people who work on them. */
export const canUseRadio = (user: SocketUser): boolean =>
  user.roles.some((role) => role !== Role.CITIZEN);

/**
 * Team radio: everybody tuned in to a frequency hears whoever is talking on it
 * (BR-COMMS-05). One person talks at a time. The sound is relayed and never
 * stored, and nothing here touches the database.
 *
 * All state is in memory, so this works on a single API instance only (ISSUE-12).
 */
@WebSocketGateway(GATEWAY_OPTIONS)
export class RadioGateway implements OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly channels = new Map<number, Channel>();
  /** Where each socket is tuned in. */
  private readonly tuned = new Map<string, Channel>();
  private readonly joins = new Map<string, { start: number; count: number }>();

  handleDisconnect(client: Socket) {
    this.leave(client);
    this.joins.delete(client.id);
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('radio:join')
  handleJoin(@ConnectedSocket() client: Socket, @MessageBody() body: unknown) {
    const user = client.data.user as SocketUser;
    const frequency = parseRadioFrequency(body);
    if (frequency === null) return { status: 'invalid' };
    if (!canUseRadio(user)) return { status: 'forbidden' };
    if (this.joinLimited(client.id)) return { status: 'rate_limited' };

    if (this.tuned.get(client.id)?.frequency !== frequency) {
      this.leave(client);
      this.leaveElsewhere(user.sub);

      let channel = this.channels.get(frequency);
      if (!channel) {
        channel = { frequency, listeners: new Map(), speaker: null };
        this.channels.set(frequency, channel);
      }
      channel.listeners.set(client.id, { id: user.sub, name: user.name });
      this.tuned.set(client.id, channel);
      void client.join(room(frequency));
      this.announce(channel, client);
    }
    return { status: 'ok', ...this.describe(this.tuned.get(client.id)!) };
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('radio:leave')
  handleLeave(@ConnectedSocket() client: Socket) {
    this.leave(client);
    return { status: 'ok' };
  }

  /** Which frequencies are in use, so that people can find each other. */
  @UseGuards(WsAuthGuard)
  @SubscribeMessage('radio:active')
  handleActive(@ConnectedSocket() client: Socket) {
    if (!canUseRadio(client.data.user as SocketUser)) return { status: 'forbidden' };
    return {
      status: 'ok',
      channels: [...this.channels.values()]
        .map((c) => ({ frequency: c.frequency, listeners: c.listeners.size }))
        .sort((a, b) => a.frequency - b.frequency),
    };
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('radio:talk')
  handleTalk(@ConnectedSocket() client: Socket) {
    const channel = this.tuned.get(client.id);
    if (!channel) return { status: 'not_tuned' };
    if (channel.speaker) {
      return channel.speaker.socketId === client.id
        ? { status: 'ok' }
        : { status: 'busy', speaker: this.describe(channel).speaker };
    }

    channel.speaker = {
      ...channel.listeners.get(client.id)!,
      socketId: client.id,
      talkTimer: setTimeout(() => this.cutOff(channel, 'time_limit'), MAX_TALK_MS),
      silenceTimer: setTimeout(() => this.cutOff(channel, 'no_sound'), MAX_SILENCE_MS),
      windowStart: Date.now(),
      packets: 0,
    };
    this.announce(channel);
    return { status: 'ok' };
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('radio:audio')
  handleAudio(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): void {
    const channel = this.tuned.get(client.id);
    const speaker = channel?.speaker;
    // Packets still on their way after the turn ended are normal; drop them.
    if (!channel || speaker?.socketId !== client.id) return;
    const packet = parseRadioAudio(body);
    if (!packet) return;

    const now = Date.now();
    if (now - speaker.windowStart > AUDIO_WINDOW_MS) {
      speaker.windowStart = now;
      speaker.packets = 0;
    }
    speaker.packets += 1;
    if (speaker.packets > AUDIO_MAX_PER_WINDOW) return;

    speaker.silenceTimer.refresh();
    client.to(room(channel.frequency)).emit('radio:audio', packet);
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('radio:release')
  handleRelease(@ConnectedSocket() client: Socket) {
    const channel = this.tuned.get(client.id);
    if (channel?.speaker?.socketId === client.id) this.silence(channel);
    return { status: 'ok' };
  }

  // ─────────────────────────────────────────────────────────────────────────

  private describe(channel: Channel) {
    const { speaker } = channel;
    return {
      frequency: channel.frequency,
      listeners: [...channel.listeners.values()],
      speaker: speaker && { id: speaker.id, name: speaker.name },
    };
  }

  private announce(channel: Channel, except?: Socket) {
    (except ?? this.server).to(room(channel.frequency)).emit('radio:state', this.describe(channel));
  }

  private clearSpeaker(channel: Channel) {
    if (!channel.speaker) return;
    clearTimeout(channel.speaker.talkTimer);
    clearTimeout(channel.speaker.silenceTimer);
    channel.speaker = null;
  }

  private silence(channel: Channel) {
    this.clearSpeaker(channel);
    this.announce(channel);
  }

  private cutOff(channel: Channel, reason: 'time_limit' | 'no_sound') {
    if (!channel.speaker) return;
    this.server.to(channel.speaker.socketId).emit('radio:cut_off', { reason });
    this.silence(channel);
  }

  private leave(client: Socket) {
    const channel = this.tuned.get(client.id);
    if (!channel) return;
    this.tuned.delete(client.id);
    channel.listeners.delete(client.id);
    void client.leave(room(channel.frequency));
    if (channel.speaker?.socketId === client.id) this.clearSpeaker(channel);

    if (channel.listeners.size === 0) this.channels.delete(channel.frequency);
    else this.announce(channel);
  }

  /** The radio plays in one place per person: two tabs would play everything twice. */
  private leaveElsewhere(userId: string) {
    for (const [socketId, channel] of this.tuned) {
      if (channel.listeners.get(socketId)?.id !== userId) continue;
      const other = this.server.sockets.sockets.get(socketId);
      if (!other) continue;
      other.emit('radio:replaced');
      this.leave(other);
    }
  }

  private joinLimited(socketId: string): boolean {
    const now = Date.now();
    const window = this.joins.get(socketId);
    if (!window || now - window.start > JOIN_WINDOW_MS) {
      this.joins.set(socketId, { start: now, count: 1 });
      return false;
    }
    window.count += 1;
    return window.count > JOIN_MAX_PER_WINDOW;
  }
}
