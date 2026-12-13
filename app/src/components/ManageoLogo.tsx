import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { useStitchTheme } from "../theme/stitch";

const FULL_LOGO = require("../../assets/logo.png");
const ICON_LOGO = require("../../assets/logo-icon.png");

interface ManageoLogoProps {
  variant?: "header" | "auth" | "icon";
}

export function ManageoLogo({ variant = "header" }: ManageoLogoProps) {
  const { mode, palette } = useStitchTheme();
  const tintStyle =
    mode === "light" ? { tintColor: palette.primary } : undefined;

  if (variant === "icon") {
    return (
      <Image
        source={ICON_LOGO}
        accessibilityLabel="Manageo"
        resizeMode="contain"
        style={[styles.icon, tintStyle]}
      />
    );
  }

  return (
    <View style={styles.wrap}>
      <Image
        source={FULL_LOGO}
        accessibilityLabel="Manageo"
        resizeMode="contain"
        style={[
          variant === "auth" ? styles.authLogo : styles.headerLogo,
          tintStyle,
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerLogo: {
    width: 132,
    height: 27,
  },
  authLogo: {
    width: 168,
    height: 35,
  },
  icon: {
    width: 32,
    height: 32,
  },
});
