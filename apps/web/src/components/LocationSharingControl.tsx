"use client";

import { MapPin, WifiOff, Navigation, AlertTriangle, X, Smartphone } from "lucide-react";
import { useLocationSharing, type SharingStatus } from "@/components/LocationSharingProvider";

const STATUS: Record<SharingStatus, { label: string; color: string; icon: React.ReactNode }> = {
  off: { label: "Not sharing", color: "text-[#94A3B8]", icon: <MapPin size={14} /> },
  starting: { label: "Finding your location...", color: "text-[#F7931A]", icon: <Navigation size={14} className="animate-pulse" /> },
  live: { label: "Sharing live", color: "text-emerald-400", icon: <Navigation size={14} /> },
  waiting: { label: "On, waiting for signal", color: "text-[#F7931A]", icon: <Navigation size={14} className="animate-pulse" /> },
  elsewhere: { label: "On, other device", color: "text-[#F7931A]", icon: <Smartphone size={14} /> },
};

/** Shows and switches the sharing state that LocationSharingProvider holds; may be mounted several times. */
export function LocationSharingControl({ className = "" }: { className?: string }) {
  const { status, lastSentAt, error, permissionDenied, dismissError, start, stop } = useLocationSharing();
  const isOn = status !== "off";
  const config = STATUS[status];

  return (
    <div className={`rounded-xl border border-[#1E293B] bg-[#030304]/60 p-3 sm:p-4 backdrop-blur-sm ${className}`}>
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <div className={`p-2 rounded-lg border shrink-0 ${isOn ? "bg-emerald-500/10 border-emerald-500/30" : "bg-[#030304] border-[#1E293B]"}`}>
            <MapPin size={16} className={isOn ? "text-emerald-400" : "text-[#94A3B8]"} />
          </div>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-medium text-white truncate">Location Sharing</p>
            <p role="status" className={`text-[10px] font-mono uppercase tracking-widest flex items-center gap-1.5 ${config.color}`}>
              {config.icon}
              <span>{config.label}</span>
            </p>
          </div>
        </div>

        {isOn ? (
          <button
            type="button"
            onClick={() => void stop()}
            className="flex items-center gap-1.5 text-xs py-2 px-3 sm:px-4 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 hover:border-red-500/50 transition-all font-mono uppercase tracking-wider shrink-0 min-h-[38px]"
          >
            <WifiOff size={12} /> Stop Sharing
          </button>
        ) : (
          <button type="button" onClick={start} className="btn-primary text-xs py-2 px-3 sm:px-4 shrink-0 min-h-[38px]">
            Start Sharing
          </button>
        )}
      </div>

      {status === "elsewhere" && (
        <button type="button" onClick={start} className="mt-3 text-xs text-[#F7931A] hover:text-[#FFD600] underline">
          Share from this device instead
        </button>
      )}

      {(status === "live" || status === "waiting") && (
        <p className="text-[11px] text-[#94A3B8] mt-3">
          {lastSentAt ? `Last sent ${lastSentAt.toLocaleTimeString()}. ` : ""}
          Your position is only sent while this app is open.
        </p>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 p-3 rounded-lg bg-red-500/5 border border-red-500/20 mt-3">
          <AlertTriangle size={14} className="text-red-400 mt-0.5 flex-shrink-0" />
          <div className="text-xs text-red-300">
            <p>{error}</p>
            {permissionDenied && (
              <p className="text-[11px] text-[#94A3B8] mt-1">Click the icon next to the web address to change the permission.</p>
            )}
          </div>
          <button type="button" onClick={dismissError} aria-label="Dismiss location message" className="ml-auto text-red-400/60 hover:text-red-400">
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
