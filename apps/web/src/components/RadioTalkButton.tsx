"use client";

import { Mic } from "lucide-react";
import { useCall } from "@/components/CallProvider";
import { useRadio } from "@/components/RadioProvider";

const LOOK = {
  talking: "bg-red-600 border-red-400 text-white shadow-[0_0_50px_rgba(239,68,68,0.6)] scale-[1.03]",
  opening: "bg-[#EA580C]/40 border-[#F7931A] text-white",
  listening: "bg-emerald-500/10 border-emerald-500/50 text-emerald-300",
  idle: "bg-gradient-to-tr from-[#EA580C] to-[#F7931A] border-[#F7931A] text-white shadow-[0_0_30px_rgba(234,88,12,0.35)]",
};
const LABEL = { talking: "On air", opening: "Wait...", listening: "Listening", idle: "Hold to talk" };

/** Hold to talk: with a finger, the mouse, or the space bar. */
export function RadioTalkButton({ size }: { size: "large" | "small" }) {
  const { channel, talk, press, release } = useRadio();
  const { callState } = useCall();
  const state = talk === "idle" && channel?.speaker ? "listening" : talk;
  const isKey = (e: React.KeyboardEvent) => e.key === " " || e.key === "Enter";

  return (
    <button
      type="button"
      disabled={!channel || callState !== "IDLE"}
      aria-label="Hold to talk on the radio"
      aria-pressed={talk === "talking"}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Keeps the press when the finger slips off the button.
        e.currentTarget.setPointerCapture(e.pointerId);
        press();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={(e) => {
        if (!isKey(e)) return;
        e.preventDefault();
        if (!e.repeat) press();
      }}
      onKeyUp={(e) => {
        if (isKey(e)) release();
      }}
      onBlur={release}
      onContextMenu={(e) => e.preventDefault()}
      className={`touch-none select-none [-webkit-touch-callout:none] shrink-0 flex items-center justify-center font-heading font-bold border-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
        size === "large" ? "w-44 h-44 sm:w-52 sm:h-52 rounded-full flex-col gap-3 text-lg" : "h-11 px-4 rounded-full gap-2 text-sm"
      } ${LOOK[state]}`}
    >
      <Mic size={size === "large" ? 48 : 18} />
      <span>{LABEL[state]}</span>
    </button>
  );
}
