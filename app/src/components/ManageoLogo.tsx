import React from "react";
import { Image, StyleSheet, View } from "react-native";

const FULL_LOGO = require("../../assets/logo.png");
const ICON_LOGO = require("../../assets/logo-icon.png");

interface ManageoLogoProps {
  variant?: "header" | "auth" | "icon";
}

export function ManageoLogo({ variant = "header" }: ManageoLogoProps) {
  if (variant === "icon") {
    return (
      <Image
        source={ICON_LOGO}
        accessibilityLabel="Manageo"
        resizeMode="contain"
        style={styles.icon}
      />
    );
  }

  return (
    <View style={styles.wrap}>
      <Image
        source={FULL_LOGO}
        accessibilityLabel="Manageo"
        resizeMode="contain"
        style={variant === "auth" ? styles.authLogo : styles.headerLogo}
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
