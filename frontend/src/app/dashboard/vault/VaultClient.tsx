"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { Lock, Unlock, Copy, Plus, Trash2, ShieldCheck, KeyRound, Eye, EyeOff, X, Key, ShieldAlert, Edit2, Search, Fingerprint, Loader2, Globe, ExternalLink } from "lucide-react";
import { decryptData } from "@/lib/crypto";
import { createVaultItem, updateVaultItem, deleteVaultItem } from "@/actions/vault.actions";

import { setupVaultPassword, unlockVault, unlockVaultWithBiometrics, verifyCustomPassword, resetCustomPassword, resetVaultPassword, sendVaultResetOTP } from "@/actions/vault.auth";
import { useRouter } from "next/navigation";
import { AttachmentUpload } from "@/components/ui/AttachmentUpload";
import { FilePreviewModal, type PreviewableFile } from "@/components/ui/FilePreviewModal";
import { buildAssetProxyUrl, isImageAsset, normalizeAssetResourceType } from "@/lib/media-utils";
import { getBiometricAuthChallenge } from "@/actions/biometric.actions";
import { authenticateWithBiometrics } from "@/lib/biometric-bridge";
import { useAppLockOptional } from "@/context/AppLockContext";
import { shouldAutoFocus } from "@/lib/device";

type VaultField = {
  id: string;
  name: string;
  type: 'text' | 'password' | 'textarea' | 'number';
  value: string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type VaultAny = any;

function getSafeWebsiteHref(raw?: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : (trimmed.includes(":") ? "" : `https://${trimmed}`);
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

export default function VaultClient({ initialItems, vaultSettings }: { initialItems: VaultAny[], vaultSettings?: VaultAny }) {
  const router = useRouter();
  const { isBiometricEnrolled, biometricSettings } = useAppLockOptional();
  const canUseVaultBiometrics =
    isBiometricEnrolled &&
    biometricSettings.isEnabled !== false &&
    biometricSettings.requireForVault !== false &&
    !biometricSettings.strictSharedDeviceProtection;
  
  const [items, setItems] = useState(initialItems);
  const [prevInitialItems, setPrevInitialItems] = useState(initialItems);
  if (initialItems !== prevInitialItems) {
    setPrevInitialItems(initialItems);
    setItems(initialItems);
  }

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  
  const [isInitialized, setIsInitialized] = useState(vaultSettings?.isInitialized || false);
  const [prevVaultSettings, setPrevVaultSettings] = useState(vaultSettings);
  if (vaultSettings !== prevVaultSettings) {
    setPrevVaultSettings(vaultSettings);
    setIsInitialized(Boolean(vaultSettings?.isInitialized));
  }
  // Setup State
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirmPassword, setSetupConfirmPassword] = useState("");
  const [setupAccountPassword, setSetupAccountPassword] = useState("");
  
  // Add Secret State
  const [isAdding, setIsAdding] = useState(false);
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemCategory, setNewItemCategory] = useState("Login");
  const [newItemWebsite, setNewItemWebsite] = useState("");
  const [newItemNotes, setNewItemNotes] = useState("");
  const [newItemIconEmoji, setNewItemIconEmoji] = useState("");
  const [fields, setFields] = useState<VaultField[]>([
    { id: '1', name: 'Username', type: 'text', value: '' },
    { id: '2', name: 'Password', type: 'password', value: '' }
  ]);
  const [useCustomPassword, setUseCustomPassword] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [attachments, setAttachments] = useState<any[]>([]);
  const [customPassword, setCustomPassword] = useState("");
  
  // Edit Secret State
  const [isEditing, setIsEditing] = useState(false);
  const [openEditAfterUnlock, setOpenEditAfterUnlock] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editCategory, setEditCategory] = useState("Login");
  const [editWebsite, setEditWebsite] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editIconEmoji, setEditIconEmoji] = useState("");
  const [editFields, setEditFields] = useState<VaultField[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [editAttachments, setEditAttachments] = useState<any[]>([]);
  const [editUseCustomPassword, setEditUseCustomPassword] = useState(false);
  const [editCustomPassword, setEditCustomPassword] = useState("");
  const [showEditPassword, setShowEditPassword] = useState<Record<string, boolean>>({});
  const [isConfirmingSave, setIsConfirmingSave] = useState(false);
  const [savePasswordInput, setSavePasswordInput] = useState("");
  const [showSavePassword, setShowSavePassword] = useState(false);
  const [saveError, setSaveError] = useState("");

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");

  // Compute categories & filtered items (memoized to prevent re-filtering on unrelated UI renders)
  const { categoryCounts, allCategories, allCategoriesWithItems } = useMemo(() => {
    const standardCategories = ["Login", "Credit Card", "Secure Note", "Identity", "Server / API", "Other"];
    const counts = new Map<string, number>();
    const presentCategories = new Set<string>();
    const discoveredCategories = new Set<string>();

    for (const item of items) {
      const cat = item.category || "Login";
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
      presentCategories.add(cat);
      if (item.category) {
        discoveredCategories.add(item.category);
      }
    }

    return {
      categoryCounts: counts,
      allCategories: ["All", ...Array.from(new Set([...standardCategories, ...Array.from(discoveredCategories)]))],
      allCategoriesWithItems: ["All", ...Array.from(presentCategories)],
    };
  }, [items]);

  const getCategoryCount = (cat: string) => {
    if (cat === "All") return items.length;
    return categoryCounts.get(cat) ?? 0;
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return items.filter((item: VaultAny) => {
      const itemCat = item.category || "Login";
      const matchesSearch =
        !q ||
        item.title?.toLowerCase().includes(q) ||
        itemCat.toLowerCase().includes(q) ||
        item.website?.toLowerCase().includes(q) ||
        item.notes?.toLowerCase().includes(q);

      const matchesCategory = selectedCategory === "All" || itemCat === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [items, searchQuery, selectedCategory]);

  // Decrypt Modal State
  const [activeItem, setActiveItem] = useState<VaultAny>(null);
  const [itemPasswordInput, setItemPasswordInput] = useState("");
  const [decryptedContent, setDecryptedContent] = useState<VaultAny>(null);
  const [decryptError, setDecryptError] = useState("");
  const [showPassword, setShowPassword] = useState<Record<string, boolean>>({});
  const [previewModalFile, setPreviewModalFile] = useState<PreviewableFile | null>(null);
  
  // Reset Password State
  const [isResettingCustom, setIsResettingCustom] = useState(false);
  const [customResetStep, setCustomResetStep] = useState(1);
  const [customOtpCode, setCustomOtpCode] = useState("");
  const [newCustomPassword, setNewCustomPassword] = useState("");
  const [resetAccountPassword, setResetAccountPassword] = useState("");
  
  // Delete Modal State
  const [itemToDelete, setItemToDelete] = useState<VaultAny>(null);
  const [deletePasswordInput, setDeletePasswordInput] = useState("");
  const [deleteError, setDeleteError] = useState("");

  const unlockInputRef = useRef<HTMLInputElement>(null);
  const deleteInputRef = useRef<HTMLInputElement>(null);

  // Auto-focus on desktop / laptop PC only (not on mobile / small screens)
  useEffect(() => {
    const willAutoPromptBio =
      activeItem &&
      !activeItem.isCustomPassword &&
      canUseVaultBiometrics &&
      biometricSettings.autoPromptVault !== false;
    if (activeItem && !willAutoPromptBio && shouldAutoFocus()) {
      const t = setTimeout(() => {
        unlockInputRef.current?.focus();
      }, 50);
      return () => clearTimeout(t);
    }
  }, [activeItem, canUseVaultBiometrics, biometricSettings.autoPromptVault]);

  useEffect(() => {
    if (itemToDelete && shouldAutoFocus()) {
      const t = setTimeout(() => {
        deleteInputRef.current?.focus();
      }, 50);
      return () => clearTimeout(t);
    }
  }, [itemToDelete]);

  const maxAttempts = vaultSettings?.maxFailedAttempts || 3;
  const lockoutSeconds = vaultSettings?.lockoutDurationSeconds || 30;
  const selfDestructAttempts = vaultSettings?.selfDestructAttempts || 0;
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutEndTime, setLockoutEndTime] = useState<number | null>(null);
  const [remainingLockoutTime, setRemainingLockoutTime] = useState(0);
  const [copiedField, setCopiedField] = useState("");

  // Hide scrollbar on dashboard-main-scroll container while Vault is mounted
  useEffect(() => {
    const scrollContainer = document.getElementById("dashboard-main-scroll");
    if (scrollContainer) {
      scrollContainer.classList.add("no-scrollbar");
      return () => {
        scrollContainer.classList.remove("no-scrollbar");
      };
    }
  }, []);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (lockoutEndTime) {
      interval = setInterval(() => {
        const now = Date.now();
        if (now >= lockoutEndTime) {
          setLockoutEndTime(null);
          setFailedAttempts(0);
          setRemainingLockoutTime(0);
          clearInterval(interval);
        } else {
          setRemainingLockoutTime(Math.ceil((lockoutEndTime - now) / 1000));
        }
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [lockoutEndTime]);

  const handleCopy = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(""), 2000);
    } catch {
      // Clipboard API may be blocked in insecure or unfocused contexts
    }
  };

  // --- SETUP VAULT ---
  const handleSetupVault = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    if (setupPassword !== setupConfirmPassword) {
      setErrorMsg("Passwords do not match.");
      return;
    }
    if (setupPassword.length < 6) {
      setErrorMsg("Password must be at least 6 characters.");
      return;
    }

    setLoading(true);
    try {
      const res = await setupVaultPassword(setupPassword, setupAccountPassword);
      if (res.success) {
        setIsInitialized(true);
        setSetupAccountPassword("");
        router.refresh();
      } else {
        setErrorMsg(res.error || "Failed to setup vault");
      }
    } catch {
      setErrorMsg("An error occurred");
    } finally {
      setLoading(false);
    }
  };

  // --- ADD SECRET ---
  // Attachment handling via AttachmentUpload component


  const handleAddSecretClick = () => {
    setIsAdding(true);
  };

  const addField = () => setFields([...fields, { id: Date.now().toString(), name: '', type: 'text', value: '' }]);
  const removeField = (id: string) => setFields(fields.filter(f => f.id !== id));
  const updateField = (id: string, key: keyof VaultField, value: string) => setFields(fields.map(f => f.id === id ? { ...f, [key]: value } : f));

  const handleCreateSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemTitle.trim()) {
      alert("Please provide a title.");
      return;
    }
    if (useCustomPassword && !customPassword) {
      alert("Please provide a custom password.");
      return;
    }
    setLoading(true);
    try {
      const cleanFields = fields.filter(f => f.name.trim() !== "");
      const secretObject = { fields: cleanFields };
      const plaintext = JSON.stringify(secretObject);
      
      const res = await createVaultItem({
        title: newItemTitle.trim(),
        category: newItemCategory,
        notes: newItemNotes.trim() || undefined,
        website: newItemWebsite.trim() || undefined,
        iconEmoji: newItemIconEmoji || undefined,
        encryptedData: "placeholder",
        iv: "placeholder",
        salt: "placeholder",
        isCustomPassword: useCustomPassword,
        customPasswordPlaintext: useCustomPassword ? customPassword : undefined,
        plaintextData: plaintext,
        attachments: attachments.length > 0 ? attachments : undefined
      } as VaultAny);

      if (res.success) {
        setItems([res.item, ...items]);
        setIsAdding(false);
        setNewItemTitle("");
        setNewItemNotes("");
        setNewItemWebsite("");
        setNewItemIconEmoji("");
        setFields([{ id: '1', name: 'Username', type: 'text', value: '' }, { id: '2', name: 'Password', type: 'password', value: '' }]);
        setCustomPassword("");
        setUseCustomPassword(false);
        setAttachments([]);
        router.refresh();
      } else {
        alert(res.error);
      }
    } catch {
      alert("Failed to encrypt data.");
    } finally {
      setLoading(false);
    }
  };

  // --- VIEW ITEM CLICK ---
  const handleViewItemClick = (item: VaultAny) => {
    setDecryptedContent(null);
    setItemPasswordInput("");
    setDecryptError("");
    setIsResettingCustom(false);
    setCustomResetStep(1);
    setResetAccountPassword("");
    setOpenEditAfterUnlock(false);
    setIsEditing(false);
    setIsConfirmingSave(false);
    setSavePasswordInput("");
    setSaveError("");
    setShowPassword({});

    setActiveItem(item);

    if (!item.isCustomPassword && canUseVaultBiometrics && biometricSettings.autoPromptVault !== false && !lockoutEndTime) {
      void handleBiometricDecrypt(item, false, true);
    }
  };

  // --- EDIT SECRET HANDLERS ---
  const handleStartEdit = () => {
    if (!activeItem || !decryptedContent) return;
    setEditTitle(activeItem.title || "");
    setEditCategory(activeItem.category || "Login");
    setEditWebsite(activeItem.website || "");
    setEditNotes(activeItem.notes || "");
    setEditIconEmoji(activeItem.iconEmoji || "");
    const existingFields = decryptedContent.fields && decryptedContent.fields.length > 0
      ? JSON.parse(JSON.stringify(decryptedContent.fields))
      : [
          { id: '1', name: 'Username', type: 'text', value: '' },
          { id: '2', name: 'Password', type: 'password', value: '' }
        ];
    setEditFields(existingFields);
    setEditAttachments(activeItem.attachments ? JSON.parse(JSON.stringify(activeItem.attachments)) : []);
    setEditUseCustomPassword(!!activeItem.isCustomPassword);
    setEditCustomPassword("");
    setShowEditPassword({});
    setIsConfirmingSave(false);
    setSavePasswordInput("");
    setSaveError("");
    setIsEditing(true);
  };

  const handleEditItemClick = (item: VaultAny) => {
    if (activeItem?._id === item._id && decryptedContent) {
      handleStartEdit();
    } else {
      setDecryptedContent(null);
      setItemPasswordInput("");
      setDecryptError("");
      setIsResettingCustom(false);
      setCustomResetStep(1);
      setResetAccountPassword("");
      setOpenEditAfterUnlock(true);
      setIsEditing(false);
      setIsConfirmingSave(false);
      setSavePasswordInput("");
      setSaveError("");
      setShowPassword({});
      setActiveItem(item);

      if (!item.isCustomPassword && canUseVaultBiometrics && biometricSettings.autoPromptVault !== false && !lockoutEndTime) {
        void handleBiometricDecrypt(item, true, true);
      }
    }
  };

  const addEditField = () => setEditFields([...editFields, { id: Date.now().toString(), name: '', type: 'text', value: '' }]);
  const removeEditField = (id: string) => setEditFields(editFields.filter(f => f.id !== id));
  const updateEditField = (id: string, key: keyof VaultField, value: string) => setEditFields(editFields.map(f => f.id === id ? { ...f, [key]: value } : f));

  const handleUpdateSecret = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeItem) return;
    if (!editTitle.trim()) {
      alert("Please provide a title.");
      return;
    }
    if (editUseCustomPassword && !editCustomPassword && !activeItem.isCustomPassword) {
      alert("Please provide a custom password.");
      return;
    }
    setSavePasswordInput("");
    setShowSavePassword(false);
    setSaveError("");
    setIsConfirmingSave(true);
  };

  const handleConfirmUpdateSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeItem) return;
    if (!savePasswordInput) {
      setSaveError("Password is required to save changes.");
      return;
    }
    setLoading(true);
    setSaveError("");
    try {
      const cleanFields = editFields.filter(f => f.name.trim() !== "");
      const secretObject = { fields: cleanFields };
      const plaintext = JSON.stringify(secretObject);

      const res = await updateVaultItem(activeItem._id, {
        title: editTitle.trim(),
        category: editCategory,
        notes: editNotes.trim(),
        website: editWebsite.trim(),
        iconEmoji: editIconEmoji,
        isCustomPassword: editUseCustomPassword,
        customPasswordPlaintext: editUseCustomPassword && editCustomPassword ? editCustomPassword : undefined,
        plaintextData: plaintext,
        verificationPassword: savePasswordInput,
        attachments: editAttachments.length > 0 ? editAttachments : []
      });

      if (res.success && res.item) {
        setItems(items.map(i => String(i._id) === String(res.item._id) ? res.item : i));
        setActiveItem(res.item);
        setDecryptedContent(secretObject);
        setIsConfirmingSave(false);
        setSavePasswordInput("");
        setIsEditing(false);
        router.refresh();
      } else {
        setSaveError(res.error || "Failed to update item");
      }
    } catch {
      setSaveError("Failed to update vault secret.");
    } finally {
      setLoading(false);
    }
  };

  const handleBiometricDecrypt = async (
    targetItem?: VaultAny,
    shouldOpenEdit?: boolean,
    isAutoPrompt?: boolean
  ) => {
    const itemToUnlock = targetItem || activeItem;
    if (lockoutEndTime || !itemToUnlock || itemToUnlock.isCustomPassword) return;
    setDecryptError("");
    setLoading(true);
    try {
      const challengeRes = await getBiometricAuthChallenge("vault", itemToUnlock._id);
      if (!challengeRes.success || !challengeRes.challenge) {
        throw new Error(challengeRes.error || "Biometrics not enrolled on this account");
      }
      const assertion = await authenticateWithBiometrics({
        challenge: challengeRes.challenge,
        credentialId: challengeRes.credentialId,
        credentialIds: challengeRes.credentialIds,
      });
      if (!assertion.success || !assertion.authData || !assertion.signature) {
        if (isAutoPrompt && (assertion.cancelled || /cancel|notallowederror/i.test(assertion.error || ""))) {
          return;
        }
        throw new Error(assertion.error || "Biometric authentication cancelled");
      }
      const res = await unlockVaultWithBiometrics({
        authData: assertion.authData,
        clientDataJSON: assertion.clientDataJSON || "",
        signature: assertion.signature,
        itemId: itemToUnlock._id,
        credentialId: assertion.credentialId,
      });
      if (!res.success) {
        throw new Error((res as VaultAny).error || "Biometric verification failed");
      }
      const jsonStr = await decryptData(
        itemToUnlock.encryptedData,
        itemToUnlock.iv,
        itemToUnlock.salt,
        res.vaultKey
      );
      const parsed = JSON.parse(jsonStr);
      setDecryptedContent(parsed);
      setFailedAttempts(0);

      const openEdit = shouldOpenEdit !== undefined ? shouldOpenEdit : openEditAfterUnlock;
      if (openEdit) {
        setOpenEditAfterUnlock(false);
        setEditTitle(itemToUnlock.title || "");
        setEditCategory(itemToUnlock.category || "Login");
        setEditWebsite(itemToUnlock.website || "");
        setEditNotes(itemToUnlock.notes || "");
        setEditIconEmoji(itemToUnlock.iconEmoji || "");
        const existingFields = parsed.fields && parsed.fields.length > 0
          ? JSON.parse(JSON.stringify(parsed.fields))
          : [
              { id: '1', name: 'Username', type: 'text', value: '' },
              { id: '2', name: 'Password', type: 'password', value: '' }
            ];
        setEditFields(existingFields);
        setEditAttachments(itemToUnlock.attachments ? JSON.parse(JSON.stringify(itemToUnlock.attachments)) : []);
        setEditUseCustomPassword(!!itemToUnlock.isCustomPassword);
        setEditCustomPassword("");
        setShowEditPassword({});
        setIsEditing(true);
      }
    } catch (err: unknown) {
      const e = err as Error;
      const msg = e.message || "Biometric unlock failed";
      if (!(isAutoPrompt && /cancel|notallowederror/i.test(msg))) {
        setDecryptError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  // --- DECRYPT ITEM ---
  const handleDecryptItem = async (e?: React.FormEvent, itemToDecrypt?: VaultAny, providedVaultKey?: string) => {
    if (e) e.preventDefault();
    if (lockoutEndTime) return;
    setDecryptError("");
    setLoading(true);
    
    const targetItem = itemToDecrypt || activeItem;
    if (!targetItem) return;
    
    try {
      let activeVaultKey = providedVaultKey;

      if (targetItem.isCustomPassword) {
        // Verify custom password with server
        const res = await verifyCustomPassword(targetItem._id, itemPasswordInput);
        if (!res.success) throw new Error("Incorrect custom password");
        activeVaultKey = res.vaultKey; 
      } else {
        if (!activeVaultKey) {
          const res = await unlockVault(itemPasswordInput);
          if (!res.success) throw new Error("Incorrect vault password");
          activeVaultKey = res.vaultKey;
        }
      }

      if (!activeVaultKey) throw new Error("No vault key available");

      // Decrypt using the vault key
      const jsonStr = await decryptData(
        targetItem.encryptedData,
        targetItem.iv,
        targetItem.salt,
        activeVaultKey
      );
      const parsed = JSON.parse(jsonStr);
      setDecryptedContent(parsed);
      setFailedAttempts(0);

      if (openEditAfterUnlock) {
        setOpenEditAfterUnlock(false);
        setEditTitle(targetItem.title || "");
        setEditCategory(targetItem.category || "Login");
        setEditWebsite(targetItem.website || "");
        setEditNotes(targetItem.notes || "");
        setEditIconEmoji(targetItem.iconEmoji || "");
        const existingFields = parsed.fields && parsed.fields.length > 0
          ? JSON.parse(JSON.stringify(parsed.fields))
          : [
              { id: '1', name: 'Username', type: 'text', value: '' },
              { id: '2', name: 'Password', type: 'password', value: '' }
            ];
        setEditFields(existingFields);
        setEditAttachments(targetItem.attachments ? JSON.parse(JSON.stringify(targetItem.attachments)) : []);
        setEditUseCustomPassword(!!targetItem.isCustomPassword);
        setEditCustomPassword("");
        setShowEditPassword({});
        setIsEditing(true);
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (e.message === "No vault key available") return;
      const newAttempts = failedAttempts + 1;
      setFailedAttempts(newAttempts);
      
      if (selfDestructAttempts > 0 && newAttempts >= selfDestructAttempts) {
        await deleteVaultItem(targetItem._id);
        setItems(items.filter(i => i._id !== targetItem._id));
        setActiveItem(null);
        setDecryptError("");
        setFailedAttempts(0);
        return;
      }
      
      if (newAttempts >= maxAttempts) {
        setLockoutEndTime(Date.now() + lockoutSeconds * 1000);
        setRemainingLockoutTime(lockoutSeconds);
        setDecryptError(`Locked for ${lockoutSeconds} seconds.`);
      } else {
        setDecryptError(e.message === "Incorrect custom password" ? "Incorrect custom password." : `Incorrect password. ${selfDestructAttempts > 0 ? (selfDestructAttempts - newAttempts) + ' attempts until destruction.' : (maxAttempts - newAttempts) + ' attempts remaining.'}`);
      }
    } finally {
      setLoading(false);
    }
  };

  // --- RESET CUSTOM / VAULT PASSWORD VIA REAL EMAIL OTP ---
  const handleSendCustomOTP = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLoading(true);
    setDecryptError("");
    try {
      const res = await sendVaultResetOTP();
      if (res.success) {
        setCustomResetStep(2);
        setDecryptError("");
      } else {
        setDecryptError(res.error || "Failed to send verification code.");
      }
    } catch {
      setDecryptError("Network error. Could not send verification code.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetCustomPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDecryptError("");
    if (!customOtpCode.trim()) {
      setDecryptError("Please enter the verification code sent to your email.");
      return;
    }
    if (!resetAccountPassword) {
      setDecryptError("Website account password is required.");
      return;
    }
    if (!newCustomPassword) {
      setDecryptError("New password is required.");
      return;
    }
    setLoading(true);
    try {
      let res;
      if (activeItem.isCustomPassword) {
        res = await resetCustomPassword(activeItem._id, customOtpCode.trim(), resetAccountPassword, newCustomPassword);
      } else {
        res = await resetVaultPassword(customOtpCode.trim(), resetAccountPassword, newCustomPassword);
      }
      
      if (res.success) {
        setIsResettingCustom(false);
        setCustomResetStep(1);
        setItemPasswordInput(newCustomPassword);
        setCustomOtpCode("");
        setResetAccountPassword("");
        setNewCustomPassword("");
        await handleDecryptItem(undefined, activeItem, res.vaultKey);
      } else {
        setDecryptError(res.error || "Failed to reset password.");
      }
    } catch {
      setDecryptError("An error occurred.");
    } finally {
      setLoading(false);
    }
  };

  const confirmDelete = (item: VaultAny) => {
    setItemToDelete(item);
    setDeletePasswordInput("");
    setDeleteError("");
  };

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteError("");
    setLoading(true);

    try {
      if (itemToDelete.isCustomPassword) {
        const res = await verifyCustomPassword(itemToDelete._id, deletePasswordInput);
        if (!res.success) throw new Error("Invalid custom password");
      } else {
        const res = await unlockVault(deletePasswordInput);
        if (!res.success) {
          throw new Error("Invalid vault password");
        }
      }
      
      const res = await deleteVaultItem(itemToDelete._id);
      if (res.success) {
        setItems(items.filter(i => i._id !== itemToDelete._id));
        if (activeItem?._id === itemToDelete._id) {
          setActiveItem(null);
          setDecryptedContent(null);
          setIsEditing(false);
        }
        setItemToDelete(null);
        router.refresh();
      }
    } catch {
      setDeleteError("Incorrect password. Deletion denied.");
    } finally {
      setLoading(false);
    }
  };

  // ---------------- RENDER ---------------- //

  if (!isInitialized) {
    return (
      <div className="w-full max-w-lg mx-auto my-6 sm:my-10 p-5 sm:p-8 bg-surface-container-low border border-surface-variant/40 rounded-3xl shadow-2xl">
        <div className="flex flex-col items-center text-center mb-6 sm:mb-8">
          <div className="w-14 h-14 sm:w-16 sm:h-16 bg-stitch-primary/10 text-stitch-primary rounded-2xl flex items-center justify-center mb-4">
            <ShieldAlert className="w-7 h-7 sm:w-8 sm:h-8" />
          </div>
          <h2 className="text-xl sm:text-2xl font-bold font-headline text-on-surface">Setup Vault Pin / Password</h2>
          <p className="text-xs sm:text-sm text-on-surface-variant mt-2 leading-relaxed">
            Set a master password to lock your vault items. You can reset this password via Email OTP from Settings if you forget it.
          </p>
        </div>
        
        <form onSubmit={handleSetupVault} className="space-y-4" method="POST">
          {errorMsg && <div className="text-xs text-error bg-error/10 p-3 rounded-xl">{errorMsg}</div>}
          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Manageo Account Login Password</label>
            <input required type="password" value={setupAccountPassword} onChange={e => setSetupAccountPassword(e.target.value)} placeholder="Verify your account password" className="w-full px-4 py-3 bg-surface-container border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none focus:ring-1 focus:ring-stitch-primary" />
          </div>
          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Create Vault Password</label>
            <input required type="password" value={setupPassword} onChange={e => setSetupPassword(e.target.value)} className="w-full px-4 py-3 bg-surface-container border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none focus:ring-1 focus:ring-stitch-primary" />
          </div>
          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Confirm Password</label>
            <input required type="password" value={setupConfirmPassword} onChange={e => setSetupConfirmPassword(e.target.value)} className="w-full px-4 py-3 bg-surface-container border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none focus:ring-1 focus:ring-stitch-primary" />
          </div>
          <button type="submit" disabled={loading} className="w-full mt-4 py-3 bg-stitch-primary text-on-primary font-bold rounded-xl hover:bg-primary-fixed hover:text-on-primary-fixed active:scale-[0.99] transition-all disabled:opacity-50 touch-manipulation">
            {loading ? "Saving..." : "Lock Vault"}
          </button>
        </form>
      </div>
    );
  }

  // --- VAULT DASHBOARD (Always Visible) ---
  return (
    <div className="w-full pb-8 sm:pb-6 animate-in fade-in duration-300">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 mb-5 sm:mb-6">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold font-headline text-on-surface tracking-tight">Secure Vault</h1>
          <p className="text-xs sm:text-sm text-on-surface-variant mt-0.5 sm:mt-1">End-to-End Encrypted personal secrets</p>
        </div>
        <button 
          onClick={handleAddSecretClick}
          className="h-11 sm:h-10 px-4 w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl bg-stitch-primary text-on-primary font-bold text-sm shadow-[0_0_20px_rgba(125,211,252,0.25)] hover:bg-primary-fixed hover:text-on-primary-fixed active:scale-[0.98] transition-all touch-manipulation shrink-0"
        >
          <Plus className="w-[18px] h-[18px]" />
          <span>New Secret</span>
        </button>
      </div>

      {/* Search & Category Filter Toolbar */}
      {items.length > 0 && (
        <div className="mb-5 sm:mb-6 space-y-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface-variant pointer-events-none" />
              <input 
                type="text" 
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search secrets by title or category..." 
                className="w-full pl-10 pr-9 h-11 sm:h-10 text-base sm:text-sm rounded-xl bg-surface-container-low/70 backdrop-blur-md text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-stitch-primary transition-all border border-surface-variant/40" 
              />
              {searchQuery && (
                <button 
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1 rounded-md touch-manipulation"
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Category Dropdown (Quick Selector) */}
            <div className="sm:w-56">
              <select 
                value={selectedCategory} 
                onChange={(e) => setSelectedCategory(e.target.value)}
                className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm rounded-xl bg-surface-container-low/70 backdrop-blur-md text-on-surface border border-surface-variant/40 focus:outline-none focus:border-stitch-primary"
              >
                <option value="All">All Categories ({items.length})</option>
                {allCategories.filter(c => c !== "All").map(cat => (
                  <option key={cat} value={cat}>
                    {cat} ({getCategoryCount(cat)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Category Chips / Pills (Smooth horizontal scroll without scrollbar) */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1.5 pt-0.5 no-scrollbar scrollbar-none -mx-3.5 px-3.5 sm:mx-0 sm:px-0">
            {allCategoriesWithItems.map(cat => {
              const count = getCategoryCount(cat);
              const isSelected = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all flex items-center gap-1.5 shrink-0 touch-manipulation ${
                    isSelected
                      ? "bg-stitch-primary text-on-primary shadow-sm"
                      : "bg-surface-container-low text-on-surface-variant hover:text-on-surface hover:bg-surface-container border border-surface-variant/40 active:bg-surface-container"
                  }`}
                >
                  <span>{cat}</span>
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                    isSelected ? "bg-on-primary/20 text-on-primary" : "bg-surface-variant/50 text-on-surface-variant"
                  }`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {filteredItems.map(item => (
          <div 
            key={item._id} 
            className="p-4 sm:p-5 rounded-2xl bg-surface-container-low border border-surface-variant/40 shadow-sm relative group overflow-hidden cursor-pointer hover:border-stitch-primary/50 active:scale-[0.99] transition-all touch-manipulation" 
            onClick={() => handleViewItemClick(item)}
          >
            <div className="absolute -right-6 -top-6 w-24 h-24 bg-surface-variant/20 rounded-full blur-xl pointer-events-none"></div>
            
            <div className="flex items-center justify-between relative z-10 gap-2">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 text-lg ${item.isCustomPassword ? 'bg-warning/10 text-warning' : 'bg-surface-variant/50 text-on-surface-variant'}`}>
                  {item.iconEmoji ? (
                    <span className="text-xl leading-none">{item.iconEmoji}</span>
                  ) : item.isCustomPassword ? (
                    <Key className="w-4 h-4"/>
                  ) : (
                    <KeyRound className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 key={`${item._id}-${item.title}`} translate="no" className="notranslate font-bold text-on-surface text-sm sm:text-base truncate leading-tight">{item.title}</h3>
                  <div className="flex items-center gap-2 mt-1">
                    <p className="text-xs text-on-surface-variant truncate">{item.category}</p>
                    {item.isCustomPassword && (
                      <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-warning/20 text-warning shrink-0">Custom Pass</span>
                    )}
                  </div>
                  {item.website && (
                    <p className="text-[10px] text-stitch-primary/80 truncate mt-0.5">
                      {item.website.replace(/^https?:\/\/(www\.)?/, '')}
                    </p>
                  )}
                  {item.notes && (
                    <p className="text-[10px] text-on-surface-variant/70 truncate mt-0.5 italic">
                      {item.notes.slice(0, 60)}
                    </p>
                  )}
                  <p className="text-[10px] text-on-surface-variant/50 mt-1" suppressHydrationWarning>
                    {item.createdAt ? new Date(item.createdAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ''}
                  </p>
                </div>
              </div>
              
              {/* Action Buttons: ALWAYS visible on mobile, hover on desktop */}
              <div className="flex items-center gap-0.5 sm:gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity shrink-0 ml-1">
                <button 
                  type="button"
                  onClick={(e) => { e.stopPropagation(); handleEditItemClick(item); }} 
                  title="Edit Secret"
                  aria-label={`Edit ${item.title}`}
                  className="p-2 sm:p-1.5 text-on-surface-variant hover:text-stitch-primary active:text-stitch-primary hover:bg-surface-variant/30 active:bg-surface-variant/50 rounded-xl transition-colors touch-manipulation"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
                <button 
                  type="button"
                  onClick={(e) => { e.stopPropagation(); confirmDelete(item); }} 
                  title="Delete Secret"
                  aria-label={`Delete ${item.title}`}
                  className="p-2 sm:p-1.5 text-error/80 hover:text-error active:text-error hover:bg-error/10 active:bg-error/20 rounded-xl transition-colors touch-manipulation"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        ))}
        {items.length > 0 && filteredItems.length === 0 && (
          <div className="col-span-full py-12 flex flex-col items-center justify-center text-on-surface-variant bg-surface-container-low/50 rounded-3xl border border-dashed border-surface-variant">
            <Search className="w-10 h-10 mb-3 opacity-40 text-stitch-primary" />
            <p className="text-sm font-semibold text-on-surface">No matching secrets found</p>
            <p className="text-xs text-on-surface-variant mt-1">
              No items matched {searchQuery ? `"${searchQuery}"` : ""}{searchQuery && selectedCategory !== "All" ? " in " : ""}{selectedCategory !== "All" ? `category "${selectedCategory}"` : ""}.
            </p>
            <button 
              type="button"
              onClick={() => { setSearchQuery(""); setSelectedCategory("All"); }}
              className="mt-4 px-4 py-2 bg-surface-variant/40 hover:bg-surface-variant/60 text-on-surface text-xs font-bold rounded-xl transition-colors"
            >
              Reset Filters
            </button>
          </div>
        )}
        {items.length === 0 && !isAdding && (
          <div className="col-span-full py-12 flex flex-col items-center justify-center text-on-surface-variant bg-surface-container-low/50 rounded-3xl border border-dashed border-surface-variant">
            <ShieldCheck className="w-12 h-12 mb-3 opacity-50" />
            <p className="text-sm font-medium">Your vault is empty.</p>
            <p className="text-xs mt-1">Click &apos;New Secret&apos; to get started.</p>
          </div>
        )}
      </div>

      {/* Add Item Modal */}
      {isAdding && (
        <div className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-hidden">
          <div className="w-full sm:max-w-lg max-w-full bg-surface border-t sm:border border-surface-variant rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] sm:max-h-[88dvh]">
            <div className="p-4 sm:p-5 border-b border-surface-variant flex justify-between items-center bg-surface-container-low shrink-0 relative z-10 shadow-xs">
              <div>
                <h2 className="text-lg sm:text-xl font-bold text-on-surface mb-0.5">Add Secret</h2>
                <p className="text-xs text-on-surface-variant">Data is securely encrypted.</p>
              </div>
              <button onClick={() => setIsAdding(false)} className="p-2 text-on-surface-variant hover:text-on-surface rounded-full hover:bg-surface-variant/20 touch-manipulation" aria-label="Close dialog"><X className="w-5 h-5" /></button>
            </div>
            
            <form id="vault-form" onSubmit={handleCreateSecret} autoComplete="off" className="p-4 sm:p-5 space-y-5 overflow-y-auto flex-1 overscroll-contain scroll-pt-4 pb-28 sm:pb-8 touch-pan-y [webkit-overflow-scrolling:touch]" method="POST">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                <div>
                  <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Title (App/Website)</label>
                  <input required type="text" autoComplete="off" value={newItemTitle} onChange={e => setNewItemTitle(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none" placeholder="e.g. Google Account" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Category</label>
                  <select value={newItemCategory} onChange={e => setNewItemCategory(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none">
                    <option value="Login">Login</option>
                    <option value="Credit Card">Credit Card</option>
                    <option value="Secure Note">Secure Note</option>
                    <option value="Identity">Identity</option>
                    <option value="Server / API">Server / API</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              {/* Website URL & Notes Hint */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                <div>
                  <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Website URL <span className="font-normal opacity-60">(optional)</span></label>
                  <input type="text" autoComplete="off" value={newItemWebsite} onChange={e => setNewItemWebsite(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none" placeholder="https://example.com" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Icon Badge <span className="font-normal opacity-60">(optional)</span></label>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {['🔑','💳','🌐','🔒','📧','🏦','🛡️','📱','💼','🗝️'].map(e => (
                      <button key={e} type="button" onClick={() => setNewItemIconEmoji(newItemIconEmoji === e ? '' : e)}
                        className={`w-8 h-8 rounded-lg text-base flex items-center justify-center transition-all ${newItemIconEmoji === e ? 'bg-stitch-primary/20 ring-2 ring-stitch-primary' : 'bg-surface-container border border-surface-variant/40 hover:bg-surface-variant/30'}`}
                      >{e}</button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Hint / Note <span className="font-normal opacity-60">(unencrypted — visible on item card)</span></label>
                <input type="text" autoComplete="off" value={newItemNotes} onChange={e => setNewItemNotes(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none" placeholder="e.g. Work email, 2FA enabled with Authenticator" />
              </div>

              {/* Dynamic Fields */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-on-surface-variant block">Secret Fields</label>
                  <button type="button" onClick={addField} className="text-xs font-bold text-stitch-primary hover:text-stitch-primary/80 flex items-center gap-1 touch-manipulation p-1"><Plus className="w-3.5 h-3.5" /> Add Field</button>
                </div>
                
                {fields.map((field) => (
                  <div key={field.id} className="flex flex-col gap-2 p-3 bg-surface-container-low border border-surface-variant/30 rounded-xl relative group w-full min-w-0">
                    <div className="flex items-center gap-2 w-full min-w-0">
                      <input 
                        type="text" 
                        autoComplete="off"
                        value={field.name} 
                        onChange={e => updateField(field.id, 'name', e.target.value)} 
                        placeholder="Field Name" 
                        className="min-w-0 flex-1 px-3 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-base sm:text-sm focus:outline-none focus:border-stitch-primary"
                      />
                      <select 
                        value={field.type} 
                        onChange={e => updateField(field.id, 'type', e.target.value as VaultField['type'])}
                        className="w-[90px] sm:w-[105px] shrink-0 px-2 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-base sm:text-sm focus:outline-none focus:border-stitch-primary text-ellipsis"
                      >
                        <option value="text">Text</option>
                        <option value="password">Password</option>
                        <option value="number">Number</option>
                        <option value="textarea">Notes</option>
                      </select>
                      <button type="button" onClick={() => removeField(field.id)} className="p-2 text-on-surface-variant hover:text-error opacity-80 hover:opacity-100 active:opacity-100 transition-opacity touch-manipulation shrink-0" title="Remove field" aria-label="Remove field">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    
                    {field.type === 'textarea' ? (
                      <textarea 
                        value={field.value} 
                        onChange={e => updateField(field.id, 'value', e.target.value)}
                        className="w-full px-3 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-xs sm:text-sm font-mono focus:outline-none focus:border-stitch-primary min-h-[88px] break-all overflow-x-hidden"
                        placeholder="Value..."
                      />
                    ) : (
                      <input 
                        type={field.type === 'password' ? 'password' : 'text'} 
                        autoComplete="off"
                        value={field.value} 
                        onChange={e => updateField(field.id, 'value', e.target.value)}
                        className="w-full px-3 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-base sm:text-sm focus:outline-none focus:border-stitch-primary"
                        placeholder="Value..."
                      />
                    )}
                  </div>
                ))}
              </div>

              {/* Attachments */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Attachments</label>
                <AttachmentUpload
                  multiple
                  folder="manageo/vault"
                  attachments={attachments}
                  onChange={setAttachments}
                  label="Upload documents or images"
                />
              </div>

              {/* Password Section */}
              <div className="p-4 bg-surface-variant/10 rounded-xl border border-surface-variant/30 space-y-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={useCustomPassword} onChange={e => setUseCustomPassword(e.target.checked)} className="rounded border-surface-variant text-warning focus:ring-warning" />
                  <span className="text-sm font-medium text-on-surface">Use an isolated custom password for this item</span>
                </label>
                
                {useCustomPassword ? (
                  <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                    <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Custom Item Password</label>
                    <input required type="password" placeholder="Enter custom password" value={customPassword} onChange={e => setCustomPassword(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-warning/50 rounded-xl text-base sm:text-sm focus:border-warning focus:outline-none" />
                    <p className="text-[10px] text-warning mt-2 leading-tight">This password will only lock this item. You can reset it later via OTP if needed.</p>
                  </div>
                ) : (
                  <p className="text-xs text-on-surface-variant leading-relaxed">
                    This item will use your default Vault Password. You will only need to enter your Vault Password when you want to view this secret later.
                  </p>
                )}
              </div>
            </form>
            
            <div className="p-4 sm:p-5 border-t border-surface-variant flex items-center justify-end gap-2.5 sm:gap-3 bg-surface-container-low/95 backdrop-blur-md shrink-0 relative z-10 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5">
              <button type="button" onClick={() => setIsAdding(false)} className="flex-1 sm:flex-none px-4 py-3 sm:py-2.5 text-sm font-semibold text-on-surface-variant hover:text-on-surface rounded-xl hover:bg-surface-variant/20 transition-colors touch-manipulation">Cancel</button>
              <button form="vault-form" type="submit" disabled={loading} className="flex-1 sm:flex-none px-6 py-3 sm:py-2.5 bg-stitch-primary text-on-primary font-bold rounded-xl text-sm hover:bg-primary-fixed hover:text-on-primary-fixed active:scale-[0.99] disabled:opacity-50 shadow-md transition-all touch-manipulation">Save & Encrypt</button>
            </div>
          </div>
        </div>
      )}

      {/* Decrypt / View / Edit Modal */}
      {activeItem && (
        <div className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-hidden">
          <div className={`w-full ${decryptedContent ? 'sm:max-w-lg' : 'sm:max-w-md'} max-w-full bg-surface border-t sm:border border-surface-variant rounded-t-3xl sm:rounded-3xl shadow-2xl p-4 sm:p-6 relative flex flex-col max-h-[92dvh] sm:max-h-[88dvh] overflow-hidden`}>
            <div className="flex items-center justify-between gap-3 mb-4 sm:mb-5 shrink-0 relative z-10">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${activeItem.isCustomPassword ? 'bg-warning/10 text-warning' : 'bg-stitch-primary/10 text-stitch-primary'}`}>
                  {decryptedContent ? (isEditing ? <Edit2 className="w-5 h-5" /> : <Unlock className="w-5 h-5" />) : <Lock className="w-5 h-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <h2
                    key={`${activeItem._id}-${activeItem.title}-${isEditing ? 'edit' : 'view'}`}
                    translate="no"
                    className="notranslate text-base sm:text-lg font-bold text-on-surface truncate"
                  >
                    {isEditing ? `Edit: ${editTitle.trim() || activeItem.title}` : activeItem.title}
                  </h2>
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className="text-xs text-on-surface-variant truncate">
                      {isEditing 
                        ? "Editing Secret" 
                        : (decryptedContent ? "Unlocked" : (isResettingCustom ? "Reset Password" : "Locked Securely"))}
                    </p>
                    {activeItem.isCustomPassword && (
                      <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-warning/20 text-warning shrink-0">Custom Pass</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                {decryptedContent && !isEditing && (
                  <button 
                    type="button" 
                    onClick={handleStartEdit} 
                    title="Edit Secret"
                    aria-label="Edit Secret"
                    className="px-2.5 sm:px-3 py-1.5 text-xs font-bold bg-stitch-primary/10 hover:bg-stitch-primary/20 text-stitch-primary rounded-xl transition-colors flex items-center gap-1.5 touch-manipulation"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Edit</span>
                  </button>
                )}
                {/* Delete button in Modal Header */}
                <button
                  type="button"
                  onClick={() => confirmDelete(activeItem)}
                  title="Delete Secret"
                  aria-label="Delete Secret"
                  className="p-1.5 sm:p-2 text-on-surface-variant hover:text-error active:text-error hover:bg-error/10 active:bg-error/20 rounded-xl transition-colors touch-manipulation"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button 
                  type="button" 
                  onClick={() => {
                    setActiveItem(null);
                    setDecryptedContent(null);
                    setIsResettingCustom(false);
                    setCustomResetStep(1);
                    setIsEditing(false);
                    setOpenEditAfterUnlock(false);
                    setIsConfirmingSave(false);
                    setSavePasswordInput("");
                    setSaveError("");
                    setShowPassword({});
                  }} 
                  className="p-1.5 sm:p-2 text-on-surface-variant hover:text-on-surface rounded-xl hover:bg-surface-variant/20 transition-colors touch-manipulation"
                  aria-label="Close dialog"
                >
                  <X className="w-5 h-5"/>
                </button>
              </div>
            </div>

            {!decryptedContent && !isResettingCustom && (
              <div className="space-y-3">
                {canUseVaultBiometrics && !activeItem.isCustomPassword && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleBiometricDecrypt(activeItem, openEditAfterUnlock, false)}
                      disabled={loading || !!lockoutEndTime}
                      className="w-full h-11 py-2.5 bg-surface-container hover:bg-surface-container-high border border-stitch-primary/30 text-stitch-primary font-semibold rounded-xl text-xs flex items-center justify-center gap-2 transition-all shadow-sm disabled:opacity-50"
                    >
                      {loading ? (
                        <Loader2 className="w-4 h-4 animate-spin text-stitch-primary" />
                      ) : (
                        <Fingerprint className="w-4 h-4 text-stitch-primary" />
                      )}
                      <span>Unlock with Biometrics / Device Lock</span>
                    </button>
                    <div className="relative flex py-0.5 items-center">
                      <div className="flex-grow border-t border-surface-container-highest"></div>
                      <span className="flex-shrink mx-2 text-[10px] uppercase font-bold text-on-surface-variant tracking-wider">
                        Or use password
                      </span>
                      <div className="flex-grow border-t border-surface-container-highest"></div>
                    </div>
                  </>
                )}
              <form onSubmit={handleDecryptItem} className="space-y-4" method="POST">
                {decryptError && <div className="text-xs text-error bg-error/10 p-2.5 rounded-lg leading-tight">{decryptError}</div>}
                {lockoutEndTime && (
                  <div className="text-xs text-error font-medium flex justify-center py-2 bg-error/10 rounded-lg animate-pulse">
                    Locked. Try again in {remainingLockoutTime}s
                  </div>
                )}
                <div>
                  <input 
                    ref={unlockInputRef}
                    autoFocus={shouldAutoFocus() && !(canUseVaultBiometrics && !activeItem.isCustomPassword && biometricSettings.autoPromptVault !== false)}
                    required 
                    type="password" 
                    placeholder={activeItem.isCustomPassword ? "Enter Custom Password" : "Enter Vault Password"} 
                    disabled={!!lockoutEndTime || loading} 
                    value={itemPasswordInput} 
                    onChange={e => setItemPasswordInput(e.target.value)} 
                    className="w-full px-4 py-3 bg-surface-container-low border border-warning/50 rounded-xl text-base sm:text-sm focus:border-warning focus:outline-none disabled:opacity-50" 
                  />
                </div>
                <button type="submit" disabled={loading || !!lockoutEndTime} className="w-full h-12 sm:h-11 py-3 bg-amber-400 text-slate-950 font-bold rounded-xl text-sm hover:opacity-90 active:scale-[0.99] disabled:opacity-50 transition-all touch-manipulation">
                  {lockoutEndTime ? "Locked" : "Decrypt"}
                </button>
                <div className="text-center mt-2">
                  <button type="button" onClick={() => setIsResettingCustom(true)} className="text-xs font-medium text-on-surface-variant hover:text-warning touch-manipulation py-1">Forgot Password?</button>
                </div>
              </form>
              </div>
            )}

            {!decryptedContent && isResettingCustom && (
              <div className="space-y-4">
                {customResetStep === 1 ? (
                  <form onSubmit={handleSendCustomOTP} className="space-y-4" method="POST">
                    <p className="text-xs text-on-surface-variant leading-relaxed">
                      We will send a real 6-digit verification code to your registered email to verify your identity.
                    </p>
                    {decryptError && <div className="text-xs text-error bg-error/10 p-2 rounded-lg leading-tight">{decryptError}</div>}
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setIsResettingCustom(false)} className="flex-1 py-2.5 text-on-surface-variant text-sm hover:bg-surface-variant/20 rounded-xl touch-manipulation">Cancel</button>
                      <button type="submit" disabled={loading} className="flex-1 py-2.5 bg-amber-400 text-slate-950 font-bold rounded-xl text-sm hover:opacity-90 active:scale-[0.99] disabled:opacity-50 touch-manipulation">
                        {loading ? "Sending Code..." : "Send OTP"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleResetCustomPasswordSubmit} className="space-y-4" method="POST">
                    {decryptError && <div className="text-xs text-error bg-error/10 p-2 rounded-lg leading-tight">{decryptError}</div>}
                    <div>
                      <div className="flex justify-between items-center mb-1">
                        <label className="text-[11px] font-medium text-on-surface-variant">Email Verification Code</label>
                        <button 
                          type="button" 
                          onClick={() => handleSendCustomOTP()} 
                          disabled={loading}
                          className="text-[11px] text-stitch-primary hover:underline font-medium touch-manipulation"
                        >
                          Resend Code
                        </button>
                      </div>
                      <input required type="text" maxLength={6} placeholder="Enter 6-digit code" value={customOtpCode} onChange={e => setCustomOtpCode(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-warning/50 rounded-xl text-base sm:text-sm focus:border-warning focus:outline-none mb-3 tracking-widest font-mono" />
                      <input required type="password" placeholder="Website Account Password" value={resetAccountPassword} onChange={e => setResetAccountPassword(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-warning/50 rounded-xl text-base sm:text-sm focus:border-warning focus:outline-none mb-3" />
                      <input required type="password" placeholder={activeItem.isCustomPassword ? "New Custom Password" : "New Vault Password"} value={newCustomPassword} onChange={e => setNewCustomPassword(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-warning/50 rounded-xl text-base sm:text-sm focus:border-warning focus:outline-none" />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => { setIsResettingCustom(false); setCustomResetStep(1); }} className="flex-1 py-2.5 text-on-surface-variant text-sm hover:bg-surface-variant/20 rounded-xl touch-manipulation">Cancel</button>
                      <button type="submit" disabled={loading} className="flex-1 py-2.5 bg-amber-400 text-slate-950 font-bold rounded-xl text-sm hover:opacity-90 active:scale-[0.99] disabled:opacity-50 touch-manipulation">
                        {loading ? "Resetting..." : "Reset & Open"}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {decryptedContent && !isEditing && (
              <div className="w-full flex flex-col flex-1 min-h-0 overflow-hidden">
                <div className="overflow-y-auto overflow-x-hidden pr-1 flex-1 min-h-0 space-y-4 overscroll-contain pb-1">
                  {(activeItem.imageId || activeItem.imageUrl) && (() => {
                    const legacySrc = buildAssetProxyUrl(activeItem.imageId, activeItem.imageUrl, { resourceType: "image" });
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewModalFile({
                            title: activeItem.title || "Vault Image",
                            url: legacySrc,
                            fallbackUrl: activeItem.imageUrl,
                            resourceType: "image",
                          })
                        }
                        className="block w-full rounded-xl overflow-hidden border border-surface-variant/40 bg-surface-container-low hover:border-stitch-primary transition-colors cursor-pointer"
                        title="Click to zoom & preview"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={legacySrc}
                          alt="Secret Attachment"
                          onError={(e) => {
                            const target = e.currentTarget;
                            if (activeItem.imageUrl && target.src !== activeItem.imageUrl) {
                              target.src = activeItem.imageUrl;
                            }
                          }}
                          className="w-full h-auto object-contain max-h-48"
                        />
                      </button>
                    );
                  })()}
                  {activeItem.attachments && activeItem.attachments.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[10px] uppercase font-bold text-on-surface-variant">Attachments</p>
                      <div className="flex flex-wrap gap-2">
                        {activeItem.attachments.map((att: VaultAny, idx: number) => {
                          const resType = normalizeAssetResourceType(att.resourceType, att.originalFilename || att.url);
                          const src = buildAssetProxyUrl(att.publicId, att.url, {
                            resourceType: resType,
                            filename: att.originalFilename || att.url,
                          });
                          const isImg = isImageAsset(att);
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() =>
                                setPreviewModalFile({
                                  title: att.originalFilename || `Attachment ${idx + 1}`,
                                  url: src,
                                  fallbackUrl: att.url,
                                  originalFilename: att.originalFilename,
                                  resourceType: resType,
                                })
                              }
                              className="block border border-surface-variant/40 rounded-xl overflow-hidden hover:border-stitch-primary transition-colors bg-surface-container-low w-20 h-20 sm:w-24 sm:h-24 text-left cursor-pointer"
                              title="Click to preview"
                            >
                              {isImg ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={src}
                                  alt={att.originalFilename || `Attachment ${idx}`}
                                  onError={(e) => {
                                    const target = e.currentTarget;
                                    if (target.src !== att.url && att.url) {
                                      target.src = att.url;
                                    } else {
                                      target.style.display = "none";
                                    }
                                  }}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center text-on-surface-variant hover:text-stitch-primary">
                                  <span className="text-[10px] font-medium break-all line-clamp-2">{att.originalFilename || `File ${idx}`}</span>
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {(activeItem.website || activeItem.notes) && (
                    <div className="p-3 sm:p-3.5 bg-surface-container-low/80 rounded-xl border border-surface-variant/40 space-y-2.5 w-full min-w-0">
                      {activeItem.website && (() => {
                        const safeHref = getSafeWebsiteHref(activeItem.website);
                        return (
                          <div className="min-w-0">
                            <p className="text-[10px] uppercase font-bold text-on-surface-variant mb-1 flex items-center gap-1">
                              <Globe className="w-3 h-3 text-stitch-primary shrink-0" />
                              <span>Website</span>
                            </p>
                            {safeHref ? (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-stitch-primary hover:underline break-all"
                              >
                                <span>{activeItem.website}</span>
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                              </a>
                            ) : (
                              <p translate="no" className="notranslate text-xs sm:text-sm text-on-surface break-all">
                                {activeItem.website}
                              </p>
                            )}
                          </div>
                        );
                      })()}
                      {activeItem.notes && (
                        <div className="min-w-0">
                          <p className="text-[10px] uppercase font-bold text-on-surface-variant mb-1">Hint / Note</p>
                          <p translate="no" className="notranslate text-xs sm:text-sm text-on-surface-variant whitespace-pre-wrap break-words leading-relaxed">
                            {activeItem.notes}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-3 animate-in fade-in zoom-in-95 duration-200">
                    {(decryptedContent.fields || []).map((field: VaultField) => (
                      <div key={field.id} className="p-3 sm:p-3.5 bg-surface-container-low rounded-xl border border-surface-variant/40 w-full min-w-0 overflow-hidden">
                        {field.type === 'textarea' ? (
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <p translate="no" className="notranslate text-[10px] uppercase font-bold text-on-surface-variant break-words min-w-0">
                                {field.name}
                              </p>
                              <button
                                type="button"
                                onClick={() => handleCopy(field.value, field.id)}
                                className="text-stitch-primary hover:text-stitch-primary/80 active:scale-95 shrink-0 p-1 touch-manipulation"
                                title="Copy value"
                              >
                                {copiedField === field.id ? <span className="text-xs font-bold text-success">Copied!</span> : <Copy className="w-4 h-4" />}
                              </button>
                            </div>
                            <pre translate="no" className="notranslate text-xs sm:text-sm font-mono text-on-surface whitespace-pre-wrap break-all leading-relaxed w-full min-w-0 overflow-x-hidden">
                              {field.value}
                            </pre>
                          </div>
                        ) : (
                          <div className="min-w-0">
                            <p translate="no" className="notranslate text-[10px] uppercase font-bold text-on-surface-variant mb-1 break-words">
                              {field.name}
                            </p>
                            <div className="flex items-start justify-between gap-2 min-w-0">
                              <div className="flex items-start gap-2 min-w-0 flex-1">
                                <p
                                  translate="no"
                                  className={`notranslate text-sm font-medium text-on-surface min-w-0 flex-1 ${
                                    field.type === 'password' && !showPassword[field.id]
                                      ? 'truncate font-mono'
                                      : 'whitespace-pre-wrap break-all'
                                  } ${field.type === 'password' || field.type === 'number' ? 'font-mono' : ''}`}
                                >
                                  {field.type === 'password' && !showPassword[field.id] ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' : field.value}
                                </p>
                                {field.type === 'password' && (
                                  <button type="button" onClick={() => setShowPassword(p => ({ ...p, [field.id]: !p[field.id] }))} className="text-on-surface-variant hover:text-on-surface shrink-0 p-1 touch-manipulation" title={showPassword[field.id] ? "Hide password" : "Show password"}>
                                    {showPassword[field.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                  </button>
                                )}
                              </div>
                              <button type="button" onClick={() => handleCopy(field.value, field.id)} className="text-stitch-primary hover:text-stitch-primary/80 active:scale-95 shrink-0 p-1 touch-manipulation" title="Copy value">
                                {copiedField === field.id ? <span className="text-xs font-bold text-success">Copied!</span> : <Copy className="w-4 h-4" />}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Vault Item Metadata Timestamps */}
                  <div className="pt-3 border-t border-surface-variant/30 flex items-center justify-between text-[11px] text-on-surface-variant/60" suppressHydrationWarning>
                    <span>Added {activeItem?.createdAt ? new Date(activeItem.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</span>
                    {activeItem?.updatedAt && activeItem.updatedAt !== activeItem.createdAt && (
                      <span>Updated {new Date(activeItem.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                    )}
                  </div>
                </div>

                <div className="mt-4 pt-3.5 sm:mt-5 sm:pt-4 border-t border-surface-variant flex items-center justify-between gap-2 shrink-0 relative z-10 bg-surface pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:pb-0">
                  <button 
                    type="button" 
                    onClick={() => confirmDelete(activeItem)} 
                    className="px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-error hover:bg-error/10 active:bg-error/20 rounded-xl transition-colors flex items-center gap-1.5 touch-manipulation"
                    title="Delete Secret"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete</span>
                  </button>
                  <div className="flex items-center gap-2">
                    <button 
                      type="button" 
                      onClick={() => { setActiveItem(null); setDecryptedContent(null); }} 
                      className="px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-on-surface-variant hover:text-on-surface transition-colors touch-manipulation"
                    >
                      Close
                    </button>
                    <button 
                      type="button" 
                      onClick={handleStartEdit} 
                      className="px-4 py-2.5 bg-stitch-primary text-on-primary font-bold rounded-xl text-xs sm:text-sm hover:bg-primary-fixed hover:text-on-primary-fixed active:scale-[0.99] transition-all flex items-center gap-1.5 shadow-sm touch-manipulation"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                      <span>Edit Secret</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {decryptedContent && isEditing && (
              <form onSubmit={handleUpdateSecret} autoComplete="off" className="w-full flex flex-col overflow-hidden space-y-4 flex-1 min-h-0" method="POST">
                <div className="overflow-y-auto overflow-x-hidden pr-1 flex-1 space-y-4 sm:space-y-5 overscroll-contain scroll-pt-4 pb-24 sm:pb-6 touch-pan-y [webkit-overflow-scrolling:touch]">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                    <div>
                      <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Title (App/Website)</label>
                      <input 
                        required 
                        type="text" 
                        autoComplete="off"
                        value={editTitle} 
                        onChange={e => setEditTitle(e.target.value)} 
                        className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none" 
                        placeholder="e.g. Gmail 3006" 
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Category</label>
                      <select 
                        value={editCategory} 
                        onChange={e => setEditCategory(e.target.value)} 
                        className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none"
                      >
                        <option value="Login">Login</option>
                        <option value="Credit Card">Credit Card</option>
                        <option value="Secure Note">Secure Note</option>
                        <option value="Identity">Identity</option>
                        <option value="Server / API">Server / API</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                  </div>

                  {/* Website URL & Notes Hint */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                    <div>
                      <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Website URL <span className="font-normal opacity-60">(optional)</span></label>
                      <input type="text" autoComplete="off" value={editWebsite} onChange={e => setEditWebsite(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none" placeholder="https://example.com" />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Icon Badge <span className="font-normal opacity-60">(optional)</span></label>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {['🔑','💳','🌐','🔒','📧','🏦','🛡️','📱','💼','🗝️'].map(e => (
                          <button key={e} type="button" onClick={() => setEditIconEmoji(editIconEmoji === e ? '' : e)}
                            className={`w-8 h-8 rounded-lg text-base flex items-center justify-center transition-all ${editIconEmoji === e ? 'bg-stitch-primary/20 ring-2 ring-stitch-primary' : 'bg-surface-container border border-surface-variant/40 hover:bg-surface-variant/30'}`}
                          >{e}</button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Hint / Note <span className="font-normal opacity-60">(unencrypted — visible on item card)</span></label>
                    <input type="text" autoComplete="off" value={editNotes} onChange={e => setEditNotes(e.target.value)} className="w-full px-4 py-2.5 bg-surface-container-low border border-surface-variant/50 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none" placeholder="e.g. Work email, 2FA enabled" />
                  </div>

                  {/* Dynamic Fields */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-on-surface-variant block">Secret Fields</label>
                      <button 
                        type="button" 
                        onClick={addEditField} 
                        className="text-xs font-bold text-stitch-primary hover:text-stitch-primary/80 flex items-center gap-1 touch-manipulation p-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Field
                      </button>
                    </div>

                    <div className="space-y-2.5">
                      {editFields.map((field) => (
                        <div key={field.id} className="flex flex-col gap-2 p-3 bg-surface-container-low border border-surface-variant/30 rounded-xl relative group w-full min-w-0">
                          <div className="flex items-center gap-2 w-full min-w-0">
                            <input 
                              type="text" 
                              autoComplete="off"
                              value={field.name} 
                              onChange={e => updateEditField(field.id, 'name', e.target.value)} 
                              placeholder="Field Name" 
                              className="min-w-0 flex-1 px-3 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-base sm:text-sm focus:outline-none focus:border-stitch-primary"
                            />
                            <select 
                              value={field.type} 
                              onChange={e => updateEditField(field.id, 'type', e.target.value as VaultField['type'])}
                              className="w-[90px] sm:w-[105px] shrink-0 px-2 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-base sm:text-sm focus:outline-none focus:border-stitch-primary text-ellipsis"
                            >
                              <option value="text">Text</option>
                              <option value="password">Password</option>
                              <option value="number">Number</option>
                              <option value="textarea">Notes</option>
                            </select>
                            <button 
                              type="button" 
                              onClick={() => removeEditField(field.id)} 
                              className="p-2 text-on-surface-variant hover:text-error opacity-80 hover:opacity-100 active:opacity-100 transition-opacity touch-manipulation shrink-0"
                              title="Remove field"
                              aria-label="Remove field"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                          
                          {field.type === 'textarea' ? (
                            <textarea 
                              value={field.value} 
                              onChange={e => updateEditField(field.id, 'value', e.target.value)}
                              className="w-full px-3 py-2 bg-surface-container border border-surface-variant/50 rounded-lg text-xs sm:text-sm font-mono focus:outline-none focus:border-stitch-primary min-h-[88px] break-all overflow-x-hidden"
                              placeholder="Value..."
                            />
                          ) : (
                            <div className="relative flex items-center">
                              <input 
                                type={field.type === 'password' && !showEditPassword[field.id] ? 'password' : 'text'} 
                                autoComplete="off"
                                value={field.value} 
                                onChange={e => updateEditField(field.id, 'value', e.target.value)}
                                className={`w-full px-3 py-2 ${field.type === 'password' ? 'pr-9' : ''} bg-surface-container border border-surface-variant/50 rounded-lg text-base sm:text-sm focus:outline-none focus:border-stitch-primary ${field.type === 'password' || field.type === 'number' ? 'font-mono' : ''}`}
                                placeholder="Value..."
                              />
                              {field.type === 'password' && (
                                <button 
                                  type="button" 
                                  onClick={() => setShowEditPassword(p => ({ ...p, [field.id]: !p[field.id] }))} 
                                  className="absolute right-2.5 text-on-surface-variant hover:text-on-surface p-1 touch-manipulation"
                                  tabIndex={-1}
                                  title={showEditPassword[field.id] ? "Hide password" : "Show password"}
                                >
                                  {showEditPassword[field.id] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Attachments */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">Attachments</label>
                    <AttachmentUpload
                      multiple
                      folder="manageo/vault"
                      attachments={editAttachments}
                      onChange={setEditAttachments}
                      label="Upload documents or images"
                    />
                  </div>

                  {/* Custom Password Section */}
                  <div className="p-4 bg-surface-variant/10 rounded-xl border border-surface-variant/30 space-y-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input 
                        type="checkbox" 
                        checked={editUseCustomPassword} 
                        onChange={e => setEditUseCustomPassword(e.target.checked)} 
                        className="rounded border-surface-variant text-warning focus:ring-warning" 
                      />
                      <span className="text-sm font-medium text-on-surface">Use an isolated custom password for this item</span>
                    </label>
                    
                    {editUseCustomPassword && (
                      <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                        <label className="text-xs font-semibold text-on-surface-variant mb-1.5 block">
                          {activeItem.isCustomPassword ? "Change Custom Password (leave blank to keep current)" : "Set Custom Password"}
                        </label>
                        <input 
                          type="password" 
                          placeholder={activeItem.isCustomPassword ? "Enter new custom password (optional)" : "Enter custom password"} 
                          value={editCustomPassword} 
                          onChange={e => setEditCustomPassword(e.target.value)} 
                          className="w-full px-4 py-2.5 bg-surface-container-low border border-warning/50 rounded-xl text-base sm:text-sm focus:border-warning focus:outline-none" 
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-3.5 sm:pt-4 border-t border-surface-variant flex items-center justify-between gap-2 shrink-0 relative z-10 bg-surface pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-0">
                  <button 
                    type="button" 
                    onClick={() => confirmDelete(activeItem)} 
                    className="px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-error hover:bg-error/10 active:bg-error/20 rounded-xl transition-colors flex items-center gap-1.5 touch-manipulation"
                    title="Delete Secret"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button 
                      type="button" 
                      onClick={() => {
                        setIsEditing(false);
                        setEditTitle(activeItem.title || "");
                      }} 
                      disabled={loading}
                      className="px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-on-surface-variant hover:text-on-surface transition-colors touch-manipulation"
                    >
                      Cancel
                    </button>
                    <button 
                      type="submit" 
                      disabled={loading} 
                      className="px-5 py-2.5 bg-stitch-primary text-on-primary font-bold rounded-xl text-xs sm:text-sm hover:bg-primary-fixed hover:text-on-primary-fixed active:scale-[0.99] transition-all disabled:opacity-50 flex items-center gap-2 touch-manipulation"
                    >
                      {loading ? "Saving..." : "Save Changes"}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Confirm Save Changes Modal */}
      {isConfirmingSave && activeItem && (
        <div className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-hidden">
          <div className="w-full sm:max-w-sm max-w-full bg-surface border-t sm:border border-surface-variant rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 sm:p-6 relative pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6">
            <button
              type="button"
              onClick={() => {
                if (!loading) {
                  setIsConfirmingSave(false);
                  setSavePasswordInput("");
                  setSaveError("");
                }
              }}
              className="absolute right-4 top-4 p-1.5 text-on-surface-variant hover:text-on-surface rounded-xl touch-manipulation"
              aria-label="Close dialog"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex flex-col items-center text-center mb-5 mt-1 sm:mt-2">
              <div className="w-12 h-12 rounded-2xl flex items-center justify-center bg-stitch-primary/10 text-stitch-primary mb-3">
                <Lock className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-on-surface">Confirm Save Changes</h2>
              <p className="text-xs text-on-surface-variant mt-1 leading-relaxed">
                To save updates to <strong translate="no" className="notranslate">{activeItem.title}</strong>, please enter your{" "}
                {activeItem.isCustomPassword ? "current custom password" : "Master Vault Password"}.
              </p>
            </div>

            <form onSubmit={handleConfirmUpdateSecret} className="space-y-4" method="POST" autoComplete="off">
              {saveError && <div className="text-xs text-error bg-error/10 border border-error/25 p-2.5 rounded-lg leading-tight">{saveError}</div>}
              <div className="relative">
                <input
                  autoFocus={shouldAutoFocus()}
                  required
                  type={showSavePassword ? "text" : "password"}
                  autoComplete="off"
                  placeholder={activeItem.isCustomPassword ? "Current Custom Password" : "Vault Password"}
                  disabled={loading}
                  value={savePasswordInput}
                  onChange={(e) => setSavePasswordInput(e.target.value)}
                  className="w-full px-4 py-3 pr-11 bg-surface-container-low border border-surface-variant/60 rounded-xl text-base sm:text-sm focus:border-stitch-primary focus:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowSavePassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1"
                  title={showSavePassword ? "Hide password" : "Show password"}
                  tabIndex={-1}
                >
                  {showSavePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setIsConfirmingSave(false);
                    setSavePasswordInput("");
                    setSaveError("");
                  }}
                  className="flex-1 py-3 text-sm font-semibold text-on-surface-variant hover:bg-surface-variant/20 rounded-xl transition-colors touch-manipulation disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading || !savePasswordInput}
                  className="flex-1 py-3 bg-stitch-primary text-on-primary font-bold rounded-xl text-sm hover:bg-primary-fixed active:scale-[0.99] disabled:opacity-50 transition-all flex items-center justify-center gap-2 touch-manipulation"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Verify &amp; Save</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {itemToDelete && (
        <div className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-hidden">
          <div className="w-full sm:max-w-sm max-w-full bg-surface border-t sm:border border-surface-variant rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 sm:p-6 relative pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6">
            <button onClick={() => setItemToDelete(null)} className="absolute right-4 top-4 p-1.5 text-on-surface-variant hover:text-on-surface rounded-xl touch-manipulation" aria-label="Close dialog"><X className="w-5 h-5"/></button>
            
            <div className="flex flex-col items-center text-center mb-5 mt-1 sm:mt-2">
              <div className="w-12 h-12 rounded-2xl flex items-center justify-center bg-error/10 text-error mb-3">
                <Trash2 className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-on-surface">Delete Secret</h2>
              <p className="text-xs text-on-surface-variant mt-1 leading-relaxed">
                To permanently delete <strong translate="no" className="notranslate">{itemToDelete.title}</strong>, please verify your {itemToDelete.isCustomPassword ? 'custom' : 'vault'} password.
              </p>
            </div>

            <form onSubmit={handleDelete} className="space-y-4" method="POST">
              {deleteError && <div className="text-xs text-error bg-error/10 p-2.5 rounded-lg leading-tight">{deleteError}</div>}
              <div>
                <input 
                  ref={deleteInputRef}
                  autoFocus={shouldAutoFocus()}
                  required 
                  type="password" 
                  placeholder={itemToDelete.isCustomPassword ? "Enter Custom Password" : "Enter Vault Password"} 
                  disabled={loading} 
                  value={deletePasswordInput} 
                  onChange={e => setDeletePasswordInput(e.target.value)} 
                  className="w-full px-4 py-3 bg-surface-container-low border border-error/30 rounded-xl text-base sm:text-sm focus:border-error focus:outline-none disabled:opacity-50" 
                />
              </div>
              <div className="flex gap-2.5 pt-1">
                <button 
                  type="button" 
                  onClick={() => setItemToDelete(null)} 
                  className="flex-1 py-3 text-sm font-semibold text-on-surface-variant hover:bg-surface-variant/20 rounded-xl transition-colors touch-manipulation"
                >
                  Cancel
                </button>
                <button 
                  type="submit" 
                  disabled={loading} 
                  className="flex-1 py-3 bg-error text-on-error font-bold rounded-xl text-sm hover:opacity-90 active:scale-[0.99] disabled:opacity-50 transition-all touch-manipulation"
                >
                  {loading ? "Deleting..." : "Verify & Delete"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <FilePreviewModal
        isOpen={!!previewModalFile}
        onClose={() => setPreviewModalFile(null)}
        file={previewModalFile}
      />
    </div>
  );
}













