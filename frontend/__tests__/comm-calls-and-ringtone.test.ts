import {
  deriveCallStatusInfo,
  formatCallDuration,
} from "@/lib/comm/call-status";
import { RINGTONE_PRESETS } from "@/lib/comm/ringtone";
import { getFreeIceServers } from "@/lib/comm/webrtc-engine";

describe("Comm Call Status, Ringtone Presets & WebRTC ICE Config", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("provides fast STUN ICE servers and appends optional TURN server from env", () => {
    delete process.env.NEXT_PUBLIC_TURN_URL;
    const stunOnly = getFreeIceServers();
    expect(stunOnly).toHaveLength(1);
    expect(stunOnly[0].urls).toContain("stun:stun.l.google.com:19302");

    process.env.NEXT_PUBLIC_TURN_URL = "turn:turn.example.com:3478";
    process.env.NEXT_PUBLIC_TURN_USERNAME = "turnuser";
    process.env.NEXT_PUBLIC_TURN_CREDENTIAL = "turnpass";
    const withTurn = getFreeIceServers();
    expect(withTurn).toHaveLength(2);
    expect(withTurn[1]).toEqual({
      urls: "turn:turn.example.com:3478",
      username: "turnuser",
      credential: "turnpass",
    });
  });

  it("exposes built-in ringtone presets including silent mode", () => {
    const ids = RINGTONE_PRESETS.map((p) => p.id);
    expect(ids).toContain("manageo_chime");
    expect(ids).toContain("classic_ring");
    expect(ids).toContain("silent");
  });

  it("uses answeredAt fallback when requireWebRtc is false", () => {
    const info = deriveCallStatusInfo({
      call: {
        status: "active",
        hostId: "u1",
        isGroup: false,
        invitedUserIds: ["u2"],
        answeredAt: 9000,
        connectedAt: null,
        participants: [
          {
            userId: "u1",
            name: "Host",
            joinedAt: 1000,
            media: {
              audioEnabled: true,
              videoEnabled: true,
              screenSharing: false,
              handRaised: false,
            },
          },
          {
            userId: "u2",
            name: "Peer",
            joinedAt: 9000,
            media: {
              audioEnabled: true,
              videoEnabled: true,
              screenSharing: false,
              handRaised: false,
            },
          },
        ],
      },
      currentUserId: "u1",
      requireWebRtc: false,
    });

    expect(info.phase).toBe("connected");
    expect(info.connectedAt).toBe(9000);
    expect(formatCallDuration(125)).toBe("02:05");
  });
});
