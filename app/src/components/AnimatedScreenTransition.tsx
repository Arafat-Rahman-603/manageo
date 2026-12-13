import React, { useEffect, useRef } from "react";
import { Animated, Easing, type StyleProp, type ViewStyle } from "react-native";

export type ScreenTransitionDirection = "left" | "right" | "up" | "fade";

interface AnimatedScreenTransitionProps {
  /** Changing this key triggers a fresh entrance transition. */
  routeKey: string;
  direction?: ScreenTransitionDirection;
  duration?: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

/**
 * 60fps native-driver screen transition wrapper for every tab, drawer module,
 * thread, call stage, and auth mode switch across the Manageo mobile app.
 */
export function AnimatedScreenTransition({
  routeKey,
  direction = "right",
  duration = 230,
  style,
  children,
}: AnimatedScreenTransitionProps) {
  const progress = useRef(new Animated.Value(0)).current;
  const firstMountRef = useRef(true);

  useEffect(() => {
    if (firstMountRef.current) {
      firstMountRef.current = false;
    }
    progress.setValue(0);
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [routeKey, duration, progress]);

  const opacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.15, 1],
  });

  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [direction === "fade" ? 0.985 : 0.992, 1],
  });

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [direction === "right" ? 26 : direction === "left" ? -26 : 0, 0],
  });

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [direction === "up" ? 24 : 0, 0],
  });

  return (
    <Animated.View
      style={[
        { flex: 1 },
        style,
        { opacity, transform: [{ scale }, { translateX }, { translateY }] },
      ]}
    >
      {children}
    </Animated.View>
  );
}
