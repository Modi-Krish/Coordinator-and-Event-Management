"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useSocket } from './SocketProvider';
import { Phone, PhoneOff, Mic, MicOff, Video, VideoOff, Info, X } from 'lucide-react';
import {
  createPeerConnection,
  describeMediaError,
  newCallId,
  openMicrophoneAndCamera,
  startRinging,
} from '@/lib/webrtc';

type CallState = 'IDLE' | 'RINGING' | 'IN_CALL' | 'OUTGOING';
type MediaConnState = 'connecting' | 'connected' | 'reconnecting';
/** Understood by the server, see CALL_END_REASONS in apps/api/src/realtime/payloads.ts. */
type EndReason = 'busy' | 'declined' | 'ended' | 'no-answer' | 'failed';

interface CallContextType {
  initiateCall: (targetUserId: string, targetName: string, isVideo?: boolean) => void;
  callState: CallState;
}

const CallContext = createContext<CallContextType | null>(null);

export const useCall = () => {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used within a CallProvider");
  return ctx;
};

/** The caller gives up after this long. */
const RING_TIMEOUT_MS = 45_000;
/** Stops the ringing if the caller vanished without a word. */
const INCOMING_TIMEOUT_MS = 60_000;

/** Everything that belongs to one call, so nothing can leak into the next one. */
interface Call {
  id: string;
  peerId: string;
  peerName: string;
  video: boolean;
  /** Whether this user agreed to show their own picture. */
  withCamera: boolean;
  state: Exclude<CallState, 'IDLE'>;
  /** Incoming calls: the caller's offer, answered when the user accepts. */
  offer: RTCSessionDescriptionInit | null;
  pc: RTCPeerConnection | null;
  local: MediaStream | null;
  /** Candidates of the other side that arrived before its description was set. */
  incoming: RTCIceCandidateInit[];
  /** Own candidates found before the offer or answer was sent; null afterwards. */
  outgoing: RTCIceCandidateInit[] | null;
  wasConnected: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

interface SignalMessage {
  fromUserId: string;
  callId?: string;
  callerName?: string;
  isVideo?: boolean;
  signal: { type: string; sdp?: string; candidate?: RTCIceCandidateInit };
}

/** Pages opened before version 1.4.2 send no call id; then only the person can be compared. */
const belongsTo = (call: Call | null, peerId: string | undefined, callId: string | undefined): call is Call =>
  !!call && call.peerId === peerId && (!callId || call.id === callId);

function endMessage(call: Call, reason: string | undefined): string | null {
  if (reason === 'failed') return `The call with ${call.peerName} could not be connected.`;
  if (call.state === 'RINGING') return `Missed call from ${call.peerName}.`;
  if (call.state === 'OUTGOING') {
    return reason === 'busy' ? `${call.peerName} is on another call.` : `${call.peerName} declined the call.`;
  }
  return null; // a normal hang-up explains itself
}

function attachStream(el: HTMLMediaElement | null, stream: MediaStream | null) {
  if (!el || !stream || el.srcObject === stream) return;
  el.srcObject = stream;
  el.play().catch((err) => {
    if (err?.name !== 'AbortError') console.warn('The browser did not start playback:', err);
  });
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { socket } = useSocket();
  const callRef = useRef<Call | null>(null);

  // What the window shows; `callRef` is the truth for everything else.
  const [callState, setCallState] = useState<CallState>('IDLE');
  const [mediaConnState, setMediaConnState] = useState<MediaConnState>('connecting');
  const [peerName, setPeerName] = useState('');
  const [isVideo, setIsVideo] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);

  const isCurrent = useCallback((call: Call) => callRef.current === call, []);

  /** Ends a call on this side: connection closed, microphone and camera released. */
  const finish = useCallback((call: Call, message: string | null = null) => {
    if (callRef.current !== call) return;
    callRef.current = null;
    clearTimeout(call.timer);
    call.pc?.close();
    call.local?.getTracks().forEach((t) => t.stop());
    setLocalStream(null);
    setRemoteStream(null);
    setHasRemoteVideo(false);
    setIsMuted(false);
    setIsCameraOff(false);
    setMediaConnState('connecting');
    setCallState('IDLE');
    setNotice(message);
  }, []);

  const hangUp = useCallback((call: Call, reason: EndReason, message: string | null = null) => {
    socket?.emit('call:reject', { callerId: call.peerId, callId: call.id, reason });
    finish(call, message);
  }, [socket, finish]);

  const setState = useCallback((call: Call, state: Call['state']) => {
    call.state = state;
    setCallState(state);
  }, []);

  const begin = useCallback((call: Call) => {
    callRef.current = call;
    setPeerName(call.peerName);
    setIsVideo(call.video);
    setNotice(null);
    setState(call, call.state);
  }, [setState]);

  const emitSignal = useCallback((call: Call, signal: unknown, onAck?: (status: string | undefined) => void) => {
    socket?.emit(
      'call:signal',
      { targetUserId: call.peerId, callId: call.id, isVideo: call.video, signal },
      (ack?: { status?: string }) => {
        if (callRef.current === call) onAck?.(ack?.status);
      },
    );
  }, [socket]);

  /** Sends the offer or answer, then the candidates that were found meanwhile. */
  const sendDescription = useCallback((call: Call, onAck?: (status: string | undefined) => void) => {
    const { type, sdp } = call.pc!.localDescription!;
    emitSignal(call, { type, sdp }, onAck);
    const found = call.outgoing ?? [];
    call.outgoing = null;
    found.forEach((candidate) => emitSignal(call, { type: 'candidate', candidate }));
  }, [emitSignal]);

  const connect = useCallback((call: Call): RTCPeerConnection => {
    const pc = createPeerConnection();
    call.pc = pc;

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || callRef.current !== call) return;
      if (call.outgoing) call.outgoing.push(candidate.toJSON());
      else emitSignal(call, { type: 'candidate', candidate: candidate.toJSON() });
    };

    pc.ontrack = ({ streams, track }) => {
      if (callRef.current !== call) return;
      const stream = streams[0] ?? new MediaStream([track]);
      setRemoteStream(stream);
      if (track.kind === 'video') setHasRemoteVideo(true);
    };

    pc.onconnectionstatechange = () => {
      if (callRef.current !== call) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        call.wasConnected = true;
        setMediaConnState('connected');
      } else if (state === 'disconnected') {
        setMediaConnState('reconnecting');
      } else if (state === 'failed') {
        hangUp(
          call,
          'failed',
          call.wasConnected
            ? `The connection to ${call.peerName} was lost.`
            : `The call with ${call.peerName} could not be connected. One of you may be on a network that blocks calls. Try another network, for example Wi-Fi instead of mobile data.`,
        );
      }
    };
    return pc;
  }, [emitSignal, hangUp]);

  const setRemoteDescription = useCallback(async (call: Call, description: RTCSessionDescriptionInit) => {
    await call.pc!.setRemoteDescription(description);
    for (const candidate of call.incoming.splice(0)) {
      await call.pc!.addIceCandidate(candidate).catch((err) => console.warn('Candidate refused:', err));
    }
  }, []);

  /** Returns null when there is no microphone (the call is over then) or the call ended meanwhile. */
  const openMedia = useCallback(async (call: Call): Promise<MediaStream | null> => {
    try {
      const stream = await openMicrophoneAndCamera(call.withCamera);
      if (callRef.current !== call) {
        // The call ended while the browser was asking: do not leave the microphone on.
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      call.local = stream;
      setLocalStream(stream);
      return stream;
    } catch (err) {
      if (callRef.current === call) hangUp(call, 'failed', describeMediaError(err));
      return null;
    }
  }, [hangUp]);

  const failUnexpectedly = useCallback((call: Call, err: unknown) => {
    if (callRef.current !== call) return;
    console.error('Call setup failed:', err);
    hangUp(call, 'failed', `The call with ${call.peerName} could not be connected.`);
  }, [hangUp]);

  const initiateCall = useCallback(async (peerId: string, name: string, video = false) => {
    if (callRef.current) return;
    if (!socket?.connected) {
      setNotice('You are offline right now. Please wait a moment and try again.');
      return;
    }
    const call: Call = {
      id: newCallId(), peerId, peerName: name, video, withCamera: video, state: 'OUTGOING',
      offer: null, pc: null, local: null, incoming: [], outgoing: [], wasConnected: false,
    };
    begin(call);

    const stream = await openMedia(call);
    if (!stream) return;
    try {
      const pc = connect(call);
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      // Without a camera of our own we can still see the other person.
      if (video && stream.getVideoTracks().length === 0) pc.addTransceiver('video', { direction: 'recvonly' });
      await pc.setLocalDescription(await pc.createOffer());
      if (!isCurrent(call)) return;

      sendDescription(call, (status) => {
        if (status === 'ok') return;
        const messages: Record<string, string> = {
          unavailable: `${name} is not online right now.`,
          forbidden: `You are not allowed to call ${name}.`,
          rate_limited: 'Too many call attempts. Please wait a few seconds and try again.',
        };
        finish(call, messages[status ?? ''] ?? 'The call could not be started. Please try again.');
      });
      call.timer = setTimeout(() => hangUp(call, 'no-answer', `${name} did not answer.`), RING_TIMEOUT_MS);
    } catch (err) {
      failUnexpectedly(call, err);
    }
  }, [socket, begin, openMedia, connect, isCurrent, sendDescription, finish, hangUp, failUnexpectedly]);

  const answer = useCallback(async (call: Call) => {
    if (callRef.current !== call || call.state !== 'RINGING' || !call.offer) return;
    clearTimeout(call.timer);
    setState(call, 'IN_CALL');
    // Right away, before the browser asks for the microphone: the caller stops
    // waiting and the other tabs and devices stop ringing.
    socket?.emit('call:accept', { callerId: call.peerId, callId: call.id });

    const stream = await openMedia(call);
    if (!stream) return;
    try {
      const pc = connect(call);
      await setRemoteDescription(call, call.offer);
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      await pc.setLocalDescription(await pc.createAnswer());
      if (callRef.current === call) sendDescription(call);
    } catch (err) {
      failUnexpectedly(call, err);
    }
  }, [socket, setState, openMedia, connect, setRemoteDescription, sendDescription, failUnexpectedly]);

  useEffect(() => {
    if (!socket) return;

    const onOffer = (data: SignalMessage) => {
      const current = callRef.current;
      const callId = data.callId ?? newCallId();
      let calledEachOther = false;

      if (current) {
        if (current.peerId !== data.fromUserId) {
          socket.emit('call:reject', { callerId: data.fromUserId, callId, reason: 'busy' });
          return;
        }
        if (current.id === callId) return;
        if (current.state === 'OUTGOING') {
          // Both dialled at the same moment. Both sides keep the call with the smaller id.
          if (current.id < callId) return;
          calledEachOther = true;
          hangUp(current, 'ended');
        } else {
          // The same person calls again, so their earlier call is gone (page reloaded).
          finish(current);
        }
      }

      const call: Call = {
        id: callId,
        peerId: data.fromUserId,
        peerName: data.callerName || 'Unknown caller',
        video: !!data.isVideo,
        withCamera: !!data.isVideo && (!calledEachOther || !!current?.withCamera),
        state: 'RINGING',
        offer: data.signal as RTCSessionDescriptionInit,
        pc: null, local: null, incoming: [], outgoing: [], wasConnected: false,
      };
      begin(call);
      if (calledEachOther) {
        void answer(call);
      } else {
        call.timer = setTimeout(() => finish(call, `Missed call from ${call.peerName}.`), INCOMING_TIMEOUT_MS);
      }
    };

    const onSignal = async (data: SignalMessage) => {
      const { signal } = data;
      if (signal.type === 'offer') {
        onOffer(data);
        return;
      }
      const call = callRef.current;
      if (!belongsTo(call, data.fromUserId, data.callId)) return;

      if (signal.type === 'answer' && call.pc?.signalingState === 'have-local-offer') {
        clearTimeout(call.timer);
        setState(call, 'IN_CALL');
        await setRemoteDescription(call, signal as RTCSessionDescriptionInit).catch((err) => failUnexpectedly(call, err));
      } else if (signal.type === 'candidate' && signal.candidate) {
        if (call.pc?.remoteDescription) {
          await call.pc.addIceCandidate(signal.candidate).catch((err) => console.warn('Candidate refused:', err));
        } else {
          call.incoming.push(signal.candidate);
        }
      }
    };

    const onAccepted = (data: { responderId?: string; callId?: string }) => {
      const call = callRef.current;
      if (!belongsTo(call, data.responderId, data.callId) || call.state !== 'OUTGOING') return;
      clearTimeout(call.timer);
      setState(call, 'IN_CALL');
    };

    const onRejected = (data: { responderId?: string; callId?: string; reason?: string }) => {
      const call = callRef.current;
      if (belongsTo(call, data.responderId, data.callId)) finish(call, endMessage(call, data.reason));
    };

    // Answered or declined in another tab or on another device of this user.
    const onHandled = (data: { peerId?: string; callId?: string }) => {
      const call = callRef.current;
      if (belongsTo(call, data.peerId, data.callId) && call.state === 'RINGING') finish(call);
    };

    socket.on('call:signal', onSignal);
    socket.on('call:accepted', onAccepted);
    socket.on('call:rejected', onRejected);
    socket.on('call:handled', onHandled);
    return () => {
      socket.off('call:signal', onSignal);
      socket.off('call:accepted', onAccepted);
      socket.off('call:rejected', onRejected);
      socket.off('call:handled', onHandled);
    };
  }, [socket, begin, answer, finish, hangUp, setState, setRemoteDescription, failUnexpectedly]);

  // Closing the page ends the call. An incoming call keeps ringing elsewhere.
  useEffect(() => {
    const leave = () => {
      const call = callRef.current;
      if (!call) return;
      if (call.state === 'RINGING') finish(call);
      else hangUp(call, 'ended');
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [finish, hangUp]);

  useEffect(() => {
    if (callState === 'RINGING') return startRinging();
  }, [callState]);

  useEffect(() => {
    attachStream(localVideoRef.current, localStream);
    attachStream(remoteVideoRef.current, remoteStream);
    // The sound has an element of its own: a <video> stays silent until the first
    // picture arrives, which may be never (camera blocked, covered or crashed).
    attachStream(remoteAudioRef.current, remoteStream);
  }, [localStream, remoteStream, callState, isVideo]);

  const endCall = () => {
    const call = callRef.current;
    if (call) hangUp(call, call.state === 'RINGING' ? 'declined' : 'ended');
  };

  const toggle = (tracks: MediaStreamTrack[] | undefined, setOff: (off: boolean) => void) => {
    if (!tracks?.length) return;
    const enabled = !tracks[0].enabled;
    tracks.forEach((t) => {
      t.enabled = enabled;
    });
    setOff(!enabled);
  };

  const hasCamera = !!localStream?.getVideoTracks().length;
  const contextValue = useMemo(() => ({ initiateCall, callState }), [initiateCall, callState]);

  const statusText =
    callState === 'RINGING'
      ? isVideo ? 'Incoming video call' : 'Incoming call'
      : callState === 'OUTGOING'
        ? 'Ringing...'
        : mediaConnState === 'connected'
          ? 'Connected'
          : mediaConnState === 'reconnecting'
            ? 'Reconnecting...'
            : 'Connecting...';

  return (
    <CallContext.Provider value={contextValue}>
      {children}

      {notice && (
        <div role="alert" className="fixed bottom-4 right-4 left-4 sm:left-auto z-[110] max-w-sm bg-[#1a1d24] border border-[#F7931A]/40 text-white px-4 py-3 rounded-xl shadow-2xl flex items-start gap-3">
          <Info size={18} className="text-[#F7931A] shrink-0 mt-0.5" />
          <p className="text-sm leading-relaxed">{notice}</p>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss call message" className="text-white/50 hover:text-white shrink-0 ml-auto">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Global Call UI Overlay */}
      {callState !== 'IDLE' && (
        <div role="dialog" aria-modal="true" aria-label="Call window" className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className={`bg-[#1a1d24] border border-white/10 rounded-2xl p-5 sm:p-8 shadow-2xl w-full ${isVideo ? 'max-w-xl' : 'max-w-sm sm:max-w-md'} flex flex-col items-center`}>

            {isVideo ? (
              <div className="relative w-full aspect-video mb-5 rounded-xl overflow-hidden bg-black border border-white/10 flex items-center justify-center">
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={`w-full h-full object-contain ${hasRemoteVideo ? 'opacity-100' : 'opacity-0'}`}
                />
                {!hasRemoteVideo && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <div className="w-20 h-20 bg-gradient-to-tr from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-2xl font-bold text-white">
                      {peerName.substring(0, 2).toUpperCase()}
                    </div>
                  </div>
                )}
                <video
                  ref={localVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={`w-28 h-20 sm:w-36 sm:h-24 object-cover rounded-lg border border-white/20 shadow-lg absolute bottom-3 right-3 bg-zinc-900 ${hasCamera && !isCameraOff ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                />
              </div>
            ) : (
              <>
                <div className="relative w-32 h-32 mb-6">
                  <div className={`absolute inset-0 rounded-full border-4 border-blue-500/30 flex items-center justify-center overflow-hidden ${callState === 'RINGING' || callState === 'OUTGOING' ? 'animate-ping' : ''}`}>
                    <div className="w-24 h-24 bg-gradient-to-tr from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-3xl font-bold text-white">
                      {peerName.substring(0, 2).toUpperCase()}
                    </div>
                  </div>
                </div>
              </>
            )}
            <audio ref={remoteAudioRef} autoPlay />

            <h2 className="text-2xl font-bold mb-1 text-white">{peerName}</h2>
            <p role="status" className={`text-white/50 ${callState === 'IN_CALL' && isVideo && localStream && !hasCamera ? 'mb-1' : 'mb-8'}`}>{statusText}</p>
            {callState === 'IN_CALL' && isVideo && localStream && !hasCamera && (
              <p className="text-xs text-white/40 mb-8">Your camera is not available, so only your voice is sent.</p>
            )}

            {/* Controls */}
            <div className="flex items-center gap-6">
              {callState === 'RINGING' && (
                <button type="button" onClick={() => callRef.current && void answer(callRef.current)} aria-label="Accept call" className="w-14 h-14 bg-green-500 hover:bg-green-400 rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-110">
                  <Phone size={24} className="text-white" />
                </button>
              )}

              {callState === 'IN_CALL' && (
                <>
                  <button type="button" onClick={() => toggle(localStream?.getAudioTracks(), setIsMuted)} aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'} className={`w-14 h-14 rounded-full flex items-center justify-center shadow-lg transition-colors ${isMuted ? 'bg-red-500/20 text-red-500' : 'bg-white/10 hover:bg-white/20 text-white'}`}>
                    {isMuted ? <MicOff size={24} /> : <Mic size={24} />}
                  </button>
                  {isVideo && hasCamera && (
                    <button type="button" onClick={() => toggle(localStream?.getVideoTracks(), setIsCameraOff)} aria-label={isCameraOff ? 'Turn camera on' : 'Turn camera off'} className={`w-14 h-14 rounded-full flex items-center justify-center shadow-lg transition-colors ${isCameraOff ? 'bg-red-500/20 text-red-500' : 'bg-white/10 hover:bg-white/20 text-white'}`}>
                      {isCameraOff ? <VideoOff size={24} /> : <Video size={24} />}
                    </button>
                  )}
                </>
              )}

              <button type="button" onClick={endCall} aria-label={callState === 'RINGING' ? 'Decline call' : 'End call'} className="w-14 h-14 bg-red-500 hover:bg-red-400 rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-110">
                <PhoneOff size={24} className="text-white" />
              </button>
            </div>

          </div>
        </div>
      )}
    </CallContext.Provider>
  );
}
