import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';

/**
 * Authentication happens once, in the gateway's handshake middleware, which
 * stores the verified principal on `socket.data.user`. This guard only makes
 * that precondition explicit for every message handler.
 */
@Injectable()
export class WsAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const client = context.switchToWs().getClient<Socket>();
    if (!client.data?.user) {
      throw new WsException('Unauthorized access');
    }
    return true;
  }
}
