import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Dimensions,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { StitchPalette } from "../theme/stitch";
import type { ActiveCallDTO } from "../types/comm";
import { deriveMobileCallStatus, formatCompactDuration } from "../utils/format";
import { CharacterAvatar } from "./CharacterAvatar";

interface FloatingCallHeadProps {
  call: ActiveCallDTO;
  currentUserId: string;
  palette: StitchPalette;
  onExpand: () => void;
  onEndCall: () => void;
}

const HEAD_SIZE = 58;
const EDGE_MARGIN = 14;

export function FloatingCallHead({
  call,
  currentUserId,
  palette,
  onExpand,
  onEndCall,
}: FloatingCallHeadProps) {
  const { width: screenWidth, height: screenHeight } = Dimensions.get("window");
  const initialX = Math.max(EDGE_MARGIN, screenWidth - HEAD_SIZE - EDGE_MARGIN);
  const initialY = Math.max(84, Math.min(screenHeight - 170, 110));

  const pan = useRef(new Animated.ValueXY({ x: initialX, y: initialY })).current;
  const currentPosRef = useRef({ x: initialX, y: initialY });
  const dragStartRef = useRef({ x: initialX, y: initialY });

  const callStatus = useMemo(
    () => deriveMobileCallStatus(call, currentUserId),
    [call, currentUserId]
  );

  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!callStatus.showTimer || callStatus.connectedAt === null) {
      setElapsedSec(0);
      return;
    }
    const connectedAtMs = callStatus.connectedAt;
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - connectedAtMs) / 1000)));
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [callStatus.showTimer, callStatus.connectedAt]);

  const peerParticipant =
    call.participants.find((p) => p.userId !== currentUserId) || call.participants[0];
  const displayName =
    peerParticipant && peerParticipant.userId !== currentUserId
      ? peerParticipant.name
      : call.title;

  const statusText = callStatus.showTimer
    ? formatCompactDuration(elapsedSec)
    : callStatus.compactLabel;

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_evt, gesture) =>
          Math.abs(gesture.dx) > 4 || Math.abs(gesture.dy) > 4,
        onPanResponderGrant: () => {
          dragStartRef.current = { ...currentPosRef.current };
        },
        onPanResponderMove: (_evt, gesture) => {
          const maxW = Math.max(EDGE_MARGIN, Dimensions.get("window").width - HEAD_SIZE - EDGE_MARGIN);
          const maxH = Math.max(96, Dimensions.get("window").height - 120);
          const nx = Math.max(EDGE_MARGIN, Math.min(maxW, dragStartRef.current.x + gesture.dx));
          const ny = Math.max(52, Math.min(maxH, dragStartRef.current.y + gesture.dy));
          currentPosRef.current = { x: nx, y: ny };
          pan.setValue({ x: nx, y: ny });
        },
        onPanResponderRelease: (_evt, gesture) => {
          const moved = Math.hypot(gesture.dx, gesture.dy) > 6;
          if (!moved) {
            onExpand();
            return;
          }
          const win = Dimensions.get("window");
          const snapRight = currentPosRef.current.x + HEAD_SIZE / 2 >= win.width / 2;
          const targetX = snapRight
            ? Math.max(EDGE_MARGIN, win.width - HEAD_SIZE - EDGE_MARGIN)
            : EDGE_MARGIN;
          const targetY = currentPosRef.current.y;
          currentPosRef.current = { x: targetX, y: targetY };
          Animated.spring(pan, {
            toValue: { x: targetX, y: targetY },
            useNativeDriver: false,
            friction: 7,
            tension: 75,
          }).start();
        },
      }),
    [onExpand, pan]
  );

  return (
    <Animated.View
      style={[
        styles.container,
        {
          transform: pan.getTranslateTransform(),
        },
      ]}
      {...panResponder.panHandlers}
    >
      <View style={styles.headWrap}>
        <View
          style={[
            styles.avatarCircle,
            {
              backgroundColor: palette.surfaceContainerHigh,
              borderColor: callStatus.showTimer ? palette.success : palette.primary,
            },
          ]}
        >
          <CharacterAvatar
            name={displayName}
            userId={peerParticipant?.userId || call.hostId}
            avatarUrl={peerParticipant?.avatarUrl}
            size={52}
            online={callStatus.showTimer}
            themeMode={palette.mode}
          />
        </View>

        <Pressable
          onPress={onEndCall}
          hitSlop={6}
          accessibilityLabel="End call"
          style={[
            styles.endBadge,
            {
              backgroundColor: palette.error,
              borderColor: palette.background,
            },
          ]}
        >
          <Ionicons
            name="call"
            size={11}
            color={palette.onError}
            style={{ transform: [{ rotate: "135deg" }] }}
          />
        </Pressable>
      </View>

      <Pressable
        onPress={onExpand}
        style={[
          styles.statusPill,
          {
            backgroundColor: palette.surfaceContainerHigh,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <View
          style={[
            styles.dot,
            { backgroundColor: callStatus.showTimer ? palette.success : palette.primary },
          ]}
        />
        <Text
          style={[
            styles.statusText,
            { color: callStatus.showTimer ? palette.success : palette.onSurface },
          ]}
          numberOfLines={1}
        >
          {statusText}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 99,
    alignItems: "center",
    gap: 4,
  },
  headWrap: {
    position: "relative",
    width: HEAD_SIZE,
    height: HEAD_SIZE,
  },
  avatarCircle: {
    width: HEAD_SIZE,
    height: HEAD_SIZE,
    borderRadius: HEAD_SIZE / 2,
    borderWidth: 2.5,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    elevation: 8,
    shadowColor: "#000000",
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  endBadge: {
    position: "absolute",
    right: -3,
    top: -3,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    elevation: 9,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
    elevation: 6,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusText: {
    fontSize: 10,
    fontWeight: "700",
  },
});
