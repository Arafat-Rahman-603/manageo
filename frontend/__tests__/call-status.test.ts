import {
  deriveCallStatusInfo,
  formatCallDuration,
} from "@/lib/comm/call-status";

describe("Call Status Derivation & Duration Formatting", () => {
  it("formats call durations cleanly in mm:ss and hh:mm:ss", () => {
    expect(formatCallDuration(0)).toBe("00:00");
    expect(formatCallDuration(65)).toBe("01:05");
    expect(formatCallDuration(3661)).toBe("1:01:01");
    expect(formatCallDuration(-5)).toBe("00:00");
  });

  it("distinguishes calling (offline), ringing (online), waiting (solo), connecting, and connected timer", () => {
    const baseCall = {
      status: "ringing" as const,
      hostId: "host-1",
      isGroup: false,
      invitedUserIds: ["peer-1"],
      invitedOnlineUserIds: [],
      calleeOnline: false,
      answeredAt: null,
      connectedAt: null,
      participants: [
        {
          userId: "host-1",
          name: "Alice",
          joinedAt: 1000,
          media: {
            audioEnabled: true,
            videoEnabled: false,
            screenSharing: false,
            handRaised: false,
          },
        },
      ],
    };

    const callingState = deriveCallStatusInfo({
      call: baseCall,
      currentUserId: "host-1",
    });
    expect(callingState.phase).toBe("calling");
    expect(callingState.label).toBe("Calling...");
    expect(callingState.showTimer).toBe(false);
    expect(callingState.calleeOnline).toBe(false);

    const ringingFromServer = deriveCallStatusInfo({
      call: { ...baseCall, invitedOnlineUserIds: ["peer-1"], calleeOnline: true },
      currentUserId: "host-1",
    });
    expect(ringingFromServer.phase).toBe("ringing");
    expect(ringingFromServer.label).toBe("Ringing...");
    expect(ringingFromServer.showTimer).toBe(false);

    const ringingFromOverride = deriveCallStatusInfo({
      call: baseCall,
      currentUserId: "host-1",
      presenceOverrides: { "peer-1": true },
    });
    expect(ringingFromOverride.phase).toBe("ringing");
    expect(ringingFromOverride.calleeOnline).toBe(true);

    const waitingState = deriveCallStatusInfo({
      call: { ...baseCall, invitedUserIds: [], status: "active" },
      currentUserId: "host-1",
    });
    expect(waitingState.phase).toBe("waiting");
    expect(waitingState.label).toBe("Waiting for others...");

    const withPeer = {
      ...baseCall,
      status: "active" as const,
      answeredAt: 2000,
      participants: [
        ...baseCall.participants,
        {
          userId: "peer-1",
          name: "Bob",
          joinedAt: 2000,
          media: {
            audioEnabled: true,
            videoEnabled: false,
            screenSharing: false,
            handRaised: false,
          },
        },
      ],
    };

    const connectingState = deriveCallStatusInfo({
      call: withPeer,
      currentUserId: "host-1",
      peerConnectionStates: { "peer-1": "connecting" },
      requireWebRtc: true,
    });
    expect(connectingState.phase).toBe("connecting");
    expect(connectingState.showTimer).toBe(false);

    const connectedState = deriveCallStatusInfo({
      call: { ...withPeer, connectedAt: 4500 },
      currentUserId: "host-1",
      peerConnectionStates: { "peer-1": "connected" },
      localConnectedAt: 4500,
      requireWebRtc: true,
    });
    expect(connectedState.phase).toBe("connected");
    expect(connectedState.showTimer).toBe(true);
    expect(connectedState.connectedAt).toBe(4500);

    // Even if participants array is momentarily stale, connectedAt + active flips Ringing -> Connected
    const syncedConnectedEvenWithoutOtherParticipant = deriveCallStatusInfo({
      call: { ...baseCall, status: "active", connectedAt: 5200 },
      currentUserId: "host-1",
      requireWebRtc: true,
    });
    expect(syncedConnectedEvenWithoutOtherParticipant.phase).toBe("connected");
    expect(syncedConnectedEvenWithoutOtherParticipant.showTimer).toBe(true);
    expect(syncedConnectedEvenWithoutOtherParticipant.connectedAt).toBe(5200);
  });
});
