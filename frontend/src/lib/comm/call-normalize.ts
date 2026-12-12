import type {
  ActiveCallDTO,
  CallParticipantDTO,
  CallParticipantMediaState,
} from "@/lib/comm/types";

type RawMediaCarrier = {
  media?: Partial<CallParticipantMediaState> | null;
  audioEnabled?: boolean;
  videoEnabled?: boolean;
  screenSharing?: boolean;
  handRaised?: boolean;
};

/**
 * Guarantees a complete CallParticipantMediaState even if a payload omits `media`
 * or sends flat legacy media boolean fields.
 */
export function normalizeCallParticipantMedia(
  raw?: RawMediaCarrier | null
): CallParticipantMediaState {
  const m = raw?.media;
  return {
    audioEnabled: m?.audioEnabled ?? raw?.audioEnabled ?? true,
    videoEnabled: m?.videoEnabled ?? raw?.videoEnabled ?? false,
    screenSharing: m?.screenSharing ?? raw?.screenSharing ?? false,
    handRaised: m?.handRaised ?? raw?.handRaised ?? false,
  };
}

/**
 * Normalizes an incoming/active call DTO so every participant always has
 * a populated `participants[]` array and valid nested `media` object.
 */
export function normalizeActiveCall(call: ActiveCallDTO): ActiveCallDTO {
  const rawParticipants = Array.isArray(call.participants) ? call.participants : [];
  const participants: CallParticipantDTO[] = rawParticipants.map((p) => ({
    ...p,
    media: normalizeCallParticipantMedia(p as CallParticipantDTO & RawMediaCarrier),
  }));
  return {
    ...call,
    participants,
    invitedUserIds: Array.isArray(call.invitedUserIds) ? call.invitedUserIds : [],
    invitedOnlineUserIds: Array.isArray(call.invitedOnlineUserIds)
      ? call.invitedOnlineUserIds
      : [],
    invitedPeers: Array.isArray(call.invitedPeers) ? call.invitedPeers : [],
  };
}
