import React, { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  confirmPasswordReset,
  login,
  registerAccount,
  requestPasswordReset,
  sendRegisterOtp,
  setBaseUrl,
} from "../services/api";
import { getStitchPalette, type ThemeMode } from "../theme/stitch";
import type { CommUser } from "../types/comm";

type AuthTab = "signin" | "signup" | "reset";

interface LoginScreenProps {
  initialServerUrl: string;
  themeMode: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (user: CommUser) => void;
  onOpenOfflineChat?: () => void;
}

export function LoginScreen({
  initialServerUrl,
  themeMode,
  onToggleTheme,
  onAuthenticated,
  onOpenOfflineChat,
}: LoginScreenProps) {
  const palette = getStitchPalette(themeMode);
  const [authTab, setAuthTab] = useState<AuthTab>("signin");
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [showServerConfig, setShowServerConfig] = useState(false);

  // Shared / Sign In fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Sign Up fields
  const [name, setName] = useState("");
  const [signupOtp, setSignupOtp] = useState("");
  const [sendingSignupOtp, setSendingSignupOtp] = useState(false);

  // Reset Password fields
  const [resetOtp, setResetOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [sendingResetOtp, setSendingResetOtp] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const switchTab = (next: AuthTab) => {
    setAuthTab(next);
    setError(null);
    setInfoMessage(null);
  };

  const handleSignIn = async () => {
    if (!email.trim() || !password) {
      setError("Please enter both your email and password.");
      return;
    }
    setLoading(true);
    setError(null);
    setInfoMessage(null);
    try {
      await setBaseUrl(serverUrl);
      const result = await login(email.trim(), password);
      onAuthenticated(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in to Manageo.");
    } finally {
      setLoading(false);
    }
  };

  const handleSendSignupOtp = async () => {
    if (!email.trim()) {
      setError("Enter your email address first to receive a verification code.");
      return;
    }
    setSendingSignupOtp(true);
    setError(null);
    setInfoMessage(null);
    try {
      await setBaseUrl(serverUrl);
      const res = await sendRegisterOtp(email.trim());
      setInfoMessage(res.message || "Verification code sent to your email.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send verification OTP.");
    } finally {
      setSendingSignupOtp(false);
    }
  };

  const handleSignUp = async () => {
    if (!name.trim() || !email.trim() || !password || !signupOtp.trim()) {
      setError("Please complete name, email, password, and 6-digit OTP.");
      return;
    }
    setLoading(true);
    setError(null);
    setInfoMessage(null);
    try {
      await setBaseUrl(serverUrl);
      await registerAccount({
        name: name.trim(),
        email: email.trim(),
        password,
        otp: signupOtp.trim(),
      });
      const auth = await login(email.trim(), password);
      onAuthenticated(auth.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create Manageo account.");
    } finally {
      setLoading(false);
    }
  };

  const handleRequestResetOtp = async () => {
    if (!email.trim()) {
      setError("Enter your account email to receive a reset code.");
      return;
    }
    setSendingResetOtp(true);
    setError(null);
    setInfoMessage(null);
    try {
      await setBaseUrl(serverUrl);
      const res = await requestPasswordReset(email.trim());
      setInfoMessage(res.message || "Password reset code sent to your email.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send reset code.");
    } finally {
      setSendingResetOtp(false);
    }
  };

  const handleConfirmReset = async () => {
    if (!email.trim() || !resetOtp.trim() || !newPassword) {
      setError("Please enter your email, reset OTP, and new password.");
      return;
    }
    setLoading(true);
    setError(null);
    setInfoMessage(null);
    try {
      await setBaseUrl(serverUrl);
      const res = await confirmPasswordReset({
        email: email.trim(),
        otp: resetOtp.trim(),
        newPassword,
      });
      setPassword("");
      setResetOtp("");
      setNewPassword("");
      setAuthTab("signin");
      setInfoMessage(res.message || "Password updated. You can now sign in.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset password.");
    } finally {
      setLoading(false);
    }
  };

  const headerMeta =
    authTab === "signin"
      ? {
          icon: "chatbubble-ellipses" as const,
          title: "Sign in to Manageo",
          subtitle: "Tasks, notes, money, vault, and team messaging in one Personal OS.",
        }
      : authTab === "signup"
        ? {
            icon: "person-add" as const,
            title: "Create Manageo Account",
            subtitle: "Verify your email with a 6-digit OTP to launch your Personal OS.",
          }
        : {
            icon: "key" as const,
            title: "Reset Password",
            subtitle: "Request a 6-digit recovery code and choose a new password.",
          };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.topRow}>
            <View style={[styles.brandBadge, { backgroundColor: palette.primaryContainer }]}>
              <Ionicons name="apps" size={16} color={palette.primary} />
              <Text style={[styles.brandBadgeText, { color: palette.onPrimaryContainer }]}>
                Manageo OS
              </Text>
            </View>

            <Pressable
              onPress={onToggleTheme}
              accessibilityLabel="Toggle color theme"
              style={[
                styles.themeBtn,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons
                name={themeMode === "dark" ? "sunny" : "moon"}
                size={18}
                color={palette.primary}
              />
            </Pressable>
          </View>

          <View
            style={[
              styles.card,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            {/* Auth Mode Tabs */}
            <View
              style={[
                styles.authTabBar,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              {(
                [
                  { key: "signin", label: "Sign In" },
                  { key: "signup", label: "Sign Up" },
                  { key: "reset", label: "Reset Password" },
                ] as const
              ).map((t) => {
                const active = authTab === t.key;
                return (
                  <Pressable
                    key={t.key}
                    onPress={() => switchTab(t.key)}
                    style={[
                      styles.authTabBtn,
                      {
                        backgroundColor: active ? palette.primary : "transparent",
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.authTabText,
                        { color: active ? palette.onPrimary : palette.onSurfaceVariant },
                      ]}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.logoOrb, { backgroundColor: palette.primaryContainer }]}>
              <Ionicons name={headerMeta.icon} size={30} color={palette.primary} />
            </View>

            <Text style={[styles.title, { color: palette.onSurface }]}>{headerMeta.title}</Text>
            <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]}>
              {headerMeta.subtitle}
            </Text>

            {error && (
              <View
                style={[
                  styles.errorBox,
                  {
                    backgroundColor: palette.errorContainer,
                    borderColor: palette.error,
                  },
                ]}
              >
                <Ionicons name="warning" size={16} color={palette.error} />
                <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>
                  {error}
                </Text>
              </View>
            )}

            {infoMessage && (
              <View
                style={[
                  styles.errorBox,
                  {
                    backgroundColor: palette.primaryContainer,
                    borderColor: palette.primary,
                  },
                ]}
              >
                <Ionicons name="checkmark-circle" size={16} color={palette.primary} />
                <Text style={[styles.errorText, { color: palette.onPrimaryContainer }]}>
                  {infoMessage}
                </Text>
              </View>
            )}

            {authTab === "signup" && (
              <View style={styles.fieldGroup}>
                <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Full Name</Text>
                <View
                  style={[
                    styles.inputWrap,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons name="person-outline" size={18} color={palette.onSurfaceVariant} />
                  <TextInput
                    value={name}
                    onChangeText={setName}
                    placeholder="Alex Morgan"
                    placeholderTextColor={palette.onSurfaceVariant}
                    style={[styles.input, { color: palette.onSurface }]}
                  />
                </View>
              </View>
            )}

            <View style={styles.fieldGroup}>
              <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Email</Text>
              <View
                style={[
                  styles.inputWrap,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="mail-outline" size={18} color={palette.onSurfaceVariant} />
                <TextInput
                  value={email}
                  onChangeText={setEmail}
                  placeholder="you@company.com"
                  placeholderTextColor={palette.onSurfaceVariant}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  style={[styles.input, { color: palette.onSurface }]}
                />
                {authTab === "signup" && (
                  <Pressable
                    onPress={() => void handleSendSignupOtp()}
                    disabled={sendingSignupOtp}
                    style={[styles.otpBtn, { backgroundColor: palette.primaryContainer }]}
                  >
                    {sendingSignupOtp ? (
                      <ActivityIndicator size="small" color={palette.primary} />
                    ) : (
                      <Text style={[styles.otpBtnText, { color: palette.onPrimaryContainer }]}>
                        Send OTP
                      </Text>
                    )}
                  </Pressable>
                )}
                {authTab === "reset" && (
                  <Pressable
                    onPress={() => void handleRequestResetOtp()}
                    disabled={sendingResetOtp}
                    style={[styles.otpBtn, { backgroundColor: palette.primaryContainer }]}
                  >
                    {sendingResetOtp ? (
                      <ActivityIndicator size="small" color={palette.primary} />
                    ) : (
                      <Text style={[styles.otpBtnText, { color: palette.onPrimaryContainer }]}>
                        Send Code
                      </Text>
                    )}
                  </Pressable>
                )}
              </View>
            </View>

            {authTab !== "reset" && (
              <View style={styles.fieldGroup}>
                <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Password</Text>
                <View
                  style={[
                    styles.inputWrap,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons
                    name="lock-closed-outline"
                    size={18}
                    color={palette.onSurfaceVariant}
                  />
                  <TextInput
                    value={password}
                    onChangeText={setPassword}
                    placeholder={
                      authTab === "signup" ? "At least 6 characters" : "Enter your password"
                    }
                    placeholderTextColor={palette.onSurfaceVariant}
                    secureTextEntry={!showPassword}
                    style={[styles.input, { color: palette.onSurface }]}
                  />
                  <Pressable onPress={() => setShowPassword((v) => !v)}>
                    <Ionicons
                      name={showPassword ? "eye-off-outline" : "eye-outline"}
                      size={18}
                      color={palette.onSurfaceVariant}
                    />
                  </Pressable>
                </View>
              </View>
            )}

            {authTab === "signup" && (
              <View style={styles.fieldGroup}>
                <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
                  Verification OTP
                </Text>
                <View
                  style={[
                    styles.inputWrap,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons name="shield-checkmark-outline" size={18} color={palette.onSurfaceVariant} />
                  <TextInput
                    value={signupOtp}
                    onChangeText={setSignupOtp}
                    placeholder="6-digit OTP code"
                    placeholderTextColor={palette.onSurfaceVariant}
                    keyboardType="number-pad"
                    maxLength={6}
                    style={[styles.input, { color: palette.onSurface }]}
                  />
                </View>
              </View>
            )}

            {authTab === "reset" && (
              <>
                <View style={styles.fieldGroup}>
                  <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Reset OTP</Text>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={18}
                      color={palette.onSurfaceVariant}
                    />
                    <TextInput
                      value={resetOtp}
                      onChangeText={setResetOtp}
                      placeholder="6-digit code from email"
                      placeholderTextColor={palette.onSurfaceVariant}
                      keyboardType="number-pad"
                      maxLength={6}
                      style={[styles.input, { color: palette.onSurface }]}
                    />
                  </View>
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
                    New Password
                  </Text>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <Ionicons
                      name="lock-closed-outline"
                      size={18}
                      color={palette.onSurfaceVariant}
                    />
                    <TextInput
                      value={newPassword}
                      onChangeText={setNewPassword}
                      placeholder="At least 6 characters"
                      placeholderTextColor={palette.onSurfaceVariant}
                      secureTextEntry={!showPassword}
                      style={[styles.input, { color: palette.onSurface }]}
                    />
                    <Pressable onPress={() => setShowPassword((v) => !v)}>
                      <Ionicons
                        name={showPassword ? "eye-off-outline" : "eye-outline"}
                        size={18}
                        color={palette.onSurfaceVariant}
                      />
                    </Pressable>
                  </View>
                </View>
              </>
            )}

            <Pressable
              onPress={() => setShowServerConfig((v) => !v)}
              style={styles.serverToggle}
            >
              <Ionicons name="server-outline" size={15} color={palette.primary} />
              <Text style={[styles.serverToggleText, { color: palette.primary }]}>
                {showServerConfig ? "Hide Server URL" : `Server: ${serverUrl}`}
              </Text>
            </Pressable>

            {showServerConfig && (
              <View style={styles.fieldGroup}>
                <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
                  Manageo Server URL
                </Text>
                <View
                  style={[
                    styles.inputWrap,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons name="globe-outline" size={18} color={palette.onSurfaceVariant} />
                  <TextInput
                    value={serverUrl}
                    onChangeText={setServerUrl}
                    placeholder="http://192.168.1.42:3000"
                    placeholderTextColor={palette.onSurfaceVariant}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    style={[styles.input, { color: palette.onSurface }]}
                  />
                </View>
                <Text style={[styles.hintText, { color: palette.onSurfaceVariant }]}>
                  Use your computer&apos;s LAN IP when running on a physical device in Expo Go.
                </Text>
              </View>
            )}

            <Pressable
              onPress={() => {
                if (authTab === "signin") void handleSignIn();
                else if (authTab === "signup") void handleSignUp();
                else void handleConfirmReset();
              }}
              disabled={loading}
              style={[
                styles.submitBtn,
                { backgroundColor: palette.primary, opacity: loading ? 0.7 : 1 },
              ]}
            >
              {loading ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <>
                  <Ionicons
                    name={
                      authTab === "signin"
                        ? "log-in-outline"
                        : authTab === "signup"
                          ? "person-add-outline"
                          : "checkmark-done-outline"
                    }
                    size={18}
                    color={palette.onPrimary}
                  />
                  <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                    {authTab === "signin"
                      ? "Sign In"
                      : authTab === "signup"
                        ? "Create Account"
                        : "Update Password"}
                  </Text>
                </>
              )}
            </Pressable>

            {onOpenOfflineChat && (
              <Pressable
                onPress={onOpenOfflineChat}
                style={[
                  styles.submitBtn,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderWidth: 1,
                    borderColor: palette.outlineVariant,
                    marginTop: 10,
                  },
                ]}
              >
                <Ionicons name="shield-checkmark-outline" size={18} color={palette.primary} />
                <Text style={[styles.submitBtnText, { color: palette.onSurface }]}>
                  Offline Encrypted Chat (No Internet)
                </Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    padding: 20,
    justifyContent: "center",
  },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 20,
  },
  brandBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  brandBadgeText: {
    fontSize: 13,
    fontWeight: "700",
  },
  themeBtn: {
    width: 40,
    height: 40,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  card: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 22,
    gap: 14,
  },
  authTabBar: {
    flexDirection: "row",
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  authTabBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  authTabText: {
    fontSize: 12,
    fontWeight: "700",
  },
  logoOrb: {
    width: 58,
    height: 58,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  title: {
    fontSize: 22,
    fontWeight: "800",
    textAlign: "center",
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginBottom: 4,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  errorText: {
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
  },
  fieldGroup: {
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: "700",
  },
  inputWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    height: 46,
  },
  input: {
    flex: 1,
    fontSize: 14,
  },
  otpBtn: {
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  otpBtnText: {
    fontSize: 11,
    fontWeight: "800",
  },
  serverToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
  },
  serverToggleText: {
    fontSize: 12,
    fontWeight: "600",
  },
  hintText: {
    fontSize: 11,
    lineHeight: 16,
  },
  submitBtn: {
    marginTop: 6,
    height: 48,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  submitBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
});
