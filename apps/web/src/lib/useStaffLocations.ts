"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchAPI } from "@/lib/api";
import { useSocket } from "@/components/SocketProvider";

export type LocationStatus = "LIVE" | "STALE" | "SHARING_DISABLED" | "UNAVAILABLE";

interface Row {
  userId: string;
  name: string;
  designations: string[];
  sharing: boolean;
  lat: number | null;
  lng: number | null;
  /** When the position was received, by this browser's clock. */
  seenAt: number | null;
}

export interface StaffLocation extends Row {
  locationStatus: LocationStatus;
}

/** Same limit as LOCATION_STALE_THRESHOLD_MS in apps/api/src/users/users.service.ts. */
const STALE_AFTER_MS = 5 * 60_000;
const AGE_CHECK_MS = 30_000;
const MIN_RELOAD_INTERVAL_MS = 10_000;

function statusOf(row: Row, now: number): LocationStatus {
  if (!row.sharing) return "SHARING_DISABLED";
  if (row.seenAt === null || row.lat === null || row.lng === null) return "UNAVAILABLE";
  return now - row.seenAt <= STALE_AFTER_MS ? "LIVE" : "STALE";
}

/** The age comes from the server, so a wrong clock on this computer does not matter. */
function seenAtOf(u: { locationAgeMs?: number | null; lastLocationAt?: string | null }, now: number): number | null {
  if (typeof u.locationAgeMs === "number") return now - u.locationAgeMs;
  return u.lastLocationAt ? Date.parse(u.lastLocationAt) : null; // API older than 1.4.2
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toRow(u: any, now: number): Row {
  return {
    userId: u.userId,
    name: u.name,
    designations: u.designations ?? [],
    sharing: !!u.locationSharingEnabled,
    lat: u.lat ?? null,
    lng: u.lng ?? null,
    seenAt: seenAtOf(u, now),
  };
}

/** The positions of everybody this user may see, kept up to date while the page is open. */
export function useStaffLocations(): StaffLocation[] {
  const { socket } = useSocket();
  const [rows, setRows] = useState<Row[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const knownIds = useRef(new Set<string>());
  const lastLoadAt = useRef(0);

  const load = useCallback(async () => {
    lastLoadAt.current = Date.now();
    try {
      const data = await fetchAPI("/users/locations");
      if (!Array.isArray(data)) return;
      const loadedAt = Date.now();
      knownIds.current = new Set(data.map((u) => u.userId));
      setNow(loadedAt);
      setRows((prev) =>
        data.map((u) => {
          const row = toRow(u, loadedAt);
          // The database is up to 15 s behind the live feed: do not jump back.
          const live = prev.find((p) => p.userId === row.userId);
          return row.sharing && live?.sharing && (live.seenAt ?? 0) > (row.seenAt ?? 0)
            ? { ...row, lat: live.lat, lng: live.lng, seenAt: live.seenAt }
            : row;
        }),
      );
    } catch (err) {
      console.error("Failed to load staff locations", err);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const ageing = setInterval(() => setNow(Date.now()), AGE_CHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(ageing);
    };
  }, [load]);

  useEffect(() => {
    if (!socket) return;

    // Somebody who was added after this page was opened.
    const reloadIfUnknown = (userId: string) => {
      if (!knownIds.current.has(userId) && Date.now() - lastLoadAt.current > MIN_RELOAD_INTERVAL_MS) void load();
    };

    const onPosition = (data: { userId: string; lat: number; lng: number }) => {
      reloadIfUnknown(data.userId);
      const seenAt = Date.now();
      setNow(seenAt);
      setRows((prev) =>
        prev.map((r) => (r.userId === data.userId ? { ...r, sharing: true, lat: data.lat, lng: data.lng, seenAt } : r)),
      );
    };

    const onSharingChanged = (data: { userId: string; locationSharingEnabled: boolean }) => {
      reloadIfUnknown(data.userId);
      setRows((prev) =>
        prev.map((r) => {
          if (r.userId !== data.userId) return r;
          return data.locationSharingEnabled ? { ...r, sharing: true } : { ...r, sharing: false, lat: null, lng: null, seenAt: null };
        }),
      );
    };

    // Recovers whatever was missed while the connection was down.
    const onConnect = () => void load();

    socket.on("connect", onConnect);
    socket.on("location:update", onPosition);
    socket.on("location:sharing_changed", onSharingChanged);
    return () => {
      socket.off("connect", onConnect);
      socket.off("location:update", onPosition);
      socket.off("location:sharing_changed", onSharingChanged);
    };
  }, [socket, load]);

  return useMemo(() => rows.map((r) => ({ ...r, locationStatus: statusOf(r, now) })), [rows, now]);
}
