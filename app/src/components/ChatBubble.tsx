import React, { useState } from "react";
import {
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { getAssetAuthHeaders, getBaseUrl, resolveAssetUrl } from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type { CommAttachment, CommMessageDTO } from "../types/comm";
import {
  extractMeetRoomCode,
  formatCompactDuration,
  formatMessageTime,
  getSenderColor,
  isAudioAttachment,
  isImageAttachment,
} from "../utils/format";
import { CharacterAvatar } from "./CharacterAvatar";
import { VoiceNoteBubblePlayer } from "./VoiceNoteBar";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🔥", "🎉", "🙏"];

export interface ChatBubbleProps {
  message: CommMessageDTO;
  isMine: boolean;
  isGroup: boolean;
  isGroupAdmin: boolean;
  canPinMessages?: boolean;
  currentUserId: string;
  palette: StitchPalette;
  onReply: (message: CommMessageDTO) => void;
  onEdit: (message: CommMessageDTO) => void;
  onReact: (messageId: string, emoji: string) => void;
  onDelete: (messageId: string, scope: "me" | "everyone") => void;
  onPinToggle?: (messageId: string, pinned: boolean) => void;
  onJoinCall?: (callIdOrCode: string) => void;
  onOpenAttachment?: (att: CommAttachment) => void;
  onOpenViewOnce?: (message: CommMessageDTO) => void;
}

export function ChatBubble({
  message,
  isMine,
  isGroup,
  isGroupAdmin,
  canPinMessages = false,
  currentUserId,
  palette,
  onReply,
  onEdit,
  onReact,
  onDelete,
  onPinToggle,
  onJoinCall,
  onOpenAttachment,
  onOpenViewOnce,
}: ChatBubbleProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  if (message.type === "system") {
    return (
      <View style={styles.systemRow}>
        <View style={[styles.systemPill, { backgroundColor: palette.surfaceContainerLow }]}>
          <Text style={[styles.systemText, { color: palette.onSurfaceVariant }]}>
            {message.content}
          </Text>
        </View>
      </View>
    );
  }

  if (message.type === "call" && message.callMetadata) {
    const meta = message.callMetadata;
    const isActive = meta.status === "ringing" || meta.status === "active";
    const statusLabel =
      meta.status === "ended" && meta.durationSeconds
        ? `Ended · ${formatCompactDuration(meta.durationSeconds)}`
        : meta.status === "missed"
          ? "Missed call"
          : meta.status === "declined"
            ? "Declined"
            : isActive
              ? "Active now"
              : meta.status;

    return (
      <View style={styles.callCardRow}>
        <View
          style={[
            styles.callCard,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <View style={[styles.callIconBox, { backgroundColor: palette.primaryContainer }]}>
            <Ionicons
              name={meta.mode === "video" ? "videocam" : "call"}
              size={18}
              color={palette.primary}
            />
          </View>
          <View style={styles.callMetaCol}>
            <Text style={[styles.callTitle, { color: palette.onSurface }]} numberOfLines={1}>
              {message.senderName} · {meta.mode === "video" ? "Video Call" : "Audio Call"}
            </Text>
            <Text style={[styles.callSub, { color: palette.onSurfaceVariant }]}>
              {statusLabel}
            </Text>
          </View>
          {isActive && onJoinCall && (
            <Pressable
              onPress={() => onJoinCall(meta.callId)}
              style={[styles.joinBtn, { backgroundColor: palette.success }]}
            >
              <Text style={[styles.joinBtnText, { color: palette.onSuccess }]}>Join</Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  }

  const readByOthers = (message.readBy || []).some((r) => r.userId !== currentUserId);
  const imageAtts = (message.attachments || []).filter((a) => isImageAttachment(a));
  const audioAtts = (message.attachments || []).filter((a) => isAudioAttachment(a));
  const videoAtts = (message.attachments || []).filter(
    (a) =>
      !isImageAttachment(a) &&
      !isAudioAttachment(a) &&
      (a.resourceType === "video" ||
        /\.(mp4|mov|webm|m4v|mkv)$/i.test(a.originalFilename || a.url))
  );
  const docAtts = (message.attachments || []).filter(
    (a) => !isImageAttachment(a) && !isAudioAttachment(a) && !videoAtts.includes(a)
  );
  const meetCode = !message.isDeleted && message.content ? extractMeetRoomCode(message.content) : null;
  const senderAccent = getSenderColor(message.senderId);
  const canDeleteForEveryone = !message.isDeleted && (isMine || isGroupAdmin);
  const canEdit = !message.isDeleted && isMine && Boolean(message.content);

  const bubbleBg = isMine ? palette.bubbleOutgoing : palette.bubbleIncoming;
  const bubbleBorder = isMine ? palette.bubbleOutgoingBorder : palette.bubbleIncomingBorder;
  const textColor = isMine ? palette.bubbleOutgoingText : palette.bubbleIncomingText;
  const metaColor = isMine ? palette.bubbleOutgoingMeta : palette.bubbleIncomingMeta;

  return (
    <View style={[styles.row, isMine ? styles.rowMine : styles.rowTheirs]}>
      {!isMine && (
        <View style={styles.avatarCol}>
          <CharacterAvatar
            name={message.senderName}
            userId={message.senderId}
            avatarUrl={message.senderAvatarUrl}
            size={30}
            themeMode={palette.mode}
          />
        </View>
      )}

      <View style={[styles.bubbleCol, isMine ? styles.bubbleColMine : styles.bubbleColTheirs]}>
        <Pressable
          onLongPress={() => setMenuOpen(true)}
          delayLongPress={240}
          style={[
            styles.bubble,
            {
              backgroundColor: bubbleBg,
              borderColor: bubbleBorder,
              borderTopLeftRadius: isMine ? 16 : 2,
              borderTopRightRadius: isMine ? 2 : 16,
            },
          ]}
        >
          {/* Group incoming sender header */}
          {isGroup && !isMine && !message.isDeleted && (
            <View style={styles.senderHeader}>
              <Text style={[styles.senderName, { color: senderAccent }]} numberOfLines={1}>
                ~ {message.senderName}
              </Text>
              {Boolean(message.senderEmail) && (
                <Text style={[styles.senderEmail, { color: metaColor }]} numberOfLines={1}>
                  {message.senderEmail}
                </Text>
              )}
            </View>
          )}

          {/* Reply preview */}
          {!message.isDeleted && message.replyTo && (
            <View
              style={[
                styles.replyBox,
                {
                  backgroundColor: isMine
                    ? palette.bubbleReplyBgOutgoing
                    : palette.bubbleReplyBgIncoming,
                  borderLeftColor: isMine ? "#ffffff" : palette.primary,
                },
              ]}
            >
              <Text style={[styles.replySender, { color: isMine ? "#ffffff" : palette.primary }]}>
                {message.replyTo.senderName}
              </Text>
              <Text style={[styles.replyPreview, { color: metaColor }]} numberOfLines={2}>
                {message.replyTo.preview}
              </Text>
            </View>
          )}

          {message.isDeleted ? (
            <Text style={[styles.deletedText, { color: metaColor }]}>
              This message was deleted
            </Text>
          ) : message.viewOnce ? (
            <>
              <Pressable
                disabled={isMine || Boolean(message.viewOnceOpened)}
                onPress={() => {
                  if (!isMine && !message.viewOnceOpened) {
                    onOpenViewOnce?.(message);
                  }
                }}
                style={[
                  styles.viewOnceCard,
                  {
                    backgroundColor: isMine
                      ? "rgba(255,255,255,0.16)"
                      : palette.surfaceContainer,
                    borderColor: isMine
                      ? "rgba(255,255,255,0.3)"
                      : palette.outlineVariant,
                    opacity: message.viewOnceOpened ? 0.65 : 1,
                  },
                ]}
              >
                <View style={[styles.viewOnceNumBadge, { borderColor: textColor }]}>
                  <Text style={[styles.viewOnceNumText, { color: textColor }]}>1</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.viewOnceTitle, { color: textColor }]}>
                    {message.viewOnceMediaKind === "video"
                      ? message.viewOnceOpened
                        ? "Video opened"
                        : isMine
                          ? "View-once video sent"
                          : "View-once video"
                      : message.viewOnceOpened
                        ? "Photo opened"
                        : isMine
                          ? "View-once photo sent"
                          : "View-once photo"}
                  </Text>
                  <Text style={[styles.viewOnceSub, { color: metaColor }]}>
                    {message.viewOnceOpened
                      ? "Expired after viewing"
                      : isMine
                        ? "Recipient can open once"
                        : "Tap to view once"}
                  </Text>
                </View>
                <Ionicons name="eye-outline" size={18} color={textColor} />
              </Pressable>
              {Boolean(message.content) && (
                <Text style={[styles.bodyText, { color: textColor, marginTop: 6 }]}>
                  {message.content}
                </Text>
              )}
            </>
          ) : (
            <>
              {/* Image attachments */}
              {imageAtts.map((att, idx) => {
                const uri = resolveAssetUrl(getBaseUrl(), att.url);
                const headers = att.url.includes("/api/assets/") ? getAssetAuthHeaders() : undefined;
                return (
                  <Pressable
                    key={`${att.publicId}-${idx}`}
                    onPress={() => onOpenAttachment?.(att)}
                    style={styles.imageWrap}
                  >
                    <Image
                      source={headers ? { uri, headers } : { uri }}
                      style={styles.inlineImage}
                      resizeMode="cover"
                    />
                  </Pressable>
                );
              })}

              {/* Video attachments */}
              {videoAtts.map((att, idx) => (
                <Pressable
                  key={`${att.publicId}-vid-${idx}`}
                  onPress={() => onOpenAttachment?.(att)}
                  style={[
                    styles.docChip,
                    {
                      backgroundColor: isMine
                        ? "rgba(255,255,255,0.16)"
                        : palette.surfaceContainer,
                    },
                  ]}
                >
                  <Ionicons name="videocam" size={16} color={textColor} />
                  <Text style={[styles.docName, { color: textColor }]} numberOfLines={1}>
                    {att.originalFilename || "Video · Tap to play"}
                  </Text>
                </Pressable>
              ))}

              {/* Voice notes */}
              {audioAtts.map((att, idx) => (
                <View key={`${att.publicId}-${idx}`} style={styles.audioWrap}>
                  <VoiceNoteBubblePlayer attachment={att} isMine={isMine} palette={palette} />
                </View>
              ))}

              {/* Other documents */}
              {docAtts.map((att, idx) => (
                <Pressable
                  key={`${att.publicId}-${idx}`}
                  onPress={() => onOpenAttachment?.(att)}
                  style={[
                    styles.docChip,
                    {
                      backgroundColor: isMine
                        ? "rgba(255,255,255,0.16)"
                        : palette.surfaceContainer,
                    },
                  ]}
                >
                  <Ionicons name="document-text" size={16} color={textColor} />
                  <Text style={[styles.docName, { color: textColor }]} numberOfLines={1}>
                    {att.originalFilename || "Attachment"}
                  </Text>
                </Pressable>
              ))}

              {/* Message text */}
              {Boolean(message.content) && (
                <Text style={[styles.bodyText, { color: textColor }]}>{message.content}</Text>
              )}

              {/* 1-Click Meet invite card */}
              {meetCode && onJoinCall && (
                <View
                  style={[
                    styles.meetCard,
                    {
                      backgroundColor: isMine
                        ? "rgba(255,255,255,0.16)"
                        : palette.primaryContainer,
                      borderColor: isMine ? "rgba(255,255,255,0.28)" : palette.outlineVariant,
                    },
                  ]}
                >
                  <View style={styles.meetInfo}>
                    <Ionicons
                      name="videocam"
                      size={16}
                      color={isMine ? "#ffffff" : palette.primary}
                    />
                    <Text
                      style={[
                        styles.meetTitle,
                        { color: isMine ? "#ffffff" : palette.onPrimaryContainer },
                      ]}
                      numberOfLines={1}
                    >
                      Manageo Meet · {meetCode}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => onJoinCall(meetCode)}
                    style={[styles.joinBtn, { backgroundColor: palette.success }]}
                  >
                    <Text style={[styles.joinBtnText, { color: palette.onSuccess }]}>Join</Text>
                  </Pressable>
                </View>
              )}
            </>
          )}

          {/* Footer timestamp + pin + ticks */}
          <View style={styles.metaRow}>
            {Boolean(message.pinnedAt) && !message.isDeleted && (
              <Ionicons name="pin" size={11} color={metaColor} />
            )}
            {Boolean(message.editedAt) && !message.isDeleted && (
              <Text style={[styles.metaText, { color: metaColor }]}>edited</Text>
            )}
            <Text style={[styles.metaText, { color: metaColor }]}>
              {formatMessageTime(message.createdAt)}
            </Text>
            {isMine && !message.isDeleted && (
              <Ionicons
                name={readByOthers ? "checkmark-done" : "checkmark"}
                size={13}
                color={readByOthers ? palette.tickRead : palette.tickDefault}
              />
            )}
          </View>
        </Pressable>

        {/* Overlapping reaction pill on bottom edge */}
        {!message.isDeleted && (message.reactions || []).length > 0 && (
          <View
            style={[
              styles.reactionsRow,
              isMine ? styles.reactionsMine : styles.reactionsTheirs,
            ]}
          >
            {message.reactions.map((reaction) => {
              const iReacted = reaction.userIds.includes(currentUserId);
              return (
                <Pressable
                  key={reaction.emoji}
                  onPress={() => onReact(message.id, reaction.emoji)}
                  style={[
                    styles.reactionPill,
                    {
                      backgroundColor: iReacted
                        ? palette.primaryContainer
                        : palette.surfaceContainerHigh,
                      borderColor: iReacted ? palette.primary : palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={styles.reactionEmoji}>{reaction.emoji}</Text>
                  <Text
                    style={[
                      styles.reactionCount,
                      { color: iReacted ? palette.onPrimaryContainer : palette.onSurface },
                    ]}
                  >
                    {reaction.userIds.length}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      {/* Long-press context action modal */}
      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setMenuOpen(false)}>
          <Pressable
            onPress={() => {}}
            style={[
              styles.menuCard,
              {
                backgroundColor: palette.surfaceContainerHigh,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            {!message.isDeleted && (
              <View style={styles.quickReactBar}>
                {QUICK_REACTIONS.map((emoji) => (
                  <Pressable
                    key={emoji}
                    onPress={() => {
                      setMenuOpen(false);
                      onReact(message.id, emoji);
                    }}
                    style={[styles.quickReactBtn, { backgroundColor: palette.surfaceContainer }]}
                  >
                    <Text style={styles.quickReactEmoji}>{emoji}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {!message.isDeleted && (
              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  onReply(message);
                }}
                style={styles.menuItem}
              >
                <Ionicons name="arrow-undo-outline" size={18} color={palette.onSurface} />
                <Text style={[styles.menuItemText, { color: palette.onSurface }]}>Reply</Text>
              </Pressable>
            )}

            {canEdit && (
              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  onEdit(message);
                }}
                style={styles.menuItem}
              >
                <Ionicons name="create-outline" size={18} color={palette.onSurface} />
                <Text style={[styles.menuItemText, { color: palette.onSurface }]}>Edit</Text>
              </Pressable>
            )}

            {!message.isDeleted && canPinMessages && onPinToggle && (
              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  onPinToggle(message.id, !message.pinnedAt);
                }}
                style={styles.menuItem}
              >
                <Ionicons
                  name={message.pinnedAt ? "pin" : "pin-outline"}
                  size={18}
                  color={palette.primary}
                />
                <Text style={[styles.menuItemText, { color: palette.onSurface }]}>
                  {message.pinnedAt ? "Unpin Message" : "Pin Message"}
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                onDelete(message.id, "me");
              }}
              style={styles.menuItem}
            >
              <Ionicons name="trash-outline" size={18} color={palette.onSurfaceVariant} />
              <Text style={[styles.menuItemText, { color: palette.onSurfaceVariant }]}>
                Delete for Me
              </Text>
            </Pressable>

            {canDeleteForEveryone && (
              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  onDelete(message.id, "everyone");
                }}
                style={styles.menuItem}
              >
                <Ionicons name="trash" size={18} color={palette.error} />
                <Text style={[styles.menuItemText, { color: palette.error }]}>
                  Delete for Everyone
                </Text>
              </Pressable>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  systemRow: {
    alignItems: "center",
    marginVertical: 6,
  },
  systemPill: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    maxWidth: "85%",
  },
  systemText: {
    fontSize: 11,
    textAlign: "center",
  },
  callCardRow: {
    alignItems: "center",
    marginVertical: 6,
  },
  callCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    maxWidth: "90%",
  },
  callIconBox: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  callMetaCol: {
    flexShrink: 1,
    marginRight: 6,
  },
  callTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  callSub: {
    fontSize: 11,
    marginTop: 1,
  },
  row: {
    flexDirection: "row",
    marginVertical: 4,
    paddingHorizontal: 10,
  },
  rowMine: {
    justifyContent: "flex-end",
  },
  rowTheirs: {
    justifyContent: "flex-start",
    alignItems: "flex-start",
  },
  avatarCol: {
    marginRight: 6,
    marginTop: 2,
  },
  bubbleCol: {
    maxWidth: "80%",
  },
  bubbleColMine: {
    alignItems: "flex-end",
  },
  bubbleColTheirs: {
    alignItems: "flex-start",
  },
  bubble: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 90,
  },
  senderHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    marginBottom: 4,
  },
  senderName: {
    fontSize: 12,
    fontWeight: "700",
  },
  senderEmail: {
    fontSize: 10,
    flexShrink: 1,
  },
  replyBox: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 6,
  },
  replySender: {
    fontSize: 11,
    fontWeight: "700",
  },
  replyPreview: {
    fontSize: 11,
  },
  deletedText: {
    fontSize: 13,
    fontStyle: "italic",
  },
  imageWrap: {
    marginBottom: 6,
    borderRadius: 12,
    overflow: "hidden",
  },
  inlineImage: {
    width: 220,
    height: 170,
    borderRadius: 12,
  },
  audioWrap: {
    marginBottom: 4,
  },
  docChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 4,
  },
  docName: {
    fontSize: 12,
    fontWeight: "500",
    maxWidth: 180,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  meetCard: {
    marginTop: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  meetInfo: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
  },
  meetTitle: {
    fontSize: 12,
    fontWeight: "700",
    flexShrink: 1,
  },
  joinBtn: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  joinBtnText: {
    fontSize: 12,
    fontWeight: "700",
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
    marginTop: 4,
  },
  metaText: {
    fontSize: 10,
  },
  reactionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    marginTop: -10,
    paddingHorizontal: 6,
  },
  reactionsMine: {
    justifyContent: "flex-end",
  },
  reactionsTheirs: {
    justifyContent: "flex-start",
  },
  reactionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  reactionEmoji: {
    fontSize: 12,
  },
  reactionCount: {
    fontSize: 11,
    fontWeight: "600",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  menuCard: {
    width: "100%",
    maxWidth: 320,
    borderRadius: 20,
    borderWidth: 1,
    padding: 14,
    gap: 6,
  },
  quickReactBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  quickReactBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  quickReactEmoji: {
    fontSize: 20,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  menuItemText: {
    fontSize: 15,
    fontWeight: "600",
  },
  viewOnceCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minWidth: 190,
  },
  viewOnceNumBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  viewOnceNumText: {
    fontSize: 12,
    fontWeight: "800",
  },
  viewOnceTitle: {
    fontSize: 13,
    fontWeight: "700",
  },
  viewOnceSub: {
    fontSize: 11,
  },
});
