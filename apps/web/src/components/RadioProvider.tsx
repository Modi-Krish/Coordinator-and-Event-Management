"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useCall } from "@/components/CallProvider";
import { useSocket } from "@/components/SocketProvider";
import { RadioAudio } from "@/lib/radioAudio";
import { useCurrentUser } from "@/lib/useCurrentUser";
import { describeMediaError } from "@/lib/webrtc";

export const RADIO_MIN = 88;
export const RADIO_MAX = 108;
export const DEFAULT_FREQUENCY = 100;

export interface RadioPerson {
  id: string;
  name: string;
}

interface Channel {
  frequency: number;
  listeners: RadioPerson[];
  speaker: RadioPerson | null;
}

/** `opening`: the button is held, but the microphone or the frequency is not ready yet. */
export type TalkState = "idle" | "opening" | "talking";

interface RadioContextValue {
  /** The chosen frequency while the radio is on, otherwise null. */
  frequency: number | null;
  /** Null until the server has confirmed the frequency, and while the connection is down. */
  channel: Channel | null;
  talk: TalkState;
  notice: string | null;
  /** The browser holds the sound back until the user touches the page. */
  soundBlocked: boolean;
  keepScreenOn: boolean;
  setKeepScreenOn: (on: boolean) => void;
  tune: (frequency: number) => void;
  switchOff: () => void;
  press: () => void;
  release: () => void;
  enableSound: () => void;
  dismissNotice: () => void;
}

const RadioContext = createContext<RadioContextValue | null>(null);

export function useRadio(): RadioContextValue {
  const value = useContext(RadioContext);
  if (!value) throw new Error("useRadio needs a RadioProvider");
  return value;
}

const ON_KEY = "radio-on"; // sessionStorage: this tab had the radio on before a reload
const LAST_KEY = "radio-frequency";
const SCREEN_KEY = "radio-keep-screen-on";
/** Sound sent after the button is let go, so the last syllable is not cut off. */
const TAIL_MS = 200;
const ACK_TIMEOUT_MS = 5_000;
/** The microphone took this long: the user was answering the permission question, not talking. */
const PRESS_TIMEOUT_MS = 5_000;

const JOIN_ERRORS: Record<string, string> = {
  forbidden: "The radio is for staff only.",
  rate_limited: "You changed the frequency very often. Wait a few seconds, then try again.",
};

const isFrequency = (value: number) => value >= RADIO_MIN && value <= RADIO_MAX;

export function lastFrequency(): number {
  const stored = Number(localStorage.getItem(LAST_KEY));
  return isFrequency(stored) ? stored : DEFAULT_FREQUENCY;
}

/**
 * The team radio: hold the button to talk, everybody on the frequency hears it.
 * Lives in the layout, so it keeps playing while the user changes page.
 */
export function RadioProvider({ children }: { children: React.ReactNode }) {
  const { socket, isConnected } = useSocket();
  const { callState } = useCall();
  const myId = useCurrentUser()?.id;
  const inCall = callState !== "IDLE";

  const [frequency, setFrequency] = useState<number | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [talk, setTalkState] = useState<TalkState>("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [keepScreenOn, setKeepScreenOnState] = useState(true);

  const audioRef = useRef<RadioAudio | null>(null);
  const talkRef = useRef<TalkState>("idle");
  /** The current press of the button: a new object each time, null once let go. */
  const pressRef = useRef<object | null>(null);
  const tailRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const speakerRef = useRef<string | null>(null);
  const inCallRef = useRef(false);

  const setTalk = useCallback((next: TalkState) => {
    talkRef.current = next;
    setTalkState(next);
  }, []);

  const showChannel = useCallback((next: Channel | null) => {
    speakerRef.current = next?.speaker?.id ?? null;
    setChannel(next);
  }, []);

  /** Microphone off at once; the frequency is handed back if this user had asked for it. */
  const stopTalking = useCallback(() => {
    clearTimeout(tailRef.current);
    pressRef.current = null;
    audioRef.current?.stopTalking();
    if (talkRef.current !== "idle") {
      if (socket?.connected) socket.emit("radio:release", {});
      setTalk("idle");
    }
  }, [socket, setTalk]);

  const switchOff = useCallback(() => {
    stopTalking();
    sessionStorage.removeItem(ON_KEY);
    if (socket?.connected) socket.emit("radio:leave", {});
    audioRef.current?.close();
    audioRef.current = null;
    setFrequency(null);
    showChannel(null);
    setSoundBlocked(false);
  }, [socket, stopTalking, showChannel]);

  const tune = useCallback(
    (next: number) => {
      stopTalking();
      setNotice(null);
      if (audioRef.current) {
        audioRef.current.stopPlaying();
        audioRef.current.resume();
      } else {
        const fail = () => {
          switchOff();
          setNotice(
            window.isSecureContext
              ? "Your browser cannot play the radio. Update it, then try again."
              : "Browsers only allow the radio over a secure (https) connection.",
          );
        };
        try {
          const audio = new RadioAudio(setSoundBlocked);
          audioRef.current = audio;
          audio.whenReady().catch(() => {
            if (audioRef.current === audio) fail();
          });
        } catch {
          fail();
          return;
        }
      }
      localStorage.setItem(LAST_KEY, String(next));
      sessionStorage.setItem(ON_KEY, String(next));
      showChannel(null);
      setFrequency(next);
    },
    [stopTalking, switchOff, showChannel],
  );

  // After a reload the radio comes back on the same frequency.
  useEffect(() => {
    const timer = setTimeout(() => {
      setKeepScreenOnState(localStorage.getItem(SCREEN_KEY) !== "off");
      const stored = Number(sessionStorage.getItem(ON_KEY));
      if (isFrequency(stored)) tune(stored);
    }, 0);
    return () => clearTimeout(timer);
    // Only once, when the app opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tunes in on the server, and again after every reconnect.
  useEffect(() => {
    if (!socket || !isConnected || frequency === null) return;
    let current = true;
    const join = () => {
      socket
        .timeout(ACK_TIMEOUT_MS)
        .emit("radio:join", { frequency }, (err: Error | null, answer?: Channel & { status: string }) => {
          if (!current) return;
          if (err || !answer) {
            join();
          } else if (answer.status === "ok") {
            showChannel({ frequency: answer.frequency, listeners: answer.listeners, speaker: answer.speaker });
          } else {
            switchOff();
            setNotice(JOIN_ERRORS[answer.status] ?? "This frequency does not exist.");
          }
        });
    };
    join();
    return () => {
      current = false;
    };
  }, [socket, isConnected, frequency, switchOff, showChannel]);

  useEffect(() => {
    if (!socket || frequency === null) return;

    const onState = (state: Channel) => {
      if (state.frequency !== frequency) return;
      const before = speakerRef.current;
      showChannel(state);
      if (!before || before === speakerRef.current) return;
      audioRef.current?.finishPlaying();
      if (before !== myId && !inCallRef.current && talkRef.current === "idle") audioRef.current?.beep("over");
    };
    const onAudio = (packet: ArrayBuffer) => {
      // A call has priority; the radio is silent meanwhile.
      if (!inCallRef.current) audioRef.current?.play(packet);
    };
    const onCutOff = ({ reason }: { reason: string }) => {
      if (talkRef.current === "idle") return;
      stopTalking();
      setNotice(
        reason === "time_limit"
          ? "One transmission can last a minute. Press the button again to go on."
          : "Your voice did not reach the server, so the frequency was freed for others. Please try again.",
      );
    };
    const onReplaced = () => {
      switchOff();
      setNotice("The radio was turned on in another tab or on another device, so it is off here.");
    };
    const onDisconnect = () => {
      stopTalking();
      audioRef.current?.finishPlaying();
      showChannel(null);
    };

    socket.on("radio:state", onState);
    socket.on("radio:audio", onAudio);
    socket.on("radio:cut_off", onCutOff);
    socket.on("radio:replaced", onReplaced);
    socket.on("disconnect", onDisconnect);
    return () => {
      socket.off("radio:state", onState);
      socket.off("radio:audio", onAudio);
      socket.off("radio:cut_off", onCutOff);
      socket.off("radio:replaced", onReplaced);
      socket.off("disconnect", onDisconnect);
    };
  }, [socket, frequency, myId, stopTalking, switchOff, showChannel]);

  useEffect(() => {
    inCallRef.current = inCall;
    if (!inCall) return;
    audioRef.current?.stopPlaying();
    const timer = setTimeout(stopTalking, 0);
    return () => clearTimeout(timer);
  }, [inCall, stopTalking]);

  const press = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !socket?.connected || !channel || inCallRef.current) return;
    audio.resume();
    setNotice(null);

    if (talkRef.current === "talking") {
      // Pressed again before the last syllable was out: simply go on.
      clearTimeout(tailRef.current);
      pressRef.current = {};
      return;
    }
    if (talkRef.current === "opening") return;

    const busy = (name?: string) => {
      stopTalking();
      audio.beep("busy");
      setNotice(`${name ?? "Somebody"} is talking. Wait until they have finished.`);
    };
    if (channel.speaker && channel.speaker.id !== myId) {
      busy(channel.speaker.name);
      return;
    }

    const thisPress = {};
    pressRef.current = thisPress;
    const isHeld = () => pressRef.current === thisPress;
    setTalk("opening");

    const pressedAt = performance.now();
    const waited = () => performance.now() - pressedAt;
    const tellReady = () => setNotice("The microphone is ready. Hold the button to talk.");
    let onAir = false;
    const early: ArrayBuffer[] = []; // spoken before the server said yes
    let opened: boolean;
    try {
      opened = await audio.startTalking((packet) => {
        if (onAir) socket.emit("radio:audio", packet);
        else early.push(packet);
      }, isHeld);
    } catch (err) {
      if (audioRef.current !== audio || (pressRef.current && !isHeld())) return;
      stopTalking();
      setNotice(describeMediaError(err));
      return;
    }
    if (!opened) {
      if (waited() > 1_000 && audioRef.current === audio && !pressRef.current) tellReady();
      return;
    }
    if (waited() > PRESS_TIMEOUT_MS) {
      stopTalking();
      tellReady();
      return;
    }

    socket
      .timeout(ACK_TIMEOUT_MS)
      .emit("radio:talk", {}, (err: Error | null, answer?: { status: string; speaker?: RadioPerson }) => {
        if (!isHeld()) return; // let go meanwhile; the frequency was handed back then
        if (err || !answer || answer.status === "not_tuned") {
          stopTalking();
          setNotice("The server did not answer. Please try again.");
        } else if (answer.status === "busy") {
          busy(answer.speaker?.name);
        } else {
          onAir = true;
          early.forEach((packet) => socket.emit("radio:audio", packet));
          setTalk("talking");
          navigator.vibrate?.(40);
        }
      });
  }, [socket, channel, myId, stopTalking, setTalk]);

  const release = useCallback(() => {
    if (!pressRef.current) return;
    if (talkRef.current === "talking") {
      pressRef.current = null;
      clearTimeout(tailRef.current);
      tailRef.current = setTimeout(stopTalking, TAIL_MS);
    } else {
      stopTalking();
    }
  }, [stopTalking]);

  // Never stay on the air unnoticed: leaving the window lets the button go.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) release();
      else audioRef.current?.resume();
    };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [release]);

  // Any touch of the page is enough for the browser to allow the sound.
  const enableSound = useCallback(() => audioRef.current?.resume(), []);
  useEffect(() => {
    if (!soundBlocked) return;
    window.addEventListener("pointerup", enableSound);
    window.addEventListener("keydown", enableSound);
    return () => {
      window.removeEventListener("pointerup", enableSound);
      window.removeEventListener("keydown", enableSound);
    };
  }, [soundBlocked, enableSound]);

  // A phone that locks its screen stops the page, and with it the radio.
  const isOn = frequency !== null;
  useEffect(() => {
    if (!isOn || !keepScreenOn || !navigator.wakeLock) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const acquire = async () => {
      if (document.hidden) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (done) void next.release();
        else lock = next;
      } catch {
        // Refused, for example at low battery; the radio works without it.
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire); // hiding the page drops the lock
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, [isOn, keepScreenOn]);

  useEffect(() => () => audioRef.current?.close(), []);

  const setKeepScreenOn = useCallback((on: boolean) => {
    localStorage.setItem(SCREEN_KEY, on ? "on" : "off");
    setKeepScreenOnState(on);
  }, []);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const value = useMemo(
    () => ({
      frequency,
      channel,
      talk,
      notice,
      soundBlocked,
      keepScreenOn,
      setKeepScreenOn,
      tune,
      switchOff,
      press,
      release,
      enableSound,
      dismissNotice,
    }),
    [frequency, channel, talk, notice, soundBlocked, keepScreenOn, setKeepScreenOn, tune, switchOff, press, release, enableSound, dismissNotice],
  );
  return <RadioContext.Provider value={value}>{children}</RadioContext.Provider>;
}
