"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchAPI } from "@/lib/api";
import { upsertIssue } from "@/lib/issueList";
import { PhoneCall, Filter, Navigation2, Activity, WifiOff, Crosshair, Layers } from "lucide-react";
import { useSocket } from "@/components/SocketProvider";
import { useCall } from "@/components/CallProvider";
import { LocationSharingControl } from "@/components/LocationSharingControl";
import { useLocationSharing } from "@/components/LocationSharingProvider";
import { useCurrentUser, isCoordinator } from "@/lib/useCurrentUser";
import { useStaffLocations, type StaffLocation } from "@/lib/useStaffLocations";
import { IssueDetailModal } from "@/components/IssueDetailModal";
import Map, { Marker, NavigationControl, type MapRef } from "react-map-gl/maplibre";
import 'maplibre-gl/dist/maplibre-gl.css';
import * as maplibregl from 'maplibre-gl';

if (typeof window !== 'undefined') {
  maplibregl.setWorkerUrl("/maplibre-worker.mjs");
}

type MapFilter = 'ALL' | 'STAFF' | 'ISSUES' | 'LIVE_STAFF';
type MapTheme = 'DARK' | 'STREETS';

const MAP_STYLES: Record<MapTheme, string> = {
  DARK: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  STREETS: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",
};

export default function LiveMapPage() {
  const [issues, setIssues] = useState<any[]>([]);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [mapFilter, setMapFilter] = useState<MapFilter>('ALL');
  const [mapTheme, setMapTheme] = useState<MapTheme>('DARK');
  const [showLegend, setShowLegend] = useState(false);
  const mapRef = useRef<MapRef | null>(null);
  const hasCenteredRef = useRef(false);
  const { socket, isConnected } = useSocket();
  const { initiateCall } = useCall();
  const currentUser = useCurrentUser();
  const allLocations = useStaffLocations();
  const { position: ownPosition } = useLocationSharing();

  // While this browser is sharing, its own position is the freshest one.
  const teamLocations = useMemo<StaffLocation[]>(() => {
    if (!ownPosition || !currentUser) return allLocations;
    return [
      ...allLocations.filter((u) => u.userId !== currentUser.id),
      {
        userId: currentUser.id,
        name: `${currentUser.name} (you)`,
        designations: currentUser.designations ?? [],
        sharing: true,
        lat: ownPosition.lat,
        lng: ownPosition.lng,
        seenAt: null,
        locationStatus: 'LIVE',
      },
    ];
  }, [allLocations, ownPosition, currentUser]);

  const loadData = useCallback(async () => {
    try {
      const issuesData = await fetchAPI('/issues');

      setIssues(
        (issuesData || []).filter(
          (i: any) => i.status !== 'RESOLVED' && i.status !== 'CLOSED' && i.status !== 'VERIFIED' && i.status !== 'REJECTED',
        ),
      );
    } catch (err) {
      console.error("Failed to load map data", err);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Refresh lists whenever the socket reconnects so missed events are recovered.
  useEffect(() => {
    if (isConnected) {
      loadData();
    }
  }, [isConnected, loadData]);

  // Issue events; positions are handled by useStaffLocations
  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleIssueNew = (issue: any) => {
      if (issue.locationLat != null && issue.locationLng != null) {
        setIssues((prev) => upsertIssue(prev, issue));
      }
    };

    const handleIssueUpdated = (issue: any) => {
      setIssues((prev) => {
        if (['RESOLVED', 'CLOSED', 'VERIFIED', 'REJECTED'].includes(issue.status)) {
          return prev.filter((i) => i.id !== issue.id);
        }
        return upsertIssue(prev, issue);
      });
    };

    const handleIssueDeleted = (issueId: string) => {
      setIssues((prev) => prev.filter((i) => i.id !== issueId));
    };

    socket.on('issue:new', handleIssueNew);
    socket.on('issue:updated', handleIssueUpdated);
    socket.on('issue:deleted', handleIssueDeleted);

    return () => {
      socket.off('issue:new', handleIssueNew);
      socket.off('issue:updated', handleIssueUpdated);
      socket.off('issue:deleted', handleIssueDeleted);
    };
  }, [socket, isConnected]);

  const activeUserPoints = useMemo(() => {
    const withCoords = teamLocations.filter(
      (u) => u.lat !== null && u.lng !== null && u.sharing,
    );
    if (mapFilter === 'ISSUES') return [];
    if (mapFilter === 'LIVE_STAFF') return withCoords.filter((u) => u.locationStatus === 'LIVE');
    return withCoords;
  }, [teamLocations, mapFilter]);

  const activeIssuePoints = useMemo(() => {
    if (mapFilter === 'STAFF' || mapFilter === 'LIVE_STAFF') return [];
    return issues.filter((i) => i.locationLat != null && i.locationLng != null);
  }, [issues, mapFilter]);

  const totalLocatedPoints = activeUserPoints.length + activeIssuePoints.length;

  const { centerLat, centerLng, defaultZoom } = useMemo(() => {
    const lats = [
      ...activeUserPoints.map((u) => u.lat as number),
      ...activeIssuePoints.map((i) => i.locationLat as number),
    ];
    const lngs = [
      ...activeUserPoints.map((u) => u.lng as number),
      ...activeIssuePoints.map((i) => i.locationLng as number),
    ];
    if (lats.length === 0) {
      return { centerLat: 20, centerLng: 0, defaultZoom: 1.5 };
    }
    return {
      centerLat: lats.reduce((a, b) => a + b, 0) / lats.length,
      centerLng: lngs.reduce((a, b) => a + b, 0) / lngs.length,
      defaultZoom: 12,
    };
  }, [activeUserPoints, activeIssuePoints]);

  const recenterMap = useCallback(() => {
    if (!mapRef.current || totalLocatedPoints === 0) return;
    mapRef.current.flyTo({
      center: [centerLng, centerLat],
      zoom: 14,
      duration: 700,
    });
  }, [centerLat, centerLng, totalLocatedPoints]);

  // Center the map once when the first located staff/issue coordinates arrive,
  // without remounting the WebGL canvas on subsequent GPS ticks.
  useEffect(() => {
    if (totalLocatedPoints > 0 && !hasCenteredRef.current && mapRef.current) {
      hasCenteredRef.current = true;
      mapRef.current.jumpTo({ center: [centerLng, centerLat], zoom: 14 });
    }
  }, [totalLocatedPoints, centerLat, centerLng]);

  const cycleFilter = () => {
    const order: MapFilter[] = ['ALL', 'STAFF', 'LIVE_STAFF', 'ISSUES'];
    setMapFilter((prev) => order[(order.indexOf(prev) + 1) % order.length]);
  };

  const filterLabel: Record<MapFilter, string> = {
    ALL: 'All Layers',
    STAFF: 'Staff Only',
    LIVE_STAFF: 'Live Staff',
    ISSUES: 'Issues Only',
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-5.5rem)] md:h-[calc(100dvh-6rem)] max-w-7xl mx-auto min-w-0">
      <header className="mb-3 sm:mb-6 flex flex-col md:flex-row justify-between items-start md:items-end gap-3 sm:gap-4 shrink-0 min-w-0">
        <div>
          <h1 className="text-2xl sm:text-4xl font-heading font-bold text-white tracking-tight break-words">
            Live <span className="text-gradient">Map</span>
          </h1>
          <p className="text-[#94A3B8] font-mono text-xs sm:text-sm mt-1 sm:mt-2 tracking-wide uppercase">Real-time geospatial telemetry</p>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 w-full md:w-auto">
          {isCoordinator(currentUser) && (
            <LocationSharingControl className="w-full sm:w-auto" />
          )}
          <button
            onClick={cycleFilter}
            className="btn-outline text-xs sm:text-[13px] min-h-[40px] flex items-center justify-center"
            title="Cycle visible map layers"
          >
            <Filter size={15} className="mr-2" /> {filterLabel[mapFilter]}
          </button>
          <button
            onClick={() => setMapTheme((prev) => (prev === 'DARK' ? 'STREETS' : 'DARK'))}
            className="btn-outline text-xs sm:text-[13px] min-h-[40px] flex items-center justify-center"
            title="Switch map basemap style"
          >
            <Layers size={15} className="mr-2" /> {mapTheme === 'DARK' ? 'Streets' : 'Dark'}
          </button>
          {totalLocatedPoints > 0 && (
            <button
              onClick={recenterMap}
              className="btn-outline text-xs sm:text-[13px] min-h-[40px] flex items-center justify-center"
              title="Center on active markers"
            >
              <Crosshair size={15} className="mr-2" /> Recenter
            </button>
          )}
        </div>
      </header>

      <div className="flex-1 crypto-card !p-1 flex flex-col overflow-hidden relative min-w-0">
        <div className="absolute top-3 left-3 sm:top-4 sm:left-4 z-10 flex flex-col gap-2 max-w-[calc(100%-1.5rem)]">
          <div className="sm:hidden">
            <button
              onClick={() => setShowLegend(!showLegend)}
              className="bg-[#030304]/90 backdrop-blur-md px-3 py-1.5 rounded-lg border border-[#1E293B] text-[10px] font-mono uppercase tracking-wider text-[#F7931A] flex items-center gap-1.5 shadow-lg"
            >
              <Activity size={12} />
              {showLegend ? "Hide Legend" : "Show Legend"}
            </button>
          </div>
          <div className={`${showLegend ? 'block' : 'hidden'} sm:block bg-[#030304]/90 backdrop-blur-md p-3 sm:p-4 rounded-xl border border-[#1E293B] text-[9px] sm:text-[10px] font-mono uppercase tracking-widest space-y-2 sm:space-y-3 shadow-[0_0_20px_rgba(247,147,26,0.1)]`}>
            <h3 className="font-bold text-[#F7931A] border-b border-[#1E293B] pb-1.5 mb-1.5">Telemetry Legend</h3>
            <div className="flex items-center gap-2 text-[#94A3B8]">
              <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)]"></div> Live ({teamLocations.filter((u) => u.locationStatus === 'LIVE').length})
            </div>
            <div className="flex items-center gap-2 text-[#94A3B8]">
              <div className="w-2.5 h-2.5 rounded-full bg-[#EA580C] shadow-[0_0_10px_rgba(234,88,12,0.5)]"></div> Stale ({teamLocations.filter((u) => u.locationStatus === 'STALE').length})
            </div>
            <div className="flex items-center gap-2 text-[#94A3B8]">
              <div className="w-2.5 h-2.5 rounded-full bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.5)]"></div> Open Issues ({issues.filter((i) => i.locationLat != null && i.locationLng != null).length})
            </div>
            <div className="flex items-center gap-2 text-[#94A3B8] opacity-60">
              <WifiOff size={12} /> Sharing Off ({teamLocations.filter((u) => u.locationStatus === 'SHARING_DISABLED').length})
            </div>
            <div className={`flex items-center gap-2 pt-1 border-t border-[#1E293B] ${isConnected ? 'text-[#FFD600]' : 'text-red-400'}`}>
              <div className={`w-2 h-2 rounded-full ${isConnected ? 'bg-[#FFD600] animate-ping' : 'bg-red-500'}`}></div>
              {isConnected ? 'Gateway Online' : 'Gateway Offline'}
            </div>
          </div>
        </div>

        <div className="flex-1 bg-[#0F1115] relative overflow-hidden rounded-lg min-h-[400px]">
          <Map
            ref={mapRef}
            initialViewState={{
              longitude: centerLng,
              latitude: centerLat,
              zoom: totalLocatedPoints > 0 ? 14 : defaultZoom,
            }}
            onLoad={() => {
              if (totalLocatedPoints > 0 && !hasCenteredRef.current) {
                hasCenteredRef.current = true;
                mapRef.current?.jumpTo({ center: [centerLng, centerLat], zoom: 14 });
              }
            }}
            mapStyle={MAP_STYLES[mapTheme]}
            style={{ width: '100%', height: '100%' }}
            onClick={() => setSelectedUserId(null)}
          >
            <NavigationControl position="top-right" />

            {activeIssuePoints.map((issue) => (
              <Marker key={issue.id} longitude={issue.locationLng} latitude={issue.locationLat} anchor="bottom">
                <div
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedIssueId(issue.id);
                  }}
                  className="flex flex-col items-center animate-pulse cursor-pointer group"
                  title="Click to view issue details & full status"
                >
                  <span className="text-[10px] font-mono font-bold mb-1 bg-[#030304]/90 group-hover:bg-[#F7931A] text-[#94A3B8] group-hover:text-black px-2 py-0.5 rounded border border-[#1E293B] shadow-lg backdrop-blur-md max-w-[120px] sm:max-w-[180px] truncate transition-colors">
                    {issue.title}
                  </span>
                  <div className="w-6 h-6 bg-red-500/20 rounded-full flex items-center justify-center border border-red-500/50 group-hover:scale-125 transition-transform">
                    <div className="w-3 h-3 bg-red-500 rounded-full shadow-[0_0_20px_rgba(239,68,68,0.8)] border-2 border-[#0F1115]"></div>
                  </div>
                </div>
              </Marker>
            ))}

            {activeUserPoints.map((u) => (
              <Marker key={u.userId} longitude={u.lng!} latitude={u.lat!} anchor="center">
                <MapMarker
                  designation={u.designations?.[0] || 'Staff'}
                  name={u.name}
                  locationStatus={u.locationStatus}
                  seenAt={u.seenAt}
                  isOpen={selectedUserId === u.userId}
                  onToggle={() => setSelectedUserId((prev) => (prev === u.userId ? null : u.userId))}
                  onCall={u.userId === currentUser?.id ? undefined : () => initiateCall(u.userId, u.name, false)}
                />
              </Marker>
            ))}
          </Map>

          {totalLocatedPoints === 0 && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 sm:p-6 bg-black/40 backdrop-blur-sm z-0 pointer-events-none">
              <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-[#EA580C]/10 border border-[#EA580C]/30 flex items-center justify-center text-[#F7931A] mb-3 sm:mb-4 shadow-[0_0_20px_rgba(234,88,12,0.2)]">
                <Navigation2 size={24} />
              </div>
              <h3 className="text-base sm:text-lg font-heading font-bold text-white tracking-wide">No Active Signatures</h3>
              <p className="text-[11px] sm:text-xs font-mono text-[#94A3B8] max-w-sm mt-1 sm:mt-2 uppercase tracking-widest">
                Coordinators with location sharing enabled will broadcast telemetry here in real time.
              </p>
            </div>
          )}
        </div>
      </div>

      {selectedIssueId && (
        <IssueDetailModal
          issueId={selectedIssueId}
          onClose={() => setSelectedIssueId(null)}
          onUpdated={loadData}
        />
      )}
    </div>
  );
}

function MapMarker({ designation, name, locationStatus, seenAt, isOpen, onToggle, onCall }: any) {
  const isLive = locationStatus === 'LIVE';
  const isStale = locationStatus === 'STALE';

  return (
    <div
      className="relative group cursor-pointer"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <div className="relative flex flex-col items-center">
        {/* Tooltip (opens on hover or click for touch devices) */}
        <div className={`absolute bottom-full mb-3 transition-all bg-[#030304]/95 backdrop-blur-md text-sm p-4 rounded-xl border border-[#1E293B] shadow-[0_0_30px_rgba(247,147,26,0.2)] whitespace-nowrap z-20 min-w-[160px] ${isOpen ? 'opacity-100 pointer-events-auto translate-y-0' : 'opacity-0 pointer-events-none translate-y-2 group-hover:opacity-100 group-hover:pointer-events-auto group-hover:translate-y-0'}`}>
          <p className="font-heading font-bold text-white">{name}</p>
          <p className="text-[#F7931A] font-mono text-[10px] uppercase tracking-widest mt-1">{designation}</p>
          <div className="mt-2 text-[10px] font-mono flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${isLive ? 'bg-emerald-400 animate-ping' : isStale ? 'bg-amber-400' : 'bg-zinc-500'}`}></span>
            <span className={isLive ? 'text-emerald-400 font-semibold' : isStale ? 'text-amber-400' : 'text-zinc-400'}>
              {isLive ? 'LIVE' : isStale ? 'STALE' : locationStatus}
            </span>
          </div>
          {seenAt && (
            <p className="text-[9px] text-[#94A3B8]/70 mt-1">
              Last seen: {new Date(seenAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'medium' })}
            </p>
          )}
          {onCall && <div className="flex items-center gap-2 mt-3 pt-3 border-t border-[#1E293B]">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCall();
              }}
              className="flex-1 btn-primary py-1.5 text-[10px] tracking-widest flex items-center justify-center gap-1.5"
            >
              <PhoneCall size={11} /> CALL
            </button>
          </div>}
        </div>

        {/* Marker */}
        <div className={`w-11 h-11 rounded-full border ${isLive ? 'border-emerald-400 bg-emerald-500/20' : 'border-[#F7931A] bg-gradient-to-tr from-[#EA580C] to-[#F7931A]'} flex items-center justify-center shadow-[0_0_20px_rgba(234,88,12,0.6)] relative z-0 hover:scale-110 transition-transform`}>
          <span className="text-xs font-heading font-bold text-white">{name.substring(0, 2).toUpperCase()}</span>
        </div>
        <div className={`w-3.5 h-3.5 rounded-full border-2 border-[#0F1115] absolute -bottom-0.5 -right-0.5 ${isLive ? 'bg-emerald-400' : isStale ? 'bg-amber-400' : 'bg-[#1E293B]'} shadow-[0_0_8px_currentColor]`}></div>
        <span className="mt-1.5 text-[10px] font-mono font-semibold text-white bg-[#030304]/90 border border-[#1E293B] px-2 py-0.5 rounded shadow whitespace-nowrap">
          {name}
        </span>
      </div>
    </div>
  );
}
