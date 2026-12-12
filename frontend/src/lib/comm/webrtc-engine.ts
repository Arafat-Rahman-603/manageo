"use client";

export interface PeerRTCState {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  remoteStream: MediaStream;
  iceRestartAttempted: boolean;
  signalChain: Promise<void>;
  disconnectRestartTimer?: number;
}

export interface WebRTCMeshCallbacks {
  onSendSignal: (
    targetUserId: string,
    signalType: "offer" | "answer" | "ice",
    payload: unknown
  ) => Promise<void> | void;
  onLocalStreamChange: (stream: MediaStream | null) => void;
  onLocalScreenStreamChange: (stream: MediaStream | null) => void;
  onRemoteStreamChange: (userId: string, stream: MediaStream | null) => void;
  onPeerConnectionStateChange?: (userId: string, state: RTCPeerConnectionState) => void;
  onScreenShareStoppedByBrowser?: () => void;
  onError?: (message: string) => void;
}

export function getFreeIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun.cloudflare.com:3478",
      ],
    },
  ];

  // Optional free self-hosted COTURN configuration if configured by deployment
  const turnUrl = process.env.NEXT_PUBLIC_TURN_URL;
  const turnUsername = process.env.NEXT_PUBLIC_TURN_USERNAME;
  const turnCredential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL;
  if (turnUrl) {
    servers.push({
      urls: turnUrl,
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnCredential ? { credential: turnCredential } : {}),
    });
  }

  return servers;
}

let cachedIceServersEntry: {
  servers: RTCIceServer[];
  expiresAt: number;
} | null = null;

/**
 * Fetches ephemeral HMAC-authenticated Coturn TURN + STUN ICE servers from the backend
 * (cached for 20 minutes), falling back cleanly to public STUN servers on offline/error.
 */
export async function fetchIceServers(): Promise<RTCIceServer[]> {
  if (cachedIceServersEntry && Date.now() < cachedIceServersEntry.expiresAt) {
    return cachedIceServersEntry.servers;
  }
  const fallback = getFreeIceServers();
  if (typeof fetch !== "function") {
    return fallback;
  }
  try {
    const res = await fetch("/api/comm/calls/ice-servers", { cache: "no-store" });
    if (!res.ok) return fallback;
    const data = (await res.json()) as { iceServers?: RTCIceServer[] };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      cachedIceServersEntry = {
        servers: data.iceServers,
        expiresAt: Date.now() + 20 * 60 * 1000,
      };
      return data.iceServers;
    }
  } catch {
    // Fallback cleanly to STUN
  }
  return fallback;
}

export class WebRTCMeshManager {
  private readonly myUserId: string;
  private readonly callbacks: WebRTCMeshCallbacks;
  private readonly iceServers: RTCIceServer[];
  private readonly peers = new Map<string, PeerRTCState>();

  private localStream: MediaStream | null = null;
  private localScreenStream: MediaStream | null = null;
  private selectedAudioDeviceId: string | undefined;
  private selectedVideoDeviceId: string | undefined;
  private audioEnabled = true;
  private videoEnabled = false;
  private destroyed = false;

  constructor(
    myUserId: string,
    callbacks: WebRTCMeshCallbacks,
    iceServers?: RTCIceServer[]
  ) {
    this.myUserId = myUserId;
    this.callbacks = callbacks;
    this.iceServers =
      iceServers && iceServers.length > 0 ? iceServers : getFreeIceServers();
  }

  private getAdaptiveVideoConstraints(deviceId?: string): MediaTrackConstraints {
    const peerCount = this.peers.size;
    const isLargeGroup = peerCount >= 3;
    return {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: isLargeGroup ? { ideal: 640, max: 960 } : { ideal: 1280, max: 1280 },
      height: isLargeGroup ? { ideal: 360, max: 540 } : { ideal: 720, max: 720 },
      frameRate: isLargeGroup ? { ideal: 24, max: 24 } : { ideal: 30, max: 30 },
    };
  }

  async initLocalMedia(options: {
    audio: boolean;
    video: boolean;
    audioDeviceId?: string;
    videoDeviceId?: string;
  }): Promise<{ audioEnabled: boolean; videoEnabled: boolean }> {
    if (this.destroyed) return { audioEnabled: false, videoEnabled: false };

    this.selectedAudioDeviceId = options.audioDeviceId;
    this.selectedVideoDeviceId = options.videoDeviceId;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      this.audioEnabled = false;
      this.videoEnabled = false;
      this.callbacks.onError?.("Media devices are unavailable in this browser context.");
      return { audioEnabled: false, videoEnabled: false };
    }

    const audioConstraint: boolean | MediaTrackConstraints = options.audio
      ? {
          ...(options.audioDeviceId ? { deviceId: { exact: options.audioDeviceId } } : {}),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      : false;

    const videoConstraint: boolean | MediaTrackConstraints = options.video
      ? this.getAdaptiveVideoConstraints(options.videoDeviceId)
      : false;

    if (!audioConstraint && !videoConstraint) {
      this.localStream = new MediaStream();
      this.audioEnabled = false;
      this.videoEnabled = false;
      this.callbacks.onLocalStreamChange(this.localStream);
      return { audioEnabled: false, videoEnabled: false };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraint,
        video: videoConstraint,
      });
      if (this.destroyed) {
        stream.getTracks().forEach((t) => t.stop());
        return { audioEnabled: false, videoEnabled: false };
      }
      this.stopStreamTracks(this.localStream);
      this.localStream = stream;
      this.audioEnabled = stream.getAudioTracks().some((t) => t.enabled);
      this.videoEnabled = stream.getVideoTracks().some((t) => t.enabled);
      this.callbacks.onLocalStreamChange(this.localStream);
      await this.syncLocalTracksToAllPeers();
      return { audioEnabled: this.audioEnabled, videoEnabled: this.videoEnabled };
    } catch {
      // Fallback: if video camera fails or is busy, try audio-only so call can still connect
      if (options.video && options.audio) {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraint,
            video: false,
          });
          if (this.destroyed) {
            audioOnly.getTracks().forEach((t) => t.stop());
            return { audioEnabled: false, videoEnabled: false };
          }
          this.stopStreamTracks(this.localStream);
          this.localStream = audioOnly;
          this.audioEnabled = audioOnly.getAudioTracks().length > 0;
          this.videoEnabled = false;
          this.callbacks.onLocalStreamChange(this.localStream);
          this.callbacks.onError?.(
            "Camera unavailable or permission denied — joined with audio only."
          );
          await this.syncLocalTracksToAllPeers();
          return { audioEnabled: this.audioEnabled, videoEnabled: false };
        } catch {
          // Audio also blocked
        }
      }

      this.localStream = new MediaStream();
      this.audioEnabled = false;
      this.videoEnabled = false;
      this.callbacks.onLocalStreamChange(this.localStream);
      this.callbacks.onError?.(
        "Microphone/camera permission denied — joined in listen-only mode."
      );
      return { audioEnabled: false, videoEnabled: false };
    }
  }

  getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  getLocalScreenStream(): MediaStream | null {
    return this.localScreenStream;
  }

  private ensureLocalStream(): MediaStream {
    if (!this.localStream) {
      this.localStream = new MediaStream();
    }
    return this.localStream;
  }

  async toggleAudio(nextEnabled: boolean): Promise<boolean> {
    if (this.destroyed) return false;
    const stream = this.ensureLocalStream();
    const audioTracks = stream.getAudioTracks();

    if (audioTracks.length > 0) {
      audioTracks.forEach((t) => {
        t.enabled = nextEnabled;
      });
      this.audioEnabled = nextEnabled;
      return nextEnabled;
    }

    if (nextEnabled && navigator.mediaDevices?.getUserMedia) {
      try {
        const captured = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(this.selectedAudioDeviceId
              ? { deviceId: { exact: this.selectedAudioDeviceId } }
              : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        const track = captured.getAudioTracks()[0];
        if (track) {
          stream.addTrack(track);
          await this.replaceOrAddTrackForAllPeers("audio", track);
          this.audioEnabled = true;
          this.callbacks.onLocalStreamChange(this.cloneStreamRef(stream));
          return true;
        }
      } catch {
        this.callbacks.onError?.("Unable to access microphone.");
      }
    }

    this.audioEnabled = false;
    return false;
  }

  async toggleVideo(nextEnabled: boolean): Promise<boolean> {
    if (this.destroyed) return false;
    const stream = this.ensureLocalStream();

    if (!nextEnabled) {
      for (const track of stream.getVideoTracks()) {
        track.stop();
        stream.removeTrack(track);
      }
      this.videoEnabled = false;
      this.callbacks.onLocalStreamChange(this.cloneStreamRef(stream));
      if (!this.localScreenStream) {
        await this.replaceOrAddTrackForAllPeers("video", null);
      }
      return false;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError?.("Camera is unavailable in this browser.");
      return false;
    }

    try {
      const captured = await navigator.mediaDevices.getUserMedia({
        video: this.getAdaptiveVideoConstraints(this.selectedVideoDeviceId),
        audio: false,
      });
      const track = captured.getVideoTracks()[0];
      if (!track) return false;

      if (this.destroyed) {
        track.stop();
        return false;
      }

      for (const old of stream.getVideoTracks()) {
        old.stop();
        stream.removeTrack(old);
      }
      stream.addTrack(track);
      this.videoEnabled = true;
      this.callbacks.onLocalStreamChange(this.cloneStreamRef(stream));

      if (!this.localScreenStream) {
        await this.replaceOrAddTrackForAllPeers("video", track);
      }
      return true;
    } catch {
      this.callbacks.onError?.("Unable to access camera.");
      this.videoEnabled = false;
      return false;
    }
  }

  async startScreenShare(): Promise<boolean> {
    if (this.destroyed) return false;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
      this.callbacks.onError?.("Screen sharing is not supported in this browser.");
      return false;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24, max: 30 } },
        audio: false,
      });

      if (this.destroyed) {
        displayStream.getTracks().forEach((t) => t.stop());
        return false;
      }

      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) {
        displayStream.getTracks().forEach((t) => t.stop());
        return false;
      }

      this.stopStreamTracks(this.localScreenStream);
      this.localScreenStream = displayStream;
      this.callbacks.onLocalScreenStreamChange(displayStream);

      screenTrack.onended = () => {
        if (!this.destroyed && this.localScreenStream === displayStream) {
          void this.stopScreenShare(true);
        }
      };

      await this.replaceOrAddTrackForAllPeers("video", screenTrack);
      return true;
    } catch {
      return false;
    }
  }

  async stopScreenShare(fromBrowserStopButton = false): Promise<void> {
    if (!this.localScreenStream) return;
    this.stopStreamTracks(this.localScreenStream);
    this.localScreenStream = null;
    this.callbacks.onLocalScreenStreamChange(null);

    const camTrack = this.videoEnabled
      ? this.localStream?.getVideoTracks()[0] || null
      : null;
    await this.replaceOrAddTrackForAllPeers("video", camTrack);

    if (fromBrowserStopButton) {
      this.callbacks.onScreenShareStoppedByBrowser?.();
    }
  }

  async switchAudioDevice(deviceId: string): Promise<void> {
    this.selectedAudioDeviceId = deviceId;
    if (!this.audioEnabled || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const captured = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: deviceId },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      const newTrack = captured.getAudioTracks()[0];
      if (!newTrack) return;
      const stream = this.ensureLocalStream();
      for (const old of stream.getAudioTracks()) {
        old.stop();
        stream.removeTrack(old);
      }
      stream.addTrack(newTrack);
      await this.replaceOrAddTrackForAllPeers("audio", newTrack);
      this.callbacks.onLocalStreamChange(this.cloneStreamRef(stream));
    } catch {
      this.callbacks.onError?.("Failed to switch microphone.");
    }
  }

  async switchVideoDevice(deviceId: string): Promise<void> {
    this.selectedVideoDeviceId = deviceId;
    if (!this.videoEnabled || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const captured = await navigator.mediaDevices.getUserMedia({
        video: this.getAdaptiveVideoConstraints(deviceId),
        audio: false,
      });
      const newTrack = captured.getVideoTracks()[0];
      if (!newTrack) return;
      const stream = this.ensureLocalStream();
      for (const old of stream.getVideoTracks()) {
        old.stop();
        stream.removeTrack(old);
      }
      stream.addTrack(newTrack);
      if (!this.localScreenStream) {
        await this.replaceOrAddTrackForAllPeers("video", newTrack);
      }
      this.callbacks.onLocalStreamChange(this.cloneStreamRef(stream));
    } catch {
      this.callbacks.onError?.("Failed to switch camera.");
    }
  }

  ensurePeer(remoteUserId: string): PeerRTCState | null {
    if (this.destroyed || remoteUserId === this.myUserId) return null;
    const existing = this.peers.get(remoteUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 6,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });

    const polite = this.myUserId < remoteUserId;
    const remoteStream = new MediaStream();
    const state: PeerRTCState = {
      pc,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      remoteStream,
      iceRestartAttempted: false,
      signalChain: Promise.resolve(),
    };

    this.peers.set(remoteUserId, state);

    // Attach current local audio & active video (screen share takes priority over camera)
    const audioTrack = this.localStream?.getAudioTracks()[0] || null;
    const activeVideoTrack =
      this.localScreenStream?.getVideoTracks()[0] ||
      (this.videoEnabled ? this.localStream?.getVideoTracks()[0] || null : null);

    if (audioTrack && this.localStream) {
      pc.addTrack(audioTrack, this.localStream);
    } else {
      pc.addTransceiver("audio", { direction: "sendrecv" });
    }

    if (activeVideoTrack) {
      const ownerStream = this.localScreenStream || this.localStream!;
      pc.addTrack(activeVideoTrack, ownerStream);
    } else {
      pc.addTransceiver("video", { direction: "sendrecv" });
    }

    pc.onicecandidate = (event) => {
      if (this.destroyed || !event.candidate) return;
      void this.callbacks.onSendSignal(
        remoteUserId,
        "ice",
        event.candidate.toJSON()
      );
    };

    pc.ontrack = (event) => {
      if (this.destroyed) return;
      const incomingTrack = event.track;
      const alreadyHas = state.remoteStream
        .getTracks()
        .some((t) => t.id === incomingTrack.id);
      if (!alreadyHas) {
        state.remoteStream.addTrack(incomingTrack);
      }

      incomingTrack.onended = () => {
        state.remoteStream.removeTrack(incomingTrack);
        this.callbacks.onRemoteStreamChange(
          remoteUserId,
          this.cloneStreamRef(state.remoteStream)
        );
      };

      incomingTrack.onunmute = () => {
        this.callbacks.onRemoteStreamChange(
          remoteUserId,
          this.cloneStreamRef(state.remoteStream)
        );
      };

      this.callbacks.onRemoteStreamChange(
        remoteUserId,
        this.cloneStreamRef(state.remoteStream)
      );
      if (
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed"
      ) {
        this.callbacks.onPeerConnectionStateChange?.(remoteUserId, "connected");
      }
    };

    pc.onnegotiationneeded = async () => {
      if (this.destroyed) return;
      try {
        state.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          await this.callbacks.onSendSignal(
            remoteUserId,
            "offer",
            pc.localDescription.toJSON()
          );
        }
      } catch (err) {
        console.error("WebRTC negotiationneeded error:", err);
      } finally {
        state.makingOffer = false;
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      if (pc.iceConnectionState === "disconnected") {
        if (state.disconnectRestartTimer === undefined && typeof window !== "undefined") {
          state.disconnectRestartTimer = window.setTimeout(() => {
            state.disconnectRestartTimer = undefined;
            if (
              !this.destroyed &&
              (pc.iceConnectionState === "disconnected" ||
                pc.iceConnectionState === "failed") &&
              !state.iceRestartAttempted
            ) {
              state.iceRestartAttempted = true;
              try {
                pc.restartIce();
              } catch {
                // Ignore if connection closing
              }
            }
          }, 3000);
        }
      } else if (pc.iceConnectionState === "failed" && !state.iceRestartAttempted) {
        if (state.disconnectRestartTimer !== undefined) {
          window.clearTimeout(state.disconnectRestartTimer);
          state.disconnectRestartTimer = undefined;
        }
        state.iceRestartAttempted = true;
        try {
          pc.restartIce();
        } catch {
          // Ignore if connection closing
        }
      } else if (
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed"
      ) {
        if (state.disconnectRestartTimer !== undefined) {
          window.clearTimeout(state.disconnectRestartTimer);
          state.disconnectRestartTimer = undefined;
        }
        state.iceRestartAttempted = false;
        this.callbacks.onPeerConnectionStateChange?.(remoteUserId, "connected");
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      this.callbacks.onPeerConnectionStateChange?.(remoteUserId, pc.connectionState);
    };

    return state;
  }

  syncPeers(participantUserIds: string[]): void {
    if (this.destroyed) return;
    const targetIds = new Set(
      participantUserIds.filter((id) => id && id !== this.myUserId)
    );

    // Close peers that left
    for (const existingId of Array.from(this.peers.keys())) {
      if (!targetIds.has(existingId)) {
        this.removePeer(existingId);
      }
    }

    // Create connections for newly arrived peers
    for (const targetId of targetIds) {
      this.ensurePeer(targetId);
    }
  }

  handleIncomingSignal(
    fromUserId: string,
    signalType: "offer" | "answer" | "ice",
    payload: unknown
  ): Promise<void> {
    if (this.destroyed || fromUserId === this.myUserId) return Promise.resolve();
    const state = this.ensurePeer(fromUserId);
    if (!state) return Promise.resolve();

    state.signalChain = state.signalChain
      .catch(() => {})
      .then(() => this.processIncomingSignal(state, fromUserId, signalType, payload));
    return state.signalChain;
  }

  private async processIncomingSignal(
    state: PeerRTCState,
    fromUserId: string,
    signalType: "offer" | "answer" | "ice",
    payload: unknown
  ): Promise<void> {
    if (this.destroyed) return;
    const { pc } = state;

    try {
      if (signalType === "offer" || signalType === "answer") {
        const description = payload as RTCSessionDescriptionInit;
        const readyForOffer =
          !state.makingOffer &&
          (pc.signalingState === "stable" || state.isSettingRemoteAnswerPending);
        const offerCollision = description.type === "offer" && !readyForOffer;

        state.ignoreOffer = !state.polite && offerCollision;
        if (state.ignoreOffer) return;

        state.isSettingRemoteAnswerPending = description.type === "answer";
        await pc.setRemoteDescription(description);
        state.isSettingRemoteAnswerPending = false;

        // Drain queued ICE candidates now that remoteDescription exists
        if (state.pendingCandidates.length > 0) {
          const queued = state.pendingCandidates.splice(0);
          for (const candidate of queued) {
            await pc.addIceCandidate(candidate).catch(() => {});
          }
        }

        if (description.type === "offer") {
          await pc.setLocalDescription();
          if (pc.localDescription) {
            await this.callbacks.onSendSignal(
              fromUserId,
              "answer",
              pc.localDescription.toJSON()
            );
          }
        }
      } else if (signalType === "ice") {
        const candidate = payload as RTCIceCandidateInit;
        if (!pc.remoteDescription) {
          state.pendingCandidates.push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(candidate);
        } catch (err) {
          if (!state.ignoreOffer) {
            console.warn("ICE candidate add failed:", err);
          }
        }
      }
    } catch (err) {
      state.isSettingRemoteAnswerPending = false;
      console.error("handleIncomingSignal error:", err);
    }
  }

  removePeer(remoteUserId: string): void {
    const state = this.peers.get(remoteUserId);
    if (!state) return;
    this.peers.delete(remoteUserId);

    if (state.disconnectRestartTimer !== undefined) {
      window.clearTimeout(state.disconnectRestartTimer);
      state.disconnectRestartTimer = undefined;
    }
    state.pendingCandidates.length = 0;
    state.remoteStream.getTracks().forEach((t) => t.stop());

    const { pc } = state;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onnegotiationneeded = null;
    pc.oniceconnectionstatechange = null;
    pc.onconnectionstatechange = null;
    try {
      pc.close();
    } catch {
      // Already closed
    }

    this.callbacks.onPeerConnectionStateChange?.(remoteUserId, "closed");
    this.callbacks.onRemoteStreamChange(remoteUserId, null);
  }

  private async syncLocalTracksToAllPeers(): Promise<void> {
    const audioTrack = this.localStream?.getAudioTracks()[0] || null;
    const videoTrack =
      this.localScreenStream?.getVideoTracks()[0] ||
      (this.videoEnabled ? this.localStream?.getVideoTracks()[0] || null : null);

    await this.replaceOrAddTrackForAllPeers("audio", audioTrack);
    await this.replaceOrAddTrackForAllPeers("video", videoTrack);
  }

  private async replaceOrAddTrackForAllPeers(
    kind: "audio" | "video",
    track: MediaStreamTrack | null
  ): Promise<void> {
    for (const state of this.peers.values()) {
      const { pc } = state;
      const transceivers = pc.getTransceivers();
      const targetTransceiver = transceivers.find(
        (tr) => tr.receiver.track?.kind === kind || tr.sender.track?.kind === kind
      );

      if (targetTransceiver) {
        if (
          track &&
          (targetTransceiver.direction === "recvonly" ||
            targetTransceiver.direction === "inactive")
        ) {
          targetTransceiver.direction = "sendrecv";
        }
        await targetTransceiver.sender.replaceTrack(track).catch(() => {});
      } else if (track) {
        const stream =
          kind === "video" && this.localScreenStream
            ? this.localScreenStream
            : this.ensureLocalStream();
        pc.addTrack(track, stream);
      }
    }
  }

  private cloneStreamRef(stream: MediaStream): MediaStream {
    return new MediaStream(stream.getTracks());
  }

  private stopStreamTracks(stream: MediaStream | null): void {
    if (!stream) return;
    for (const track of stream.getTracks()) {
      try {
        track.onended = null;
        track.stop();
      } catch {
        // Ignore already stopped
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    for (const userId of Array.from(this.peers.keys())) {
      this.removePeer(userId);
    }
    this.peers.clear();

    this.stopStreamTracks(this.localScreenStream);
    this.localScreenStream = null;
    this.callbacks.onLocalScreenStreamChange(null);

    this.stopStreamTracks(this.localStream);
    this.localStream = null;
    this.callbacks.onLocalStreamChange(null);
  }
}
