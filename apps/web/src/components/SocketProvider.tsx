"use client";

import React, { createContext, useContext, useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { API_URL, AUTH_REFRESHED_EVENT, endSession, refreshSession } from '@/lib/api';

interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
}

const SocketContext = createContext<SocketContextType>({ socket: null, isConnected: false });

export const useSocket = () => useContext(SocketContext);

/** Wait before trying again when the API or its auth provider has a hiccup. */
const RETRY_WHEN_UNAVAILABLE_MS = 5_000;
/** Wait when even a freshly renewed token is refused, so this never becomes a tight loop. */
const RETRY_WHEN_REFUSED_AGAIN_MS = 30_000;

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    if (!localStorage.getItem('token')) return;

    let disposed = false;
    let tokenInUse: string | null = null;
    let lastRenewalAt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    // Browsers cannot attach an Authorization header to a WebSocket, so the
    // access token travels in the Socket.IO handshake `auth` payload (the API
    // verifies it once, when the connection is made). The function form re-reads
    // the token on every (re)connection attempt.
    const socketInstance = io(API_URL, {
      auth: (cb) => {
        tokenInUse = localStorage.getItem('token');
        cb({ token: tokenInUse });
      },
      transports: ['websocket', 'polling'],
    });

    // `active` means connected or already (re)connecting: a second connect() then
    // would open a duplicate connection.
    const connect = () => {
      if (!disposed && !socketInstance.active) socketInstance.connect();
    };
    const connectIn = (ms: number) => {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, ms);
    };

    socketInstance.on('connect', () => setIsConnected(true));
    socketInstance.on('disconnect', (reason) => {
      setIsConnected(false);
      // Socket.IO reconnects by itself, except when the server closed the connection.
      if (reason === 'io server disconnect') connectIn(RETRY_WHEN_UNAVAILABLE_MS);
    });
    socketInstance.on('connect_error', async (err) => {
      setIsConnected(false);
      // Nor does it retry a connection that the server refused:
      //  - "unavailable": the auth provider had a hiccup.
      //  - "unauthorized": the access token has expired.
      if (err.message === 'unavailable') {
        connectIn(RETRY_WHEN_UNAVAILABLE_MS);
      } else if (err.message === 'unauthorized') {
        if (Date.now() - lastRenewalAt < RETRY_WHEN_REFUSED_AGAIN_MS) {
          connectIn(RETRY_WHEN_REFUSED_AGAIN_MS);
          return;
        }
        const outcome = await refreshSession(tokenInUse);
        if (disposed) return;
        if (outcome === 'rejected') {
          endSession();
        } else if (outcome === 'renewed') {
          lastRenewalAt = Date.now();
          connect();
        } else {
          connectIn(RETRY_WHEN_UNAVAILABLE_MS);
        }
      }
    });

    window.addEventListener(AUTH_REFRESHED_EVENT, connect);

    // Published on the next tick: setting state synchronously inside an effect
    // forces a cascading render (react-hooks/set-state-in-effect).
    const publishTimer = setTimeout(() => setSocket(socketInstance), 0);

    return () => {
      disposed = true;
      clearTimeout(publishTimer);
      clearTimeout(retryTimer);
      window.removeEventListener(AUTH_REFRESHED_EVENT, connect);
      socketInstance.disconnect();
    };
  }, []);

  return (
    <SocketContext.Provider value={{ socket, isConnected }}>
      {children}
    </SocketContext.Provider>
  );
}
