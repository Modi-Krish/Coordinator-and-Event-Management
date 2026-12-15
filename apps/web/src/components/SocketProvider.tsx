"use client";

import React, { createContext, useContext, useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { API_URL } from '@/lib/api';

interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
}

const SocketContext = createContext<SocketContextType>({ socket: null, isConnected: false });

export const useSocket = () => useContext(SocketContext);

/** How long to wait before retrying when the API reports its auth provider is down. */
const RETRY_WHEN_UNAVAILABLE_MS = 5000;

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    if (!localStorage.getItem('token')) return;

    // Browsers cannot attach an Authorization header to a WebSocket, so the
    // access token travels in the Socket.IO handshake `auth` payload (the API
    // verifies it once, when the connection is made). The function form re-reads
    // the token on every (re)connection attempt.
    const socketInstance = io(API_URL, {
      auth: (cb) => cb({ token: localStorage.getItem('token') }),
      transports: ['websocket', 'polling'],
    });

    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    socketInstance.on('connect', () => setIsConnected(true));
    socketInstance.on('disconnect', () => setIsConnected(false));
    socketInstance.on('connect_error', (err) => {
      setIsConnected(false);
      // Socket.IO does not retry a connection the server's middleware refused.
      //  - "unavailable": the auth provider had a hiccup, so try again shortly.
      //  - "unauthorized": the token is no longer valid; the next REST call
      //    answers 401 and signs the user out, so there is nothing to retry.
      if (err.message === 'unavailable') {
        retryTimer = setTimeout(() => socketInstance.connect(), RETRY_WHEN_UNAVAILABLE_MS);
      }
    });

    // Published on the next tick: setting state synchronously inside an effect
    // forces a cascading render (react-hooks/set-state-in-effect).
    const publishTimer = setTimeout(() => setSocket(socketInstance), 0);

    return () => {
      clearTimeout(publishTimer);
      clearTimeout(retryTimer);
      socketInstance.disconnect();
    };
  }, []);

  return (
    <SocketContext.Provider value={{ socket, isConnected }}>
      {children}
    </SocketContext.Provider>
  );
}
