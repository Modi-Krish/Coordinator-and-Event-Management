"use client";

import { useEffect, useRef, useState } from "react";
import { Minus, Plus, Power, User, Volume2, X } from "lucide-react";
import { DEFAULT_FREQUENCY, RADIO_MAX, RADIO_MIN, lastFrequency, useRadio } from "@/components/RadioProvider";
import { RadioTalkButton } from "@/components/RadioTalkButton";
import { useSocket } from "@/components/SocketProvider";
import { hasRole, useCurrentUser } from "@/lib/useCurrentUser";

const REFRESH_MS = 5_000;
/** Turning the dial passes many frequencies; only the one it stops at counts. */
const DIAL_SETTLE_MS = 400;

const toFrequency = (value: number) => Math.min(RADIO_MAX, Math.max(RADIO_MIN, Math.round(value * 10) / 10));
const STEP_BUTTON =
  "min-h-[48px] min-w-[48px] rounded-full border border-[#1E293B] text-white flex items-center justify-center hover:border-[#F7931A]/50 hover:bg-white/5 shrink-0";

export default function RadioPage() {
  const user = useCurrentUser();
  const { socket, isConnected } = useSocket();
  const radio = useRadio();
  const { frequency, channel, talk, notice, soundBlocked, tune } = radio;
  const isOn = frequency !== null;

  const [dial, setDial] = useState(DEFAULT_FREQUENCY);
  const [typed, setTyped] = useState<string | null>(null);
  const [inUse, setInUse] = useState<{ frequency: number; listeners: number }[]>([]);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The dial follows the radio, which can also be tuned by a reload or from the list.
  useEffect(() => {
    const timer = setTimeout(() => setDial(frequency ?? lastFrequency()), 0);
    return () => clearTimeout(timer);
  }, [frequency]);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const listenerCount = channel?.listeners.length;
  useEffect(() => {
    if (!socket || !isConnected) return;
    const load = () =>
      socket.timeout(REFRESH_MS).emit("radio:active", {}, (err: Error | null, answer?: { channels?: typeof inUse }) => {
        if (!err && answer?.channels) setInUse(answer.channels);
      });
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [socket, isConnected, frequency, listenerCount]);

  const turnTo = (value: number) => {
    const next = toFrequency(value);
    setDial(next);
    clearTimeout(settleTimer.current);
    if (isOn && next !== frequency) settleTimer.current = setTimeout(() => tune(next), DIAL_SETTLE_MS);
  };
  const switchOn = (value: number) => {
    clearTimeout(settleTimer.current);
    setDial(value);
    tune(value);
  };
  const commitTyped = () => {
    const value = Number((typed ?? "").replace(",", "."));
    if (typed?.trim() && Number.isFinite(value)) turnTo(value);
    setTyped(null);
  };

  if (user && !hasRole(user, "STAFF", "SUPERVISOR", "ADMIN")) {
    return <p className="max-w-xl mx-auto crypto-card text-sm text-[#94A3B8]">The radio is for staff only.</p>;
  }

  const status = !isOn
    ? "The radio is off"
    : !channel
      ? "Connecting..."
      : talk === "talking"
        ? "You are on air. Let go when you have finished."
        : talk === "opening"
          ? "Wait for “On air”..."
          : channel.speaker
            ? `${channel.speaker.name} is talking`
            : "Nobody is talking";

  return (
    <div className="max-w-5xl mx-auto pb-12 min-w-0">
      <header className="mb-5 sm:mb-6">
        <h1 className="text-2xl sm:text-4xl font-heading font-bold text-white tracking-tight">
          Team <span className="text-gradient">Radio</span>
        </h1>
        <p className="text-sm text-[#94A3B8] mt-2">Everybody on the same frequency hears whoever is talking.</p>
      </header>

      {notice && (
        <div role="alert" className="mb-4 flex items-start gap-3 rounded-xl border border-[#F7931A]/40 bg-[#F7931A]/10 px-4 py-3 text-sm text-white">
          <p>{notice}</p>
          <button type="button" onClick={radio.dismissNotice} aria-label="Dismiss radio message" className="ml-auto text-white/50 hover:text-white">
            <X size={16} />
          </button>
        </div>
      )}

      <div className="grid gap-4 sm:gap-6 md:grid-cols-[3fr_2fr]">
        <section aria-label="Radio" className="crypto-card flex flex-col items-center gap-6 min-w-0">
          <div className="w-full max-w-sm">
            <div className="flex items-center justify-between gap-3">
              <button type="button" onClick={() => turnTo(dial - 0.1)} aria-label="Lower frequency" className={STEP_BUTTON}>
                <Minus size={20} />
              </button>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Frequency"
                value={typed ?? dial.toFixed(1)}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setTyped(e.target.value)}
                onBlur={commitTyped}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                className="w-full min-w-0 bg-transparent text-center font-mono font-bold text-5xl sm:text-6xl text-white outline-none rounded-lg focus:ring-2 focus:ring-[#F7931A]/60"
              />
              <button type="button" onClick={() => turnTo(dial + 0.1)} aria-label="Higher frequency" className={STEP_BUTTON}>
                <Plus size={20} />
              </button>
            </div>
            <input
              type="range"
              min={RADIO_MIN}
              max={RADIO_MAX}
              step={0.1}
              value={dial}
              onChange={(e) => turnTo(Number(e.target.value))}
              aria-label="Dial"
              className="w-full mt-5 accent-[#F7931A] h-8"
            />
            <div className="flex justify-between text-xs font-mono text-[#94A3B8]">
              <span>{RADIO_MIN}</span>
              <span>{RADIO_MAX}</span>
            </div>
          </div>

          {isOn ? (
            <>
              <RadioTalkButton size="large" />
              <p role="status" className={`text-sm text-center ${channel?.speaker ? "text-emerald-300" : "text-[#94A3B8]"}`}>
                {status}
              </p>
              {soundBlocked && (
                <button type="button" onClick={radio.enableSound} className="btn-primary flex items-center gap-2 text-sm">
                  <Volume2 size={16} /> Tap to hear the radio
                </button>
              )}
              <button
                type="button"
                onClick={radio.switchOff}
                className="flex items-center gap-2 min-h-[44px] px-5 rounded-full border border-[#1E293B] text-sm text-[#94A3B8] hover:text-red-400 hover:border-red-500/40"
              >
                <Power size={16} /> Switch off
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => switchOn(dial)} className="btn-primary flex items-center gap-2 min-h-[48px] px-8">
                <Power size={18} /> Switch on
              </button>
              <p role="status" className="text-sm text-[#94A3B8]">{status}</p>
            </>
          )}
        </section>

        <div className="space-y-4 sm:space-y-6 min-w-0">
          {isOn && (
            <section aria-label="Tuned in" className="crypto-card">
              <h2 className="font-heading font-bold text-white mb-3">
                On {frequency.toFixed(1)} now{channel ? ` (${channel.listeners.length})` : ""}
              </h2>
              <ul className="space-y-2 max-h-64 overflow-y-auto">
                {channel?.listeners.map((p) => (
                  <li key={p.id} className={`flex items-center gap-2.5 text-sm ${p.id === channel.speaker?.id ? "text-emerald-300 font-bold" : "text-white"}`}>
                    {p.id === channel.speaker?.id ? <Volume2 size={15} /> : <User size={15} className="text-[#94A3B8]" />}
                    <span className="truncate">{p.name}{p.id === user?.id ? " (you)" : ""}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label="Frequencies in use" className="crypto-card">
            <h2 className="font-heading font-bold text-white mb-3">Frequencies in use</h2>
            {inUse.length === 0 ? (
              <p className="text-sm text-[#94A3B8]">None. Choose one and tell your team the number.</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {inUse.map((c) => (
                  <li key={c.frequency}>
                    <button
                      type="button"
                      onClick={() => switchOn(c.frequency)}
                      disabled={c.frequency === frequency}
                      className="min-h-[44px] px-4 rounded-full border border-[#1E293B] text-sm text-white hover:border-[#F7931A]/50 disabled:border-[#F7931A] disabled:text-[#F7931A]"
                    >
                      <span className="font-mono font-bold">{c.frequency.toFixed(1)}</span>
                      <span className="text-[#94A3B8]"> · {c.listeners} tuned in</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Good to know" className="crypto-card text-sm text-[#94A3B8] space-y-3">
            <label className="flex items-center gap-3 text-white cursor-pointer">
              <input
                type="checkbox"
                checked={radio.keepScreenOn}
                onChange={(e) => radio.setKeepScreenOn(e.target.checked)}
                className="w-5 h-5 accent-[#F7931A]"
              />
              Keep the screen on while the radio is on
            </label>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>The radio works only while this app is open. A locked phone may go silent.</li>
              <li>All staff can tune in to every frequency. Nothing is recorded.</li>
              <li>One person talks at a time, for up to a minute.</li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
