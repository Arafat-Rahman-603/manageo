import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  createVaultItem,
  deleteVaultItem,
  getVaultItems,
  getVaultStatus,
  setupVault,
  unlockVault,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { VaultItemDTO } from "../types/manageo";

export interface VaultScreenProps {
  onBack?: () => void;
}

type VaultCategoryFilter = "All" | "Login" | "Card" | "Note" | "Key";
type VaultItemCategory = "Login" | "Card" | "Note" | "Key";

const CATEGORY_FILTERS: VaultCategoryFilter[] = ["All", "Login", "Card", "Note", "Key"];
const ITEM_CATEGORIES: VaultItemCategory[] = ["Login", "Card", "Note", "Key"];

type VaultItemCompat = VaultItemDTO & {
  decryptedData?: string;
};

interface VaultSettingsParsed {
  isInitialized?: boolean;
  maxFailedAttempts?: number;
  lockoutDurationSeconds?: number;
  failedAttempts?: number;
  lockedUntil?: string | null;
}

function getCategoryIcon(category?: string): keyof typeof Ionicons.glyphMap {
  switch ((category || "").toLowerCase()) {
    case "login":
      return "log-in-outline";
    case "card":
      return "card-outline";
    case "note":
      return "document-text-outline";
    case "key":
      return "key-outline";
    default:
      return "shield-outline";
  }
}

function parseLockoutSecondsFromMessage(msg: string): number {
  const lower = msg.toLowerCase();
  if (!lower.includes("locked") && !lower.includes("wait")) return 0;
  const match = msg.match(/(\d+)\s*(?:s|sec|secs|second|seconds)\b/i);
  if (!match) return 0;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function computeRemainingSecondsFromLockedUntil(lockedUntil?: string | null): number {
  if (!lockedUntil) return 0;
  const ts = new Date(lockedUntil).getTime();
  if (!Number.isFinite(ts)) return 0;
  const diff = Math.ceil((ts - Date.now()) / 1000);
  return diff > 0 ? diff : 0;
}

function base64ToUint8Array(b64: string): Uint8Array | null {
  try {
    if (typeof globalThis.atob !== "function") return null;
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

interface SubtleCryptoLike {
  importKey: (
    format: string,
    keyData: Uint8Array,
    algorithm: string | { name: string },
    extractable: boolean,
    keyUsages: string[]
  ) => Promise<unknown>;
  deriveKey: (
    algorithm: { name: string; salt: Uint8Array; iterations: number; hash: string },
    baseKey: unknown,
    derivedKeyType: { name: string; length: number },
    extractable: boolean,
    keyUsages: string[]
  ) => Promise<unknown>;
  decrypt: (
    algorithm: { name: string; iv: Uint8Array },
    key: unknown,
    data: Uint8Array
  ) => Promise<ArrayBuffer>;
}

async function tryClientAesGcmDecrypt(
  item: VaultItemCompat,
  vaultKey: string | null
): Promise<string | null> {
  if (typeof item.decryptedData === "string" && item.decryptedData.length > 0) {
    return item.decryptedData;
  }
  if (!vaultKey || !item.encryptedData || !item.iv || !item.salt) return null;
  const subtle = (
    globalThis as unknown as { crypto?: { subtle?: SubtleCryptoLike } }
  )?.crypto?.subtle;
  if (!subtle || typeof TextEncoder === "undefined" || typeof TextDecoder === "undefined") {
    return null;
  }

  try {
    const cipherBytes = base64ToUint8Array(item.encryptedData);
    const ivBytes = base64ToUint8Array(item.iv);
    const saltBytes = base64ToUint8Array(item.salt);
    if (!cipherBytes || !ivBytes || !saltBytes) return null;

    const keyMaterial = await subtle.importKey(
      "raw",
      new TextEncoder().encode(vaultKey),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    const aesKey = await subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: 100000, hash: "SHA-256" },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
    const plainBuffer = await subtle.decrypt(
      { name: "AES-GCM", iv: ivBytes },
      aesKey,
      cipherBytes
    );
    return new TextDecoder().decode(plainBuffer);
  } catch {
    return null;
  }
}

export function VaultScreen({ onBack }: VaultScreenProps = {}) {
  const { palette } = useStitchTheme();

  // Status & lock state (strictly closed by default until unlockVault succeeds)
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [isInitialized, setIsInitialized] = useState<boolean>(true);
  const [isUnlocked, setIsUnlocked] = useState<boolean>(false);
  const [vaultKey, setVaultKey] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Lockout countdown state
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(0);

  // Initialize Vault form state
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [setupAccountPassword, setSetupAccountPassword] = useState("");
  const [showSetupPw, setShowSetupPw] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Unlock Vault form state
  const [unlockPassword, setUnlockPassword] = useState("");
  const [showUnlockPw, setShowUnlockPw] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Unlocked items & filter state
  const [items, setItems] = useState<VaultItemCompat[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [refreshingItems, setRefreshingItems] = useState(false);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<VaultCategoryFilter>("All");

  // Ephemeral in-memory map for items created in this unlocked session (wiped on relock)
  const sessionPlaintextRef = useRef<Map<string, string>>(new Map());

  // + Add Item modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] = useState<VaultItemCategory>("Login");
  const [newPlaintextData, setNewPlaintextData] = useState("");
  const [showNewSecret, setShowNewSecret] = useState(false);
  const [newWebsite, setNewWebsite] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [creatingItem, setCreatingItem] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Item detail modal state
  const [selectedItem, setSelectedItem] = useState<VaultItemCompat | null>(null);
  const [secretRevealed, setSecretRevealed] = useState(false);
  const [revealedPlaintext, setRevealedPlaintext] = useState<string | null>(null);
  const [verifyingItemPw, setVerifyingItemPw] = useState(false);
  const [itemVerifyPromptOpen, setItemVerifyPromptOpen] = useState(false);
  const [itemVerifyPassword, setItemVerifyPassword] = useState("");
  const [itemVerifyError, setItemVerifyError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingItem, setDeletingItem] = useState(false);

  // Countdown tick for backend lockout timer
  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = setInterval(() => {
      setLockoutSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSeconds]);

  const applyBackendLockoutIfAny = useCallback((msg: string) => {
    const secs = parseLockoutSecondsFromMessage(msg);
    if (secs > 0) {
      setLockoutSeconds(secs);
    }
  }, []);

  const checkStatus = useCallback(async () => {
    setCheckingStatus(true);
    setStatusError(null);
    try {
      const status = await getVaultStatus();
      const vs = (status.vaultSettings || {}) as VaultSettingsParsed;
      const initialized =
        typeof status.isInitialized === "boolean"
          ? status.isInitialized
          : typeof status.initialized === "boolean"
            ? status.initialized
            : Boolean(vs.isInitialized);

      setIsInitialized(initialized);

      const remainingFromStatus =
        typeof status.remainingLockoutSeconds === "number" && status.remainingLockoutSeconds > 0
          ? Math.ceil(status.remainingLockoutSeconds)
          : computeRemainingSecondsFromLockedUntil(vs.lockedUntil);
      setLockoutSeconds(remainingFromStatus);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Failed to check vault status.");
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  const loadVaultItems = useCallback(
    async (isRefresh = false) => {
      if (!isUnlocked) return;
      if (isRefresh) {
        setRefreshingItems(true);
      } else {
        setLoadingItems(true);
      }
      setItemsError(null);
      try {
        const res = await getVaultItems();
        setItems((res.items || []) as VaultItemCompat[]);
      } catch (err) {
        setItemsError(err instanceof Error ? err.message : "Failed to load vault items.");
      } finally {
        setLoadingItems(false);
        setRefreshingItems(false);
      }
    },
    [isUnlocked]
  );

  const handleRelock = useCallback(() => {
    sessionPlaintextRef.current.clear();
    setIsUnlocked(false);
    setVaultKey(null);
    setItems([]);
    setSelectedItem(null);
    setSecretRevealed(false);
    setRevealedPlaintext(null);
    setItemVerifyPromptOpen(false);
    setItemVerifyPassword("");
    setItemVerifyError(null);
    setConfirmDeleteOpen(false);
    setUnlockPassword("");
    setUnlockError(null);
    void checkStatus();
  }, [checkStatus]);

  // Clear secrets if component unmounts
  useEffect(() => {
    return () => {
      sessionPlaintextRef.current.clear();
    };
  }, []);

  const handleSetupVault = async () => {
    if (setupPassword.length < 6) {
      setSetupError("Vault password must be at least 6 characters.");
      return;
    }
    if (setupPassword !== setupConfirm) {
      setSetupError("Vault passwords do not match.");
      return;
    }
    setSettingUp(true);
    setSetupError(null);
    try {
      await setupVault(
        setupPassword,
        setupAccountPassword.trim() ? setupAccountPassword : undefined
      );
      setIsInitialized(true);

      // Immediately attempt unlock with the newly configured password
      try {
        const unlockRes = await unlockVault(setupPassword);
        if (unlockRes?.success) {
          setVaultKey(unlockRes.vaultKey || null);
          setIsUnlocked(true);
          setSetupPassword("");
          setSetupConfirm("");
          setSetupAccountPassword("");
          setLoadingItems(true);
          const itemsRes = await getVaultItems();
          setItems((itemsRes.items || []) as VaultItemCompat[]);
          setLoadingItems(false);
          return;
        }
      } catch {
        // Fall back to lock screen cleanly
      }

      setSetupPassword("");
      setSetupConfirm("");
      setSetupAccountPassword("");
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : "Could not initialize vault.");
    } finally {
      setSettingUp(false);
    }
  };

  const handleUnlockVault = async () => {
    if (lockoutSeconds > 0) {
      setUnlockError(`Vault locked. Please wait ${lockoutSeconds}s before trying again.`);
      return;
    }
    if (!unlockPassword) {
      setUnlockError("Enter your vault password.");
      return;
    }
    setUnlocking(true);
    setUnlockError(null);
    try {
      const res = await unlockVault(unlockPassword);
      if (!res?.success) {
        setUnlockError("Vault verification failed.");
        return;
      }
      setVaultKey(res.vaultKey || null);
      setIsUnlocked(true);
      setUnlockPassword("");
      setLoadingItems(true);
      const listRes = await getVaultItems();
      setItems((listRes.items || []) as VaultItemCompat[]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to unlock vault.";
      setUnlockError(msg);
      applyBackendLockoutIfAny(msg);
    } finally {
      setUnlocking(false);
      setLoadingItems(false);
    }
  };

  const openAddItemModal = () => {
    setNewTitle("");
    setNewCategory("Login");
    setNewPlaintextData("");
    setShowNewSecret(false);
    setNewWebsite("");
    setNewNotes("");
    setCreateError(null);
    setAddModalOpen(true);
  };

  const handleCreateItem = async () => {
    if (!isUnlocked) return;
    if (!newTitle.trim()) {
      setCreateError("Title is required.");
      return;
    }
    if (!newPlaintextData.trim()) {
      setCreateError("Secret data is required (encrypted server-side via AES-256-GCM).");
      return;
    }

    setCreatingItem(true);
    setCreateError(null);
    try {
      const res = await createVaultItem({
        title: newTitle.trim(),
        category: newCategory,
        plaintextData: newPlaintextData,
        ...(newWebsite.trim() ? { website: newWebsite.trim() } : {}),
        ...(newNotes.trim() ? { notes: newNotes.trim() } : {}),
      });
      if (res.item?._id) {
        sessionPlaintextRef.current.set(res.item._id, newPlaintextData);
      }
      setAddModalOpen(false);
      await loadVaultItems(true);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not save vault item.");
    } finally {
      setCreatingItem(false);
    }
  };

  const openItemDetail = (item: VaultItemCompat) => {
    if (!isUnlocked) return;
    setSelectedItem(item);
    setSecretRevealed(false);
    setRevealedPlaintext(null);
    setItemVerifyPromptOpen(false);
    setItemVerifyPassword("");
    setItemVerifyError(null);
    setConfirmDeleteOpen(false);
  };

  const revealItemSecret = async (item: VaultItemCompat) => {
    if (!isUnlocked) return;
    const cached = sessionPlaintextRef.current.get(item._id);
    if (cached) {
      setRevealedPlaintext(cached);
      setSecretRevealed(true);
      return;
    }
    const decrypted = await tryClientAesGcmDecrypt(item, vaultKey);
    setRevealedPlaintext(decrypted);
    setSecretRevealed(true);
  };

  const handleToggleReveal = async () => {
    if (!selectedItem || !isUnlocked) return;
    if (secretRevealed) {
      setSecretRevealed(false);
      setRevealedPlaintext(null);
      return;
    }

    // Locked / custom password items require explicit password verification before revealing
    if (selectedItem.isCustomPassword) {
      setItemVerifyPromptOpen(true);
      setItemVerifyPassword("");
      setItemVerifyError(null);
      return;
    }

    await revealItemSecret(selectedItem);
  };

  const handleVerifyLockedItem = async () => {
    if (!selectedItem || !isUnlocked) return;
    if (lockoutSeconds > 0) {
      setItemVerifyError(`Vault locked. Please wait ${lockoutSeconds}s.`);
      return;
    }
    if (!itemVerifyPassword) {
      setItemVerifyError("Enter verification password.");
      return;
    }
    setVerifyingItemPw(true);
    setItemVerifyError(null);
    try {
      const res = await unlockVault(itemVerifyPassword);
      if (res.vaultKey) {
        setVaultKey(res.vaultKey);
      }
      setItemVerifyPromptOpen(false);
      setItemVerifyPassword("");
      await revealItemSecret(selectedItem);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Password verification failed.";
      setItemVerifyError(msg);
      applyBackendLockoutIfAny(msg);
    } finally {
      setVerifyingItemPw(false);
    }
  };

  const performDeleteSelectedItem = async () => {
    if (!selectedItem || !isUnlocked) return;
    setDeletingItem(true);
    try {
      await deleteVaultItem(selectedItem._id);
      sessionPlaintextRef.current.delete(selectedItem._id);
      setItems((prev) => prev.filter((it) => it._id !== selectedItem._id));
      setSelectedItem(null);
      setConfirmDeleteOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to delete vault item.";
      Alert.alert("Delete Failed", msg);
    } finally {
      setDeletingItem(false);
    }
  };

  const handleRequestDelete = () => {
    if (!selectedItem) return;
    setConfirmDeleteOpen(true);
  };

  const filteredItems = useMemo(() => {
    if (!isUnlocked) return [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (
        categoryFilter !== "All" &&
        (item.category || "").toLowerCase() !== categoryFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        (item.website || "").toLowerCase().includes(q) ||
        (item.category || "").toLowerCase().includes(q) ||
        (item.notes || "").toLowerCase().includes(q)
      );
    });
  }, [isUnlocked, items, categoryFilter, searchQuery]);

  // --- Render states ---

  const renderSetupView = () => (
    <ScrollView contentContainerStyle={styles.centerScroll} keyboardShouldPersistTaps="handled">
      <View
        style={[
          styles.authCard,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={[styles.shieldOrb, { backgroundColor: palette.primaryContainer }]}>
          <Ionicons name="shield-checkmark" size={32} color={palette.primary} />
        </View>

        <Text style={[styles.authTitle, { color: palette.onSurface }]}>Initialize Vault</Text>
        <Text style={[styles.authSubtitle, { color: palette.onSurfaceVariant }]}>
          Create a dedicated Vault password to protect your logins, cards, keys, and notes with
          server-side AES-256-GCM encryption.
        </Text>

        {setupError && (
          <View
            style={[
              styles.alertBox,
              { backgroundColor: palette.errorContainer, borderColor: palette.error },
            ]}
          >
            <Ionicons name="warning" size={16} color={palette.error} />
            <Text style={[styles.alertText, { color: palette.onErrorContainer }]}>
              {setupError}
            </Text>
          </View>
        )}

        <View style={styles.fieldBlock}>
          <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
            Vault Password (min 6 characters)
          </Text>
          <View
            style={[
              styles.inputRow,
              { backgroundColor: palette.surfaceContainer, borderColor: palette.outlineVariant },
            ]}
          >
            <Ionicons name="lock-closed-outline" size={18} color={palette.onSurfaceVariant} />
            <TextInput
              value={setupPassword}
              onChangeText={setSetupPassword}
              placeholder="Choose a strong vault password"
              placeholderTextColor={palette.onSurfaceVariant}
              secureTextEntry={!showSetupPw}
              style={[styles.inputField, { color: palette.onSurface }]}
            />
            <Pressable onPress={() => setShowSetupPw((v) => !v)}>
              <Ionicons
                name={showSetupPw ? "eye-off-outline" : "eye-outline"}
                size={18}
                color={palette.onSurfaceVariant}
              />
            </Pressable>
          </View>
        </View>

        <View style={styles.fieldBlock}>
          <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
            Confirm Vault Password
          </Text>
          <View
            style={[
              styles.inputRow,
              { backgroundColor: palette.surfaceContainer, borderColor: palette.outlineVariant },
            ]}
          >
            <Ionicons name="checkmark-done-outline" size={18} color={palette.onSurfaceVariant} />
            <TextInput
              value={setupConfirm}
              onChangeText={setSetupConfirm}
              placeholder="Re-enter vault password"
              placeholderTextColor={palette.onSurfaceVariant}
              secureTextEntry={!showSetupPw}
              style={[styles.inputField, { color: palette.onSurface }]}
            />
          </View>
        </View>

        <View style={styles.fieldBlock}>
          <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
            Account Login Password (if required by workspace)
          </Text>
          <View
            style={[
              styles.inputRow,
              { backgroundColor: palette.surfaceContainer, borderColor: palette.outlineVariant },
            ]}
          >
            <Ionicons name="person-outline" size={18} color={palette.onSurfaceVariant} />
            <TextInput
              value={setupAccountPassword}
              onChangeText={setSetupAccountPassword}
              placeholder="Your Manageo login password"
              placeholderTextColor={palette.onSurfaceVariant}
              secureTextEntry={!showSetupPw}
              style={[styles.inputField, { color: palette.onSurface }]}
            />
          </View>
        </View>

        <Pressable
          onPress={() => void handleSetupVault()}
          disabled={settingUp}
          style={[
            styles.primaryBtn,
            { backgroundColor: palette.primary, opacity: settingUp ? 0.65 : 1 },
          ]}
        >
          {settingUp ? (
            <ActivityIndicator color={palette.onPrimary} />
          ) : (
            <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
              Initialize Vault
            </Text>
          )}
        </Pressable>
      </View>
    </ScrollView>
  );

  const renderLockScreen = () => {
    const isLockedOut = lockoutSeconds > 0;
    return (
      <ScrollView contentContainerStyle={styles.centerScroll} keyboardShouldPersistTaps="handled">
        <View
          style={[
            styles.authCard,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <View
            style={[
              styles.shieldOrb,
              {
                backgroundColor: isLockedOut
                  ? palette.errorContainer
                  : palette.primaryContainer,
              },
            ]}
          >
            <Ionicons
              name={isLockedOut ? "timer-outline" : "lock-closed"}
              size={32}
              color={isLockedOut ? palette.error : palette.primary}
            />
          </View>

          <Text style={[styles.authTitle, { color: palette.onSurface }]}>Vault Locked</Text>
          <Text style={[styles.authSubtitle, { color: palette.onSurfaceVariant }]}>
            Enter your vault password to verify access. Encrypted secrets remain hidden until
            unlocked.
          </Text>

          {isLockedOut && (
            <View
              style={[
                styles.alertBox,
                { backgroundColor: palette.errorContainer, borderColor: palette.error },
              ]}
            >
              <Ionicons name="time-outline" size={16} color={palette.error} />
              <Text style={[styles.alertText, { color: palette.onErrorContainer }]}>
                Security lockout active. Try again in {lockoutSeconds}s.
              </Text>
            </View>
          )}

          {unlockError && !isLockedOut && (
            <View
              style={[
                styles.alertBox,
                { backgroundColor: palette.errorContainer, borderColor: palette.error },
              ]}
            >
              <Ionicons name="warning" size={16} color={palette.error} />
              <Text style={[styles.alertText, { color: palette.onErrorContainer }]}>
                {unlockError}
              </Text>
            </View>
          )}

          <View style={styles.fieldBlock}>
            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
              Vault Password
            </Text>
            <View
              style={[
                styles.inputRow,
                { backgroundColor: palette.surfaceContainer, borderColor: palette.outlineVariant },
              ]}
            >
              <Ionicons name="key-outline" size={18} color={palette.onSurfaceVariant} />
              <TextInput
                value={unlockPassword}
                onChangeText={setUnlockPassword}
                placeholder="Enter vault password"
                placeholderTextColor={palette.onSurfaceVariant}
                secureTextEntry={!showUnlockPw}
                editable={!isLockedOut && !unlocking}
                onSubmitEditing={() => void handleUnlockVault()}
                style={[styles.inputField, { color: palette.onSurface }]}
              />
              <Pressable onPress={() => setShowUnlockPw((v) => !v)}>
                <Ionicons
                  name={showUnlockPw ? "eye-off-outline" : "eye-outline"}
                  size={18}
                  color={palette.onSurfaceVariant}
                />
              </Pressable>
            </View>
          </View>

          <Pressable
            onPress={() => void handleUnlockVault()}
            disabled={unlocking || isLockedOut}
            style={[
              styles.primaryBtn,
              {
                backgroundColor: palette.primary,
                opacity: unlocking || isLockedOut ? 0.55 : 1,
              },
            ]}
          >
            {unlocking ? (
              <ActivityIndicator color={palette.onPrimary} />
            ) : (
              <View style={styles.btnInner}>
                <Ionicons name="lock-open-outline" size={18} color={palette.onPrimary} />
                <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
                  {isLockedOut ? `Locked (${lockoutSeconds}s)` : "Unlock Vault"}
                </Text>
              </View>
            )}
          </Pressable>
        </View>
      </ScrollView>
    );
  };

  const renderUnlockedView = () => (
    <View style={styles.flex}>
      <View style={styles.controlsWrap}>
        <View
          style={[
            styles.searchBox,
            { backgroundColor: palette.surfaceContainer, borderColor: palette.outlineVariant },
          ]}
        >
          <Ionicons name="search" size={17} color={palette.onSurfaceVariant} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search titles, websites, notes..."
            placeholderTextColor={palette.onSurfaceVariant}
            style={[styles.searchInput, { color: palette.onSurface }]}
          />
          {searchQuery.length > 0 && (
            <Pressable onPress={() => setSearchQuery("")}>
              <Ionicons name="close-circle" size={17} color={palette.onSurfaceVariant} />
            </Pressable>
          )}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {CATEGORY_FILTERS.map((cat) => {
            const selected = categoryFilter === cat;
            return (
              <Pressable
                key={cat}
                onPress={() => setCategoryFilter(cat)}
                style={[
                  styles.filterPill,
                  {
                    backgroundColor: selected
                      ? palette.primaryContainer
                      : palette.surfaceContainer,
                    borderColor: selected ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterText,
                    {
                      color: selected ? palette.onPrimaryContainer : palette.onSurfaceVariant,
                    },
                  ]}
                >
                  {cat}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {itemsError && (
        <View
          style={[
            styles.alertBox,
            {
              backgroundColor: palette.errorContainer,
              borderColor: palette.error,
              marginHorizontal: 14,
              marginBottom: 8,
            },
          ]}
        >
          <Ionicons name="alert-circle" size={16} color={palette.error} />
          <Text style={[styles.alertText, { color: palette.onErrorContainer }]}>{itemsError}</Text>
        </View>
      )}

      {loadingItems ? (
        <View style={styles.loaderWrap}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.loaderText, { color: palette.onSurfaceVariant }]}>
            Loading encrypted items...
          </Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshingItems}
              onRefresh={() => void loadVaultItems(true)}
              tintColor={palette.primary}
            />
          }
        >
          {filteredItems.length === 0 ? (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
              ]}
            >
              <Ionicons name="shield-outline" size={28} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                {items.length === 0 ? "Your Vault is Empty" : "No Matching Items"}
              </Text>
              <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
                {items.length === 0
                  ? "Add logins, cards, API keys, or private notes. Secrets are encrypted server-side with AES-256-GCM."
                  : "Try clearing your search or switching category filters."}
              </Text>
              {items.length === 0 && (
                <Pressable
                  onPress={openAddItemModal}
                  style={[styles.secondaryBtn, { backgroundColor: palette.primaryContainer }]}
                >
                  <Text style={[styles.secondaryBtnText, { color: palette.onPrimaryContainer }]}>
                    + Add Item
                  </Text>
                </Pressable>
              )}
            </View>
          ) : (
            filteredItems.map((item) => (
              <Pressable
                key={item._id}
                onPress={() => openItemDetail(item)}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={[styles.itemIconBox, { backgroundColor: palette.primaryContainer }]}>
                  <Ionicons
                    name={getCategoryIcon(item.category)}
                    size={20}
                    color={palette.primary}
                  />
                </View>

                <View style={styles.itemCenter}>
                  <View style={styles.itemTitleRow}>
                    <Text style={[styles.itemTitle, { color: palette.onSurface }]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    {item.isCustomPassword && (
                      <Ionicons name="lock-closed" size={13} color={palette.warning} />
                    )}
                  </View>
                  <Text
                    style={[styles.itemSub, { color: palette.onSurfaceVariant }]}
                    numberOfLines={1}
                  >
                    {item.website ? item.website : "Encrypted AES-256-GCM entry"}
                  </Text>
                </View>

                <View
                  style={[styles.categoryChip, { backgroundColor: palette.surfaceContainerHighest }]}
                >
                  <Text style={[styles.categoryChipText, { color: palette.onSurfaceVariant }]}>
                    {item.category || "Login"}
                  </Text>
                </View>

                <Ionicons name="chevron-forward" size={18} color={palette.onSurfaceVariant} />
              </Pressable>
            ))
          )}
        </ScrollView>
      )}
    </View>
  );

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={onBack ? ["top"] : []}
    >
      {/* Header */}
      <View style={[styles.header, { borderBottomColor: palette.outlineVariant }]}>
        <View style={styles.headerLeft}>
          {onBack && (
            <Pressable
              onPress={onBack}
              style={[styles.iconBtn, { backgroundColor: palette.surfaceContainer }]}
            >
              <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
            </Pressable>
          )}
          <View>
            <Text style={[styles.headerTitle, { color: palette.onSurface }]}>Encrypted Vault</Text>
            <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]}>
              {!isInitialized
                ? "Setup required"
                : isUnlocked
                  ? `${items.length} protected ${items.length === 1 ? "item" : "items"}`
                  : "Locked • AES-256-GCM"}
            </Text>
          </View>
        </View>

        {isInitialized && isUnlocked && (
          <View style={styles.headerActions}>
            <Pressable
              onPress={openAddItemModal}
              style={[styles.headerAddBtn, { backgroundColor: palette.primaryContainer }]}
            >
              <Ionicons name="add" size={18} color={palette.onPrimaryContainer} />
              <Text style={[styles.headerAddText, { color: palette.onPrimaryContainer }]}>Add</Text>
            </Pressable>

            <Pressable
              onPress={handleRelock}
              accessibilityLabel="Relock Vault"
              style={[
                styles.relockBtn,
                { backgroundColor: palette.errorContainer, borderColor: palette.error },
              ]}
            >
              <Ionicons name="lock-closed" size={15} color={palette.error} />
              <Text style={[styles.relockText, { color: palette.onErrorContainer }]}>
                Relock Vault
              </Text>
            </Pressable>
          </View>
        )}
      </View>

      {statusError && (
        <View
          style={[
            styles.alertBox,
            {
              backgroundColor: palette.errorContainer,
              borderColor: palette.error,
              margin: 14,
            },
          ]}
        >
          <Ionicons name="alert-circle" size={16} color={palette.error} />
          <Text style={[styles.alertText, { color: palette.onErrorContainer }]}>{statusError}</Text>
          <Pressable onPress={() => void checkStatus()}>
            <Text style={[styles.retryText, { color: palette.error }]}>Retry</Text>
          </Pressable>
        </View>
      )}

      {checkingStatus ? (
        <View style={styles.loaderWrap}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.loaderText, { color: palette.onSurfaceVariant }]}>
            Checking vault status...
          </Text>
        </View>
      ) : !isInitialized ? (
        renderSetupView()
      ) : !isUnlocked ? (
        renderLockScreen()
      ) : (
        renderUnlockedView()
      )}

      {/* + Add Item Modal (only reachable when unlocked) */}
      <Modal
        visible={isUnlocked && addModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: palette.surface, borderColor: palette.outlineVariant },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>Add Vault Item</Text>
              <Pressable onPress={() => setAddModalOpen(false)}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              {createError && (
                <View
                  style={[
                    styles.alertBox,
                    { backgroundColor: palette.errorContainer, borderColor: palette.error },
                  ]}
                >
                  <Ionicons name="warning" size={16} color={palette.error} />
                  <Text style={[styles.alertText, { color: palette.onErrorContainer }]}>
                    {createError}
                  </Text>
                </View>
              )}

              <View
                style={[
                  styles.encryptionNotice,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="shield-checkmark-outline" size={16} color={palette.primary} />
                <Text style={[styles.encryptionNoticeText, { color: palette.onSurfaceVariant }]}>
                  Secrets submitted via plaintextData are encrypted server-side in Rust AES-256-GCM
                  before storage.
                </Text>
              </View>

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Title</Text>
              <TextInput
                value={newTitle}
                onChangeText={setNewTitle}
                placeholder="e.g. GitHub Token, Corporate Card"
                placeholderTextColor={palette.onSurfaceVariant}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Category</Text>
              <View style={styles.chipRow}>
                {ITEM_CATEGORIES.map((cat) => {
                  const selected = newCategory === cat;
                  return (
                    <Pressable
                      key={cat}
                      onPress={() => setNewCategory(cat)}
                      style={[
                        styles.choiceChip,
                        {
                          backgroundColor: selected
                            ? palette.primaryContainer
                            : palette.surfaceContainer,
                          borderColor: selected ? palette.primary : palette.outlineVariant,
                        },
                      ]}
                    >
                      <Ionicons
                        name={getCategoryIcon(cat)}
                        size={14}
                        color={selected ? palette.onPrimaryContainer : palette.onSurfaceVariant}
                      />
                      <Text
                        style={[
                          styles.choiceChipText,
                          {
                            color: selected
                              ? palette.onPrimaryContainer
                              : palette.onSurfaceVariant,
                          },
                        ]}
                      >
                        {cat}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.secretLabelRow}>
                <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                  Secret Data
                </Text>
                <Pressable onPress={() => setShowNewSecret((v) => !v)}>
                  <Text style={[styles.toggleText, { color: palette.primary }]}>
                    {showNewSecret ? "Hide" : "Show"}
                  </Text>
                </Pressable>
              </View>
              <TextInput
                value={newPlaintextData}
                onChangeText={setNewPlaintextData}
                placeholder="Password, card number, recovery key, or private note"
                placeholderTextColor={palette.onSurfaceVariant}
                secureTextEntry={!showNewSecret}
                multiline={showNewSecret}
                style={[
                  styles.modalInput,
                  showNewSecret ? styles.multilineInput : null,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                Website / App (optional)
              </Text>
              <TextInput
                value={newWebsite}
                onChangeText={setNewWebsite}
                placeholder="https://example.com"
                placeholderTextColor={palette.onSurfaceVariant}
                autoCapitalize="none"
                keyboardType="url"
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                Notes / Hint (optional)
              </Text>
              <TextInput
                value={newNotes}
                onChangeText={setNewNotes}
                placeholder="Non-secret hint or username"
                placeholderTextColor={palette.onSurfaceVariant}
                multiline
                style={[
                  styles.modalInput,
                  styles.multilineInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Pressable
                onPress={() => void handleCreateItem()}
                disabled={creatingItem}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: palette.primary, opacity: creatingItem ? 0.65 : 1 },
                ]}
              >
                {creatingItem ? (
                  <ActivityIndicator color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
                    Encrypt & Save Item
                  </Text>
                )}
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Item Detail Modal (only reachable when unlocked) */}
      <Modal
        visible={isUnlocked && selectedItem !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedItem(null)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: palette.surface, borderColor: palette.outlineVariant },
            ]}
          >
            {selectedItem && (
              <>
                <View style={styles.modalHeader}>
                  <View style={styles.detailTitleWrap}>
                    <View
                      style={[styles.itemIconBox, { backgroundColor: palette.primaryContainer }]}
                    >
                      <Ionicons
                        name={getCategoryIcon(selectedItem.category)}
                        size={18}
                        color={palette.primary}
                      />
                    </View>
                    <View style={styles.flex}>
                      <Text
                        style={[styles.modalTitle, { color: palette.onSurface }]}
                        numberOfLines={1}
                      >
                        {selectedItem.title}
                      </Text>
                      <Text style={[styles.detailMeta, { color: palette.onSurfaceVariant }]}>
                        {selectedItem.category || "Login"} • AES-256-GCM
                      </Text>
                    </View>
                  </View>
                  <Pressable onPress={() => setSelectedItem(null)}>
                    <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
                  </Pressable>
                </View>

                <ScrollView
                  contentContainerStyle={styles.modalBody}
                  keyboardShouldPersistTaps="handled"
                >
                  {selectedItem.website ? (
                    <View
                      style={[
                        styles.detailBlock,
                        {
                          backgroundColor: palette.surfaceContainerLow,
                          borderColor: palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text style={[styles.detailLabel, { color: palette.onSurfaceVariant }]}>
                        WEBSITE
                      </Text>
                      <Text style={[styles.detailValue, { color: palette.onSurface }]} selectable>
                        {selectedItem.website}
                      </Text>
                    </View>
                  ) : null}

                  {/* Secret reveal box */}
                  <View
                    style={[
                      styles.detailBlock,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: secretRevealed ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.secretHeaderRow}>
                      <View style={styles.secretStatusRow}>
                        <Ionicons
                          name={secretRevealed ? "eye-outline" : "eye-off-outline"}
                          size={15}
                          color={secretRevealed ? palette.primary : palette.onSurfaceVariant}
                        />
                        <Text
                          style={[
                            styles.detailLabel,
                            {
                              color: secretRevealed ? palette.primary : palette.onSurfaceVariant,
                            },
                          ]}
                        >
                          {secretRevealed ? "SECRET VISIBLE" : "SECRET HIDDEN"}
                        </Text>
                      </View>

                      <Pressable
                        onPress={() => void handleToggleReveal()}
                        style={[
                          styles.revealBtn,
                          {
                            backgroundColor: secretRevealed
                              ? palette.surfaceContainerHighest
                              : palette.primaryContainer,
                          },
                        ]}
                      >
                        <Ionicons
                          name={secretRevealed ? "eye-off-outline" : "eye-outline"}
                          size={14}
                          color={
                            secretRevealed
                              ? palette.onSurface
                              : palette.onPrimaryContainer
                          }
                        />
                        <Text
                          style={[
                            styles.revealBtnText,
                            {
                              color: secretRevealed
                                ? palette.onSurface
                                : palette.onPrimaryContainer,
                            },
                          ]}
                        >
                          {secretRevealed ? "Hide Secret" : "Show Secret"}
                        </Text>
                      </Pressable>
                    </View>

                    {!secretRevealed ? (
                      <Text style={[styles.maskedSecret, { color: palette.onSurfaceVariant }]}>
                        ••••••••••••••••••••
                      </Text>
                    ) : revealedPlaintext !== null ? (
                      <Text style={[styles.revealedSecret, { color: palette.onSurface }]} selectable>
                        {revealedPlaintext}
                      </Text>
                    ) : (
                      <View style={styles.cipherBlock}>
                        <Text style={[styles.cipherNote, { color: palette.onSurfaceVariant }]}>
                          Encrypted payload (AES-256-GCM ciphertext stored on server):
                        </Text>
                        <Text
                          style={[styles.cipherText, { color: palette.onSurface }]}
                          numberOfLines={4}
                          selectable
                        >
                          {selectedItem.encryptedData}
                        </Text>
                        <Text style={[styles.cipherMeta, { color: palette.onSurfaceVariant }]}>
                          IV: {selectedItem.iv?.slice(0, 12)}… • Salt: {selectedItem.salt?.slice(0, 12)}…
                        </Text>
                      </View>
                    )}
                  </View>

                  {itemVerifyPromptOpen && (
                    <View
                      style={[
                        styles.verifyCard,
                        {
                          backgroundColor: palette.surfaceContainer,
                          borderColor: palette.warning,
                        },
                      ]}
                    >
                      <Text style={[styles.verifyTitle, { color: palette.onSurface }]}>
                        Verify Password for Locked Item
                      </Text>
                      {lockoutSeconds > 0 && (
                        <Text style={[styles.verifyError, { color: palette.error }]}>
                          Locked out. Wait {lockoutSeconds}s.
                        </Text>
                      )}
                      {itemVerifyError && lockoutSeconds === 0 && (
                        <Text style={[styles.verifyError, { color: palette.error }]}>
                          {itemVerifyError}
                        </Text>
                      )}
                      <TextInput
                        value={itemVerifyPassword}
                        onChangeText={setItemVerifyPassword}
                        placeholder="Enter verification password"
                        placeholderTextColor={palette.onSurfaceVariant}
                        secureTextEntry
                        editable={lockoutSeconds === 0 && !verifyingItemPw}
                        style={[
                          styles.modalInput,
                          {
                            backgroundColor: palette.surface,
                            borderColor: palette.outlineVariant,
                            color: palette.onSurface,
                          },
                        ]}
                      />
                      <View style={styles.verifyBtnRow}>
                        <Pressable
                          onPress={() => setItemVerifyPromptOpen(false)}
                          style={[
                            styles.cancelSmallBtn,
                            { backgroundColor: palette.surfaceContainerHighest },
                          ]}
                        >
                          <Text style={[styles.cancelSmallText, { color: palette.onSurface }]}>
                            Cancel
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => void handleVerifyLockedItem()}
                          disabled={verifyingItemPw || lockoutSeconds > 0}
                          style={[
                            styles.confirmSmallBtn,
                            {
                              backgroundColor: palette.primary,
                              opacity: verifyingItemPw || lockoutSeconds > 0 ? 0.55 : 1,
                            },
                          ]}
                        >
                          {verifyingItemPw ? (
                            <ActivityIndicator size="small" color={palette.onPrimary} />
                          ) : (
                            <Text style={[styles.confirmSmallText, { color: palette.onPrimary }]}>
                              {lockoutSeconds > 0 ? `Wait ${lockoutSeconds}s` : "Verify & Reveal"}
                            </Text>
                          )}
                        </Pressable>
                      </View>
                    </View>
                  )}

                  {selectedItem.notes ? (
                    <View
                      style={[
                        styles.detailBlock,
                        {
                          backgroundColor: palette.surfaceContainerLow,
                          borderColor: palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text style={[styles.detailLabel, { color: palette.onSurfaceVariant }]}>
                        NOTES / HINT
                      </Text>
                      <Text style={[styles.detailValue, { color: palette.onSurface }]}>
                        {selectedItem.notes}
                      </Text>
                    </View>
                  ) : null}

                  {!confirmDeleteOpen ? (
                    <Pressable
                      onPress={handleRequestDelete}
                      style={[
                        styles.deleteBtn,
                        {
                          backgroundColor: palette.errorContainer,
                          borderColor: palette.error,
                        },
                      ]}
                    >
                      <Ionicons name="trash-outline" size={17} color={palette.error} />
                      <Text style={[styles.deleteBtnText, { color: palette.onErrorContainer }]}>
                        Delete Vault Item
                      </Text>
                    </Pressable>
                  ) : (
                    <View
                      style={[
                        styles.confirmDeleteCard,
                        {
                          backgroundColor: palette.errorContainer,
                          borderColor: palette.error,
                        },
                      ]}
                    >
                      <Text style={[styles.confirmDeleteTitle, { color: palette.onErrorContainer }]}>
                        Permanently delete “{selectedItem.title}”?
                      </Text>
                      <Text style={[styles.confirmDeleteSub, { color: palette.onErrorContainer }]}>
                        This encrypted entry cannot be recovered once deleted.
                      </Text>
                      <View style={styles.verifyBtnRow}>
                        <Pressable
                          onPress={() => setConfirmDeleteOpen(false)}
                          disabled={deletingItem}
                          style={[
                            styles.cancelSmallBtn,
                            { backgroundColor: palette.surface },
                          ]}
                        >
                          <Text style={[styles.cancelSmallText, { color: palette.onSurface }]}>
                            Cancel
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => void performDeleteSelectedItem()}
                          disabled={deletingItem}
                          style={[
                            styles.confirmSmallBtn,
                            { backgroundColor: palette.error, opacity: deletingItem ? 0.65 : 1 },
                          ]}
                        >
                          {deletingItem ? (
                            <ActivityIndicator size="small" color={palette.onError} />
                          ) : (
                            <Text style={[styles.confirmSmallText, { color: palette.onError }]}>
                              Confirm Delete
                            </Text>
                          )}
                        </Pressable>
                      </View>
                    </View>
                  )}
                </ScrollView>
              </>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: { fontSize: 17, fontWeight: "800" },
  headerSub: { fontSize: 11 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  headerAddBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 34,
  },
  headerAddText: { fontSize: 12, fontWeight: "700" },
  relockBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    height: 34,
  },
  relockText: { fontSize: 12, fontWeight: "700" },
  loaderWrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  loaderText: { fontSize: 13 },
  centerScroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 18,
  },
  authCard: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 20,
    gap: 14,
  },
  shieldOrb: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  authTitle: { fontSize: 20, fontWeight: "800", textAlign: "center" },
  authSubtitle: { fontSize: 13, textAlign: "center", lineHeight: 19 },
  alertBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  alertText: { flex: 1, fontSize: 12, fontWeight: "600" },
  retryText: { fontSize: 12, fontWeight: "800" },
  fieldBlock: { gap: 6 },
  fieldLabel: { fontSize: 12, fontWeight: "700" },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 44,
  },
  inputField: { flex: 1, fontSize: 14 },
  primaryBtn: {
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  btnInner: { flexDirection: "row", alignItems: "center", gap: 8 },
  primaryBtnText: { fontSize: 14, fontWeight: "800" },
  controlsWrap: { padding: 14, paddingBottom: 8, gap: 10 },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: { flex: 1, fontSize: 14 },
  filterRow: { gap: 8 },
  filterPill: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  filterText: { fontSize: 12, fontWeight: "700" },
  listContent: { padding: 14, paddingTop: 6, gap: 10, paddingBottom: 28 },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
    gap: 8,
    marginTop: 12,
  },
  emptyTitle: { fontSize: 15, fontWeight: "800" },
  emptySubtitle: { fontSize: 12, textAlign: "center", lineHeight: 18 },
  secondaryBtn: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginTop: 4,
  },
  secondaryBtnText: { fontSize: 12, fontWeight: "700" },
  itemCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
  },
  itemIconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  itemCenter: { flex: 1, gap: 3 },
  itemTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  itemTitle: { fontSize: 14, fontWeight: "700", flexShrink: 1 },
  itemSub: { fontSize: 12 },
  categoryChip: { borderRadius: 7, paddingHorizontal: 8, paddingVertical: 3 },
  categoryChipText: { fontSize: 11, fontWeight: "700" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    paddingTop: 16,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingBottom: 12,
    gap: 10,
  },
  modalTitle: { fontSize: 18, fontWeight: "800" },
  modalBody: { paddingHorizontal: 18, paddingBottom: 28, gap: 11 },
  encryptionNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
  },
  encryptionNoticeText: { flex: 1, fontSize: 11, lineHeight: 16 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  choiceChipText: { fontSize: 12, fontWeight: "700" },
  secretLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  toggleText: { fontSize: 12, fontWeight: "700" },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  multilineInput: { minHeight: 84, textAlignVertical: "top" },
  detailTitleWrap: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  detailMeta: { fontSize: 12, marginTop: 1 },
  detailBlock: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 6,
  },
  detailLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  detailValue: { fontSize: 14, fontWeight: "600" },
  secretHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  secretStatusRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  revealBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  revealBtnText: { fontSize: 12, fontWeight: "700" },
  maskedSecret: { fontSize: 18, letterSpacing: 3, marginTop: 4 },
  revealedSecret: { fontSize: 15, fontWeight: "700", marginTop: 4 },
  cipherBlock: { gap: 4, marginTop: 4 },
  cipherNote: { fontSize: 11 },
  cipherText: { fontSize: 12, fontFamily: "monospace" },
  cipherMeta: { fontSize: 11 },
  verifyCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 9,
  },
  verifyTitle: { fontSize: 13, fontWeight: "700" },
  verifyError: { fontSize: 12, fontWeight: "600" },
  verifyBtnRow: { flexDirection: "row", gap: 10, marginTop: 2 },
  cancelSmallBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: "center",
  },
  cancelSmallText: { fontSize: 13, fontWeight: "700" },
  confirmSmallBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: "center",
  },
  confirmSmallText: { fontSize: 13, fontWeight: "700" },
  deleteBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 12,
    marginTop: 6,
  },
  deleteBtnText: { fontSize: 14, fontWeight: "700" },
  confirmDeleteCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 8,
    marginTop: 6,
  },
  confirmDeleteTitle: { fontSize: 14, fontWeight: "800" },
  confirmDeleteSub: { fontSize: 12 },
});

export default VaultScreen;
