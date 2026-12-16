"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { fetchAPI } from "@/lib/api";
import { useSocket } from "@/components/SocketProvider";

/**
 * - `off`: not sharing.
 * - `starting`: waiting for the permission or the first position.
 * - `live`: the server is receiving positions from this browser.
 * - `waiting`: switched on, but there is no position or no connection right now.
 * - `elsewhere`: switched on, but another device of this person is sending.
 */
export type SharingStatus = "off" | "starting" | "live" | "waiting" | "elsewhere";

interface Position {
  lat: number;
  lng: number;
  accuracy?: number;
}

interface LocationSharingContextType {
  status: SharingStatus;
  /** This browser's own position while it is sharing. */
  position: Position | null;
  lastSentAt: Date | null;
  error: string | null;
  permissionDenied: boolean;
  dismissError: () => void;
  start: () => void;
  stop: () => Promise<void>;
}

const LocationSharingContext = createContext<LocationSharingContextType | null>(null);

export const useLocationSharing = () => {
  const ctx = useContext(LocationSharingContext);
  if (!ctx) throw new Error("useLocationSharing must be used within a LocationSharingProvider");
  return ctx;
};

/** Holds the id of the user who switched sharing on in this browser, so it survives a reload. */
const DEVICE_KEY = "location-sharing-device";
/** The server accepts one position every 2 s. */
const MIN_SEND_INTERVAL_MS = 3_000;
/** Browsers report movement only; somebody standing still must not look lost after 5 minutes. */
const HEARTBEAT_MS = 60_000;
/** No position accepted for this long: stop claiming that sharing is live. */
const LIVE_FOR_MS = 2.5 * HEARTBEAT_MS;
const ACK_TIMEOUT_MS = 10_000;
/** The server refuses accuracies beyond this. */
const MAX_ACCURACY_M = 100_000;

const GPS_OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 };

function readUser(): { id?: string; locationSharingEnabled?: boolean } {
  try {
    return JSON.parse(localStorage.getItem("user") ?? "{}") ?? {};
  } catch {
    return {};
  }
}

function rememberSharing(enabled: boolean) {
  const user = readUser();
  if (!user.id) return;
  localStorage.setItem("user", JSON.stringify({ ...user, locationSharingEnabled: enabled }));
  if (enabled) localStorage.setItem(DEVICE_KEY, user.id);
  else localStorage.removeItem(DEVICE_KEY);
}

const switchOnServer = (enabled: boolean) =>
  fetchAPI("/users/me/location-sharing", { method: "PATCH", body: JSON.stringify({ enabled }) });

/**
 * The one place that watches the GPS and sends positions. It lives in the
 * layout, so sharing goes on while the user moves between pages.
 */
export function LocationSharingProvider({ children }: { children: React.ReactNode }) {
  const { socket } = useSocket();
  const [status, setStatus] = useState<SharingStatus>("off");
  const [position, setPosition] = useState<Position | null>(null);
  const [lastSentAt, setLastSentAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);

  /** Counts starts and stops: an answer that belongs to an earlier round is ignored. */
  const round = useRef(0);
  const watchId = useRef<number | null>(null);
  /** The server has been told, so it accepts positions. */
  const announced = useRef(false);
  const latest = useRef<Position | null>(null);
  const latestAt = useRef(0);
  const lastAttemptAt = useRef(0);
  const lastSuccessAt = useRef(0);
  const socketRef = useRef(socket);

  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  /** Stops watching in this tab; does not touch the server. */
  const halt = useCallback((next: SharingStatus = "off") => {
    round.current += 1;
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    announced.current = false;
    latest.current = null;
    lastSuccessAt.current = 0;
    setStatus(next);
    setPosition(null);
    setLastSentAt(null);
  }, []);

  const send = useCallback((force = false) => {
    const activeSocket = socketRef.current;
    const current = latest.current;
    // While disconnected only the newest position matters; it goes out on reconnect.
    if (!announced.current || !current || !activeSocket?.connected) return;
    if (!force && Date.now() - lastAttemptAt.current < MIN_SEND_INTERVAL_MS) return;
    lastAttemptAt.current = Date.now();

    const thisRound = round.current;
    activeSocket
      .timeout(ACK_TIMEOUT_MS)
      .emit("location:update", current, (err: Error | null, ack?: { status?: string }) => {
        if (err || thisRound !== round.current) return;
        if (ack?.status === "sharing_disabled") {
          rememberSharing(false);
          halt();
          setError("Location sharing was switched off from another device.");
        } else if (ack?.status === "ok" || ack?.status === "throttled") {
          lastSuccessAt.current = Date.now();
          setLastSentAt(new Date());
          setStatus("live");
        }
      });
  }, [halt]);

  /** `announce`: sharing is being switched on now, so the server has to be told first. */
  const watch = useCallback((announce: boolean) => {
    if (watchId.current !== null) return;
    setError(null);
    setPermissionDenied(false);

    if (!navigator.geolocation) {
      setError("This browser cannot determine your location.");
      return;
    }

    round.current += 1;
    const thisRound = round.current;
    let announcing = false;
    announced.current = !announce;
    setStatus("starting");

    const onPosition = async ({ coords }: GeolocationPosition) => {
      if (thisRound !== round.current) return;
      const isFirst = latest.current === null;
      latest.current = {
        lat: coords.latitude,
        lng: coords.longitude,
        accuracy: Math.min(coords.accuracy, MAX_ACCURACY_M),
      };
      latestAt.current = Date.now();
      setPosition(latest.current);

      if (!announced.current) {
        if (announcing) return;
        announcing = true;
        try {
          await switchOnServer(true);
        } catch (err) {
          if (thisRound !== round.current) return;
          halt();
          setError(err instanceof Error ? err.message : "Location sharing could not be switched on.");
          return;
        }
        if (thisRound !== round.current) {
          // Stopped meanwhile. The two requests may have arrived in either order.
          if (watchId.current === null) switchOnServer(false).catch(() => {});
          return;
        }
        announced.current = true;
        rememberSharing(true);
      }
      send(isFirst);
    };

    const onError = (err: GeolocationPositionError) => {
      if (thisRound !== round.current) return;
      if (err.code === err.PERMISSION_DENIED) {
        const wasOn = announced.current;
        halt();
        setPermissionDenied(true);
        setError(
          window.isSecureContext
            ? "Location access is blocked for this site. Allow it in your browser, then start sharing again."
            : "Browsers only give out the location over a secure (https) connection.",
        );
        if (wasOn) {
          rememberSharing(false);
          switchOnServer(false).catch(() => {});
        }
        return;
      }
      // No signal or no answer in time happens all the time indoors: keep trying.
      if (latest.current === null) setStatus("waiting");
    };

    watchId.current = navigator.geolocation.watchPosition(onPosition, onError, GPS_OPTIONS);

    const heartbeat = setInterval(() => {
      if (thisRound !== round.current) {
        clearInterval(heartbeat);
        return;
      }
      if (lastSuccessAt.current && Date.now() - lastSuccessAt.current > LIVE_FOR_MS) setStatus("waiting");
      navigator.geolocation.getCurrentPosition(onPosition, onError, { ...GPS_OPTIONS, maximumAge: 30_000 });
    }, HEARTBEAT_MS);
  }, [halt, send]);

  const start = useCallback(() => {
    if (status === "elsewhere") halt();
    watch(true);
  }, [status, halt, watch]);

  const stop = useCallback(async () => {
    halt();
    setError(null);
    rememberSharing(false);
    try {
      await switchOnServer(false);
    } catch {
      setError("Positions are no longer sent, but the server could not be told. Your last position may stay visible.");
    }
  }, [halt]);

  // Pick up where this browser left off, and follow the other tabs: each open tab
  // sends, so sharing goes on whichever of them is closed.
  useEffect(() => {
    const follow = () => {
      const user = readUser();
      const onThisDevice = !!user.id && localStorage.getItem(DEVICE_KEY) === user.id;
      if (onThisDevice && user.locationSharingEnabled) watch(false);
      else if (watchId.current === null) setStatus(user.locationSharingEnabled ? "elsewhere" : "off");
      else if (announced.current) halt();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === DEVICE_KEY) follow();
    };

    const resume = setTimeout(follow, 0);
    window.addEventListener("storage", onStorage);
    return () => {
      clearTimeout(resume);
      window.removeEventListener("storage", onStorage);
      halt();
    };
  }, [watch, halt]);

  useEffect(() => {
    if (!socket) return;
    // After a long interruption the next heartbeat brings a current position.
    const onConnect = () => {
      if (Date.now() - latestAt.current < 1.5 * HEARTBEAT_MS) send(true);
    };
    const onDisconnect = () => setStatus((prev) => (prev === "live" ? "waiting" : prev));
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    if (socket.connected) onConnect();
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
    };
  }, [socket, send]);

  const value = useMemo(
    () => ({
      status, position, lastSentAt, error, permissionDenied, start, stop,
      dismissError: () => {
        setError(null);
        setPermissionDenied(false);
      },
    }),
    [status, position, lastSentAt, error, permissionDenied, start, stop],
  );

  return <LocationSharingContext.Provider value={value}>{children}</LocationSharingContext.Provider>;
}
