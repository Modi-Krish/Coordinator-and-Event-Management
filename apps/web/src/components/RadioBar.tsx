"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Power, Radio, X } from "lucide-react";
import { useRadio } from "@/components/RadioProvider";
import { RadioTalkButton } from "@/components/RadioTalkButton";

/** The radio at the bottom of every other page while it is on. */
export function RadioBar() {
  const { frequency, channel, talk, notice, soundBlocked, switchOff, dismissNotice } = useRadio();
  const pathname = usePathname();
  if (pathname?.startsWith("/radio") || (frequency === null && !notice)) return null;

  const status = !channel
    ? "Connecting..."
    : soundBlocked
      ? "Tap anywhere to hear it"
      : talk === "talking"
        ? "You are on air"
        : channel.speaker
          ? `${channel.speaker.name} is talking`
          : `${channel.listeners.length} tuned in`;

  return (
    <section aria-label="Radio" className="shrink-0 border-t border-[#1E293B] bg-[#0F1115]/95 backdrop-blur-xl px-3.5 sm:px-5 py-2">
      {notice && (
        <div role="alert" className="flex items-start gap-2 text-xs text-[#F7931A] py-1">
          <p>{notice}</p>
          <button type="button" onClick={dismissNotice} aria-label="Dismiss radio message" className="ml-auto text-white/50 hover:text-white">
            <X size={14} />
          </button>
        </div>
      )}
      {frequency !== null && (
        <div className="flex items-center gap-3">
          <Link href="/radio" className="flex items-center gap-3 min-w-0 flex-1 min-h-[44px]">
            <Radio size={20} className={`shrink-0 ${channel?.speaker ? "text-emerald-400 animate-pulse" : "text-[#F7931A]"}`} />
            <span className="flex flex-col sm:flex-row sm:items-center sm:gap-3 min-w-0">
              <span className="font-mono font-bold text-white text-base leading-tight">{frequency.toFixed(1)}</span>
              <span role="status" className="text-xs text-[#94A3B8] truncate">{status}</span>
            </span>
          </Link>
          <RadioTalkButton size="small" />
          <button
            type="button"
            onClick={switchOff}
            aria-label="Switch the radio off"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[#94A3B8] hover:text-red-400 hover:bg-white/5"
          >
            <Power size={18} />
          </button>
        </div>
      )}
    </section>
  );
}
