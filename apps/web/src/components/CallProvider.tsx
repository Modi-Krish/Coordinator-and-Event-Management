"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useSocket } from './SocketProvider';
import { Phone, PhoneOff, Mic, MicOff, Video, VideoOff, AlertTriangle, X } from 'lucide-react';

interface CallContextType {
  initiateCall: (targetUserId: string, targetName: string, isVideo?: boolean) => void;
  endCall: () => void;
  acceptCall: () => void;
  rejectCall: () => void;
  callState: 'IDLE' | 'RINGING' | 'IN_CALL' | 'OUTGOING';
  remoteStream: MediaStream | null;
  localStream: MediaStream | null;
  isMuted: boolean;
  toggleMute: () => void;
}

const CallContext = createContext<CallContextType | null>(null);

export const useCall = () => {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used within a CallProvider");
  return ctx;
};

type CallState = 'IDLE' | 'RINGING' | 'IN_CALL' | 'OUTGOING';

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { socket, isConnected } = useSocket();
  const [callState, setCallState] = useState<CallState>('IDLE');
  const [callerName, setCallerName] = useState('Unknown');
  const [isVideo, setIsVideo] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);

  const peerConnection = useRef<RTCPeerConnection | null>(null);
  // Refs keep socket handlers and async callbacks synced without re-subscribing mid-call.
  const targetIdRef = useRef<string | null>(null);
  const callStateRef = useRef<CallState>('IDLE');
  const isVideoRef = useRef(false);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  // Counts ended calls: tells a permission prompt that its call is already over.
  const endedCalls = useRef(0);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);

  const updateCallState = useCallback((next: CallState) => {
    callStateRef.current = next;
    setCallState(next);
  }, []);

  const cleanup = useCallback(() => {
    endedCalls.current += 1;
    pendingCandidatesRef.current = [];
    if (peerConnection.current) {
      peerConnection.current.onicecandidate = null;
      peerConnection.current.ontrack = null;
      peerConnection.current.onconnectionstatechange = null;
      peerConnection.current.close();
      peerConnection.current = null;
    }
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    remoteStreamRef.current?.getTracks().forEach((t) => t.stop());
    remoteStreamRef.current = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    targetIdRef.current = null;
    isVideoRef.current = false;
    setLocalStream(null);
    setRemoteStream(null);
    setIsMuted(false); // the next call starts with a live microphone, so do not show it as muted
    setIsCameraOff(false);
    updateCallState('IDLE');
  }, [updateCallState]);

  const flushPendingCandidates = useCallback(async (pc: RTCPeerConnection) => {
    const queued = pendingCandidatesRef.current.splice(0);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn('Failed to add queued ICE candidate:', err);
      }
    }
  }, []);

  // Initialize WebRTC PeerConnection with the explicit peer ID (never a stale state closure)
  const initPeerConnection = useCallback((peerUserId: string) => {
    if (peerConnection.current) {
      peerConnection.current.close();
    }

    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    });

    pc.onicecandidate = (event) => {
      if (event.candidate && targetIdRef.current === peerUserId) {
        const candidate = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
        socket?.emit('call:signal', {
          targetUserId: peerUserId,
          signal: { type: 'candidate', candidate },
        });
      }
    };

    pc.ontrack = (event) => {
      let stream = event.streams?.[0];
      if (!stream) {
        stream = remoteStreamRef.current ?? new MediaStream();
        if (!stream.getTracks().some((t) => t.id === event.track.id)) {
          stream.addTrack(event.track);
        }
      }
      remoteStreamRef.current = stream;
      setRemoteStream(new MediaStream(stream.getTracks()));
      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = stream;
        remoteVideoRef.current.play().catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        updateCallState('IN_CALL');
      } else if (pc.connectionState === 'failed') {
        setCallError('Call connection failed. Check your network or firewall settings.');
        cleanup();
      }
    };

    peerConnection.current = pc;
    return pc;
  }, [socket, cleanup, updateCallState]);

  const getMedia = useCallback(async (video: boolean) => {
    const endedBefore = endedCalls.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
      if (endedCalls.current !== endedBefore) {
        // The call ended while the browser was asking: do not leave the microphone on.
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = stream;
      setLocalStream(stream);
      return stream;
    } catch (err) {
      console.error('Failed to get media:', err);
      return null;
    }
  }, []);

  useEffect(() => {
    if (localVideoRef.current && localStream) {
      localVideoRef.current.srcObject = localStream;
      localVideoRef.current.play().catch(() => {});
    }
  }, [localStream, callState, isVideo]);

  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) {
      remoteVideoRef.current.srcObject = remoteStream;
      remoteVideoRef.current.play().catch(() => {});
    }
  }, [remoteStream, callState, isVideo]);

  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleSignal = async (data: {
      fromUserId: string;
      signal: { type: string; sdp?: string; candidate?: RTCIceCandidateInit };
      callerName?: string;
      isVideo?: boolean;
    }) => {
      const { fromUserId, signal, callerName: incomingName, isVideo: incomingVideo } = data;

      if (signal.type === 'offer') {
        // Never let a second incoming call hijack a call already in progress.
        if (callStateRef.current !== 'IDLE' && targetIdRef.current !== fromUserId) {
          socket.emit('call:reject', { callerId: fromUserId });
          return;
        }

        setCallError(null);
        pendingCandidatesRef.current = [];
        targetIdRef.current = fromUserId;
        const videoEnabled = Boolean(incomingVideo);
        isVideoRef.current = videoEnabled;
        setIsVideo(videoEnabled);
        setCallerName(incomingName || 'Caller');
        updateCallState('RINGING');

        const pc = initPeerConnection(fromUserId);
        await pc.setRemoteDescription(new RTCSessionDescription(signal as RTCSessionDescriptionInit));
        await flushPendingCandidates(pc);
      } else if (signal.type === 'answer') {
        if (fromUserId !== targetIdRef.current || !peerConnection.current) return;
        await peerConnection.current.setRemoteDescription(
          new RTCSessionDescription(signal as RTCSessionDescriptionInit),
        );
        await flushPendingCandidates(peerConnection.current);
      } else if (signal.type === 'candidate') {
        if (fromUserId !== targetIdRef.current || !signal.candidate) return;
        const pc = peerConnection.current;
        if (pc && pc.remoteDescription) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
          } catch (err) {
            console.warn('Failed to add ICE candidate:', err);
          }
        } else {
          pendingCandidatesRef.current.push(signal.candidate);
        }
      }
    };

    const handleAccepted = () => {
      if (callStateRef.current !== 'IDLE') {
        updateCallState('IN_CALL');
      }
    };

    const handleRejected = (data?: { responderId?: string }) => {
      if (!data?.responderId || data.responderId === targetIdRef.current) {
        cleanup();
      }
    };

    socket.on('call:signal', handleSignal);
    socket.on('call:accepted', handleAccepted);
    socket.on('call:rejected', handleRejected);

    return () => {
      socket.off('call:signal', handleSignal);
      socket.off('call:accepted', handleAccepted);
      socket.off('call:rejected', handleRejected);
    };
  }, [socket, isConnected, initPeerConnection, flushPendingCandidates, cleanup, updateCallState]);

  const initiateCall = async (id: string, name: string, video = false) => {
    if (callStateRef.current !== 'IDLE') return;
    setCallError(null);
    pendingCandidatesRef.current = [];
    targetIdRef.current = id;
    isVideoRef.current = video;
    setCallerName(name);
    setIsVideo(video);
    updateCallState('OUTGOING');

    const endedBefore = endedCalls.current;
    const stream = await getMedia(video);
    if (endedCalls.current !== endedBefore) return; // hung up before media resolved
    if (!stream) {
      cleanup();
      setCallError(`Unable to access microphone${video ? ' or camera' : ''}. Please grant browser permissions.`);
      return;
    }

    const pc = initPeerConnection(id);
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    socket?.emit('call:signal', {
      targetUserId: id,
      isVideo: video,
      signal: { type: offer.type, sdp: offer.sdp },
    });
  };

  const acceptCall = async () => {
    const peerId = targetIdRef.current;
    const pc = peerConnection.current;
    if (!pc || !peerId) return;

    const stream = await getMedia(isVideoRef.current);
    if (!stream) {
      socket?.emit('call:reject', { callerId: peerId });
      cleanup();
      setCallError(`Unable to access microphone${isVideoRef.current ? ' or camera' : ''}. Call declined.`);
      return;
    }

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    socket?.emit('call:signal', {
      targetUserId: peerId,
      isVideo: isVideoRef.current,
      signal: { type: answer.type, sdp: answer.sdp },
    });
    socket?.emit('call:accept', { callerId: peerId });
    updateCallState('IN_CALL');
  };

  const rejectCall = () => {
    if (targetIdRef.current) {
      socket?.emit('call:reject', { callerId: targetIdRef.current });
    }
    cleanup();
  };

  const endCall = () => {
    if (targetIdRef.current) {
      socket?.emit('call:reject', { callerId: targetIdRef.current });
    }
    cleanup();
  };

  const toggleMute = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) return;
    const nextEnabled = !audioTracks[0].enabled;
    audioTracks.forEach((t) => {
      t.enabled = nextEnabled;
    });
    setIsMuted(!nextEnabled);
  };

  const toggleCamera = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length === 0) return;
    const nextEnabled = !videoTracks[0].enabled;
    videoTracks.forEach((t) => {
      t.enabled = nextEnabled;
    });
    setIsCameraOff(!nextEnabled);
  };

  return (
    <CallContext.Provider value={{ initiateCall, endCall, acceptCall, rejectCall, callState, remoteStream, localStream, isMuted, toggleMute }}>
      {children}

      {callError && callState === 'IDLE' && (
        <div role="alert" className="fixed bottom-4 right-4 z-[110] max-w-sm bg-[#1a1d24] border border-red-500/40 text-red-200 px-4 py-3 rounded-xl shadow-2xl flex items-start gap-3">
          <AlertTriangle size={18} className="text-red-400 shrink-0 mt-0.5" />
          <p className="text-xs leading-relaxed">{callError}</p>
          <button onClick={() => setCallError(null)} aria-label="Dismiss call error" className="text-white/50 hover:text-white shrink-0">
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
                  playsInline
                  className={`w-full h-full object-cover ${remoteStream ? 'opacity-100' : 'opacity-0'}`}
                />
                {!remoteStream && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <div className="w-20 h-20 bg-gradient-to-tr from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-2xl font-bold text-white">
                      {callerName.substring(0, 2).toUpperCase()}
                    </div>
                  </div>
                )}
                <video
                  ref={localVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={`w-28 h-20 sm:w-36 sm:h-24 object-cover rounded-lg border border-white/20 shadow-lg absolute bottom-3 right-3 bg-zinc-900 ${localStream && !isCameraOff ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                />
              </div>
            ) : (
              <>
                <div className="relative w-32 h-32 mb-6">
                  <div className={`absolute inset-0 rounded-full border-4 border-blue-500/30 flex items-center justify-center overflow-hidden ${callState === 'RINGING' || callState === 'OUTGOING' ? 'animate-ping' : ''}`}>
                    <div className="w-24 h-24 bg-gradient-to-tr from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-3xl font-bold text-white">
                      {callerName.substring(0, 2).toUpperCase()}
                    </div>
                  </div>
                </div>
                {/* Keep audio elements rendered (not display:none) so browsers play remote audio reliably */}
                <video ref={localVideoRef} autoPlay muted playsInline className="w-px h-px opacity-0 pointer-events-none absolute" />
                <video ref={remoteVideoRef} autoPlay playsInline className="w-px h-px opacity-0 pointer-events-none absolute" />
              </>
            )}

            <h2 className="text-2xl font-bold mb-1 text-white">{callerName}</h2>
            <p className="text-white/50 mb-8">
              {callState === 'RINGING' ? 'Incoming Call...' :
               callState === 'OUTGOING' ? 'Ringing...' : 'In Call'}
            </p>

            {/* Controls */}
            <div className="flex items-center gap-6">
              {callState === 'RINGING' && (
                <button onClick={acceptCall} aria-label="Accept call" className="w-14 h-14 bg-green-500 hover:bg-green-400 rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-110">
                  <Phone size={24} className="text-white" />
                </button>
              )}

              {callState === 'IN_CALL' && (
                <>
                  <button onClick={toggleMute} aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'} className={`w-14 h-14 rounded-full flex items-center justify-center shadow-lg transition-colors ${isMuted ? 'bg-red-500/20 text-red-500' : 'bg-white/10 hover:bg-white/20 text-white'}`}>
                    {isMuted ? <MicOff size={24} /> : <Mic size={24} />}
                  </button>
                  {isVideo && (
                    <button onClick={toggleCamera} aria-label={isCameraOff ? 'Turn camera on' : 'Turn camera off'} className={`w-14 h-14 rounded-full flex items-center justify-center shadow-lg transition-colors ${isCameraOff ? 'bg-red-500/20 text-red-500' : 'bg-white/10 hover:bg-white/20 text-white'}`}>
                      {isCameraOff ? <VideoOff size={24} /> : <Video size={24} />}
                    </button>
                  )}
                </>
              )}

              <button onClick={callState === 'RINGING' ? rejectCall : endCall} aria-label={callState === 'RINGING' ? 'Decline call' : 'End call'} className="w-14 h-14 bg-red-500 hover:bg-red-400 rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-110">
                <PhoneOff size={24} className="text-white" />
              </button>
            </div>

          </div>
        </div>
      )}
    </CallContext.Provider>
  );
}
