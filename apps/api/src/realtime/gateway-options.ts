import type { GatewayMetadata } from '@nestjs/websockets';
import { isAllowedOrigin } from '../common/env';

/**
 * Every gateway shares one Socket.IO server, which is created with the options of
 * whichever gateway Nest starts first. They must therefore all pass the same ones.
 */
export const GATEWAY_OPTIONS: GatewayMetadata = {
  cors: {
    // Allow-list, evaluated per request (never `*`).
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
      callback(null, isAllowedOrigin(origin)),
  },
};
