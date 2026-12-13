import * as SecureStore from "expo-secure-store";
import type {
  ActiveCallDTO,
  AiIncidentCallDTO,
  CallHistoryDTO,
  CommAttachment,
  CommConversationDTO,
  CommMessageDTO,
  CommSettingsDTO,
  CommUser,
  CommUserSummary,
  GroupPermissionsDTO,
} from "../types/comm";
import type {
  AiConversationDTO,
  AiMessageDTO,
  CustomFieldDTO,
  CustomRecordDTO,
  CustomSectionDTO,
  DocumentDTO,
  FinanceAccountDTO,
  FinanceTransactionDTO,
  FinancialReminderDTO,
  IdeaDTO,
  InvestmentDTO,
  InvoiceDTO,
  NoteDTO,
  NoteGroupDTO,
  NotificationDTO,
  RoutineDTO,
  SupportTicketDTO,
  TaskDTO,
  TrashItemDTO,
  UpgradeRequestDTO,
  VaultItemDTO,
  WorkspaceDTO,
} from "../types/manageo";
import { extractMeetRoomCode } from "../utils/format";

export { extractMeetRoomCode };

export const PRODUCTION_API_URL = "https://manageo.axiomixs.com";

const TOKEN_STORE_KEY = "manageo_mobile_jwt";
const SERVER_URL_STORE_KEY = "manageo_mobile_api_url";
const DEFAULT_BASE_URL =
  (typeof process !== "undefined" && process.env?.EXPO_PUBLIC_API_URL) || PRODUCTION_API_URL;

const memoryStore = new Map<string, string>();
let cachedToken: string | null = null;
let cachedBaseUrl: string = normalizeBaseUrl(DEFAULT_BASE_URL);

function isLocalOrLanUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
    url
  );
}

export function normalizeBaseUrl(raw?: string | null): string {
  const cleaned = (raw || "").trim().replace(/\/+$/, "");
  if (!cleaned) return PRODUCTION_API_URL;
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  return `http://${cleaned}`;
}

async function secureGet(key: string): Promise<string | null> {
  try {
    if (typeof SecureStore?.getItemAsync === "function") {
      return await SecureStore.getItemAsync(key);
    }
  } catch {
    // Fallback to in-memory storage in non-native/Jest environments
  }
  return memoryStore.get(key) ?? null;
}

async function secureSet(key: string, value: string): Promise<void> {
  memoryStore.set(key, value);
  try {
    if (typeof SecureStore?.setItemAsync === "function") {
      await SecureStore.setItemAsync(key, value);
    }
  } catch {
    // Fallback already stored in memoryStore
  }
}

async function secureDelete(key: string): Promise<void> {
  memoryStore.delete(key);
  try {
    if (typeof SecureStore?.deleteItemAsync === "function") {
      await SecureStore.deleteItemAsync(key);
    }
  } catch {
    // Ignore non-native fallback cleanup
  }
}

const ACTIVE_WS_STORE_KEY = "manageo_mobile_workspace_id";
let cachedWorkspaceId: string | null = null;

export function getActiveWorkspaceId(): string | null {
  return cachedWorkspaceId;
}

export async function setActiveWorkspaceId(workspaceId: string | null): Promise<void> {
  cachedWorkspaceId = workspaceId ? workspaceId.trim() : null;
  if (cachedWorkspaceId) {
    await secureSet(ACTIVE_WS_STORE_KEY, cachedWorkspaceId);
  } else {
    await secureDelete(ACTIVE_WS_STORE_KEY);
  }
}

export async function hydrateAuthStorage(): Promise<{ token: string | null; baseUrl: string }> {
  const [storedToken, storedUrl, storedWs] = await Promise.all([
    secureGet(TOKEN_STORE_KEY),
    secureGet(SERVER_URL_STORE_KEY),
    secureGet(ACTIVE_WS_STORE_KEY),
  ]);
  cachedToken = storedToken;
  cachedWorkspaceId = storedWs;
  if (storedUrl) {
    const normalized = normalizeBaseUrl(storedUrl);
    if (!isLocalOrLanUrl(normalized)) {
      cachedBaseUrl = normalized;
    } else {
      cachedBaseUrl = normalizeBaseUrl(DEFAULT_BASE_URL);
      void secureDelete(SERVER_URL_STORE_KEY);
    }
  } else {
    cachedBaseUrl = normalizeBaseUrl(DEFAULT_BASE_URL);
  }
  return { token: cachedToken, baseUrl: cachedBaseUrl };
}

export function getBaseUrl(): string {
  return cachedBaseUrl;
}

export async function setBaseUrl(url: string): Promise<string> {
  const normalized = normalizeBaseUrl(url);
  cachedBaseUrl = normalized;
  await secureSet(SERVER_URL_STORE_KEY, normalized);
  return normalized;
}

export function getAuthToken(): string | null {
  return cachedToken;
}

export async function setAuthToken(token: string | null): Promise<void> {
  cachedToken = token;
  if (token) {
    await secureSet(TOKEN_STORE_KEY, token);
  } else {
    await secureDelete(TOKEN_STORE_KEY);
  }
}

export function resolveAssetUrl(baseUrl: string, pathOrUrl?: string | null): string {
  if (!pathOrUrl) return "";
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("preset:")) {
    return trimmed;
  }
  const cleanBase = normalizeBaseUrl(baseUrl);
  const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${cleanBase}${cleanPath}`;
}

export function getAssetAuthHeaders(): Record<string, string> | undefined {
  return cachedToken ? { Authorization: `Bearer ${cachedToken}` } : undefined;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  options: { skipAuth?: boolean } = {}
): Promise<T> {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${cachedBaseUrl}${cleanPath}`;
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };

  if (!options.skipAuth && cachedToken) {
    headers.Authorization = `Bearer ${cachedToken}`;
  }
  if (!options.skipAuth && cachedWorkspaceId && !headers["X-Active-Workspace-Id"]) {
    headers["X-Active-Workspace-Id"] = cachedWorkspaceId;
  }
  if (init.body && !(init.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof json.error === "string" && json.error
        ? json.error
        : `Request failed with status ${res.status}`;
    throw new ApiError(errMsg, res.status);
  }

  return json as T;
}

// --- Auth ---

export async function login(
  email: string,
  password: string
): Promise<{ token: string; user: CommUser }> {
  const data = await apiFetch<{ token: string; user: CommUser }>(
    "/api/comm/mobile-auth",
    {
      method: "POST",
      body: JSON.stringify({ email: email.trim(), password }),
    },
    { skipAuth: true }
  );
  await setAuthToken(data.token);
  return data;
}

export async function logout(): Promise<void> {
  await setAuthToken(null);
}

export async function getMe(): Promise<{ user: CommUser }> {
  return apiFetch<{ user: CommUser }>("/api/comm/mobile-auth");
}

// --- Conversations ---

export async function getConversations(): Promise<CommConversationDTO[]> {
  const data = await apiFetch<{ conversations: CommConversationDTO[] }>("/api/comm/conversations");
  return data.conversations || [];
}

export async function createDirectChat(
  targetUserId: string,
  introMessage?: string
): Promise<{ conversation: CommConversationDTO; message?: CommMessageDTO }> {
  return apiFetch("/api/comm/conversations", {
    method: "POST",
    body: JSON.stringify({
      type: "direct",
      targetUserId,
      ...(introMessage?.trim() ? { introMessage: introMessage.trim() } : {}),
    }),
  });
}

export async function createGroupChat(payload: {
  name: string;
  description?: string;
  memberIds: string[];
  avatarColor?: string;
  groupPermissions?: Partial<GroupPermissionsDTO>;
}): Promise<{ conversation: CommConversationDTO }> {
  return apiFetch("/api/comm/conversations", {
    method: "POST",
    body: JSON.stringify({
      type: "group",
      ...payload,
    }),
  });
}

export interface UpdateConversationPatch {
  name?: string;
  description?: string;
  addMemberIds?: string[];
  removeMemberId?: string;
  leaveGroup?: boolean;
  muted?: boolean;
  pinned?: boolean;
  archived?: boolean;
  requestAction?: "accept" | "decline";
  groupPermissions?: Partial<GroupPermissionsDTO>;
  updateMemberRole?: { userId: string; role: "admin" | "member" };
}

export async function updateConversation(
  id: string,
  patch: UpdateConversationPatch
): Promise<{ conversation?: CommConversationDTO; deleted?: boolean }> {
  return apiFetch(`/api/comm/conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function clearChat(id: string): Promise<{ cleared: boolean; modifiedCount: number }> {
  return apiFetch(`/api/comm/conversations/${encodeURIComponent(id)}/clear`, {
    method: "POST",
  });
}

// --- Messages ---

export async function getMessages(
  id: string,
  opts?: { cursor?: string; q?: string; mediaOnly?: boolean; pinnedOnly?: boolean; limit?: number }
): Promise<{ messages: CommMessageDTO[]; hasMore: boolean; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (opts?.cursor) params.set("cursor", opts.cursor);
  if (opts?.q) params.set("q", opts.q);
  if (opts?.mediaOnly) params.set("mediaOnly", "1");
  if (opts?.pinnedOnly) params.set("pinnedOnly", "1");
  if (opts?.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  return apiFetch(`/api/comm/conversations/${encodeURIComponent(id)}/messages${qs ? `?${qs}` : ""}`);
}

export async function sendMessage(
  id: string,
  payload: {
    content?: string;
    attachments?: CommAttachment[];
    replyToMessageId?: string;
    viewOnce?: boolean;
  }
): Promise<{ message: CommMessageDTO }> {
  return apiFetch(`/api/comm/conversations/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function openViewOnceMessage(
  conversationId: string,
  messageId: string
): Promise<{ attachments: CommAttachment[]; openedAt: string; message: CommMessageDTO }> {
  return apiFetch(
    `/api/comm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/view-once`,
    {
      method: "POST",
    }
  );
}

export async function editMessage(
  conversationId: string,
  messageId: string,
  content: string
): Promise<{ message: CommMessageDTO }> {
  return apiFetch(
    `/api/comm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ content }),
    }
  );
}

export async function reactToMessage(
  conversationId: string,
  messageId: string,
  emoji: string
): Promise<{ message: CommMessageDTO }> {
  return apiFetch(
    `/api/comm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ emoji }),
    }
  );
}

export async function pinMessage(
  conversationId: string,
  messageId: string,
  pinned: boolean
): Promise<{ message: CommMessageDTO }> {
  return apiFetch(
    `/api/comm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ pinned }),
    }
  );
}

export async function deleteMessage(
  conversationId: string,
  messageId: string,
  scope: "me" | "everyone" = "everyone"
): Promise<{ success: boolean; scope: "me" | "everyone" }> {
  return apiFetch(
    `/api/comm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}?scope=${scope}`,
    {
      method: "DELETE",
    }
  );
}

export async function markRead(id: string): Promise<{ success: boolean; readAt: string }> {
  return apiFetch(`/api/comm/conversations/${encodeURIComponent(id)}/read`, {
    method: "POST",
  });
}

export async function sendTyping(id: string, isTyping: boolean): Promise<{ success: boolean }> {
  return apiFetch(`/api/comm/conversations/${encodeURIComponent(id)}/typing`, {
    method: "POST",
    body: JSON.stringify({ isTyping }),
  });
}

// --- File Uploads ---

export async function uploadChatFile(
  fileUri: string,
  filename: string,
  mimeType: string
): Promise<CommAttachment> {
  const formData = new FormData();
  formData.append("file", {
    uri: fileUri,
    name: filename || "attachment",
    type: mimeType || "application/octet-stream",
  } as unknown as Blob);
  formData.append("filename", filename || "attachment");

  return apiFetch<CommAttachment>("/api/comm/upload", {
    method: "POST",
    body: formData,
  });
}

export async function deleteDraftUpload(
  publicId: string,
  resourceType?: string
): Promise<{ deleted: boolean }> {
  const qs = `publicId=${encodeURIComponent(publicId)}${
    resourceType ? `&resourceType=${encodeURIComponent(resourceType)}` : ""
  }`;
  return apiFetch(`/api/comm/upload?${qs}`, {
    method: "DELETE",
  });
}

// --- Preferences & Ringtones ---

export async function getPreferences(): Promise<{ commSettings: CommSettingsDTO }> {
  return apiFetch("/api/comm/preferences");
}

export async function updatePreferences(
  patch: Partial<Pick<CommSettingsDTO, "ringtone" | "ringtoneVolume" | "muteMessageChime">>
): Promise<{ commSettings: CommSettingsDTO }> {
  return apiFetch("/api/comm/preferences", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function uploadCustomRingtone(
  fileUri: string,
  filename: string,
  mimeType: string
): Promise<{ commSettings: CommSettingsDTO }> {
  const formData = new FormData();
  formData.append("file", {
    uri: fileUri,
    name: filename || "custom-ringtone.mp3",
    type: mimeType || "audio/mpeg",
  } as unknown as Blob);
  formData.append("filename", filename || "custom-ringtone.mp3");

  return apiFetch("/api/comm/ringtone-upload", {
    method: "POST",
    body: formData,
  });
}

export async function deleteCustomRingtone(): Promise<{ commSettings: CommSettingsDTO }> {
  return apiFetch("/api/comm/ringtone-upload", {
    method: "DELETE",
  });
}

// --- Users & Blocks ---

export async function getUsers(q = ""): Promise<CommUserSummary[]> {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
  const data = await apiFetch<{ users: CommUserSummary[] }>(`/api/comm/users${qs}`);
  return data.users || [];
}

export async function getBlocks(): Promise<CommUserSummary[]> {
  const data = await apiFetch<{ blockedUsers: CommUserSummary[] }>("/api/comm/blocks");
  return data.blockedUsers || [];
}

export async function blockUser(targetUserId: string, reason?: string): Promise<void> {
  await apiFetch("/api/comm/blocks", {
    method: "POST",
    body: JSON.stringify({ targetUserId, ...(reason ? { reason } : {}) }),
  });
}

export async function unblockUser(targetUserId: string): Promise<void> {
  await apiFetch(`/api/comm/blocks?targetUserId=${encodeURIComponent(targetUserId)}`, {
    method: "DELETE",
  });
}

// --- Calls & Meetings ---

export async function getCalls(): Promise<{
  activeCalls: ActiveCallDTO[];
  history: CallHistoryDTO[];
}> {
  return apiFetch("/api/comm/calls");
}

export async function getCallById(callIdOrCode: string): Promise<{
  call: ActiveCallDTO | null;
  session: {
    id: string;
    roomCode: string;
    conversationId?: string;
    title: string;
    callCategory?: "direct" | "professional";
    agenda?: string;
    mode: "audio" | "video";
    isGroup: boolean;
    hostId: string;
    status: string;
  };
}> {
  return apiFetch(`/api/comm/calls/${encodeURIComponent(callIdOrCode)}`);
}

export async function startCall(payload: {
  conversationId?: string;
  workspaceId?: string;
  mode?: "audio" | "video";
  callCategory?: "direct" | "professional";
  agenda?: string;
  title?: string;
  invitedUserIds?: string[];
  isInstantMeet?: boolean;
  isLocked?: boolean;
  createLinkOnly?: boolean;
}): Promise<{ call: ActiveCallDTO; meetPath: string; reused?: boolean }> {
  return apiFetch("/api/comm/calls", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export type CallActionBody = {
  action:
    | "join"
    | "accept"
    | "connected"
    | "decline"
    | "leave"
    | "end"
    | "media"
    | "reaction"
    | "lock"
    | "kick"
    | "mute_all";
  media?: {
    audioEnabled?: boolean;
    videoEnabled?: boolean;
    screenSharing?: boolean;
    handRaised?: boolean;
  };
  emoji?: string;
  locked?: boolean;
  targetUserId?: string;
};

export async function callAction(
  callIdOrCode: string,
  body: CallActionBody
): Promise<Record<string, unknown> & { call?: ActiveCallDTO | null }> {
  return apiFetch(`/api/comm/calls/${encodeURIComponent(callIdOrCode)}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// --- AI Incidents ---

interface RawIncidentDoc {
  _id: string;
  title: string;
  severity: "critical" | "high" | "warning";
  source: "health_check" | "server_error" | "client_error" | "script" | "manual";
  summary: string;
  diagnosis?: string;
  suggestedFix?: string;
  route?: string;
  metrics?: Record<string, unknown>;
  spokenBriefing?: string;
  voiceLang?: "en-US" | "bn-BD";
  occurrences?: number;
  status?: "open" | "acknowledged" | "resolved";
  createdAt?: string;
}

export async function getIncidents(): Promise<AiIncidentCallDTO[]> {
  try {
    const data = await apiFetch<{ incidents: RawIncidentDoc[] }>("/api/incidents");
    return (data.incidents || [])
      .filter((doc) => doc.status === "open" && (doc.severity === "critical" || doc.severity === "high"))
      .map((doc) => ({
        incidentId: String(doc._id),
        title: doc.title,
        severity: doc.severity,
        source: doc.source,
        summary: doc.summary,
        diagnosis: doc.diagnosis || doc.summary,
        suggestedFix: doc.suggestedFix || "Inspect server logs and recent deployments.",
        route: doc.route,
        metrics: doc.metrics,
        spokenBriefing:
          doc.spokenBriefing ||
          `${doc.severity} incident: ${doc.title}. ${doc.summary}. Diagnosis: ${doc.diagnosis || doc.summary}`,
        voiceLang: doc.voiceLang === "bn-BD" ? "bn-BD" : "en-US",
        occurrences: doc.occurrences || 1,
        createdAt: doc.createdAt || new Date().toISOString(),
        status: doc.status,
      }));
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
      return [];
    }
    throw err;
  }
}

export async function respondIncident(
  incidentId: string,
  action: "acknowledge" | "resolve"
): Promise<void> {
  await apiFetch(`/api/incidents/${encodeURIComponent(incidentId)}`, {
    method: "PATCH",
    body: JSON.stringify({ action }),
  });
}

// --- Full Manageo OS: Auth Registration / Password Recovery ---

export async function sendRegisterOtp(email: string): Promise<{ success: boolean; message?: string }> {
  return apiFetch("/api/auth/register/send-otp", {
    method: "POST",
    body: JSON.stringify({ email: email.trim() }),
  }, { skipAuth: true });
}

export async function registerAccount(payload: {
  name: string;
  email: string;
  password: string;
  otp: string;
  accountType?: string;
}): Promise<{ success: boolean; user?: Record<string, unknown> }> {
  return apiFetch("/api/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  }, { skipAuth: true });
}

export async function requestPasswordReset(email: string): Promise<{ success: boolean; message?: string }> {
  return apiFetch("/api/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email: email.trim() }),
  }, { skipAuth: true });
}

export async function confirmPasswordReset(payload: {
  email: string;
  otp: string;
  newPassword: string;
}): Promise<{ success: boolean; message?: string }> {
  return apiFetch("/api/auth/reset-password", {
    method: "POST",
    body: JSON.stringify(payload),
  }, { skipAuth: true });
}

// --- Bootstrap, Dashboard & Today ---

export async function getBootstrap(): Promise<Record<string, unknown>> {
  return apiFetch("/api/v1/bootstrap");
}

export async function getDashboardSummary(): Promise<Record<string, unknown>> {
  return apiFetch("/api/dashboard/summary");
}

export async function getTodayOverview(tzOffsetMinutes = 0): Promise<Record<string, unknown>> {
  return apiFetch(`/api/dashboard/today?tzOffsetMinutes=${encodeURIComponent(String(tzOffsetMinutes))}`);
}

// --- Tasks ---

export async function getTasks(params?: { status?: string; search?: string }): Promise<TaskDTO[]> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.search) qs.set("search", params.search);
  const query = qs.toString() ? `?${qs.toString()}` : "";
  const data = await apiFetch<{ tasks: TaskDTO[] }>(`/api/tasks${query}`);
  return data.tasks || [];
}

export async function createTask(payload: {
  title: string;
  description?: string;
  priority?: string;
  status?: string;
  dueDate?: string;
}): Promise<TaskDTO> {
  const data = await apiFetch<{ task: TaskDTO }>("/api/tasks", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.task;
}

export async function updateTask(
  taskId: string,
  payload: Partial<TaskDTO>
): Promise<TaskDTO> {
  const data = await apiFetch<{ task: TaskDTO }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  return data.task;
}

export async function deleteTask(taskId: string): Promise<void> {
  await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
}

// --- Notes, Note Groups & Ideas ---

export async function getNoteGroups(): Promise<NoteGroupDTO[]> {
  const data = await apiFetch<{ groups?: NoteGroupDTO[]; noteGroups?: NoteGroupDTO[] }>("/api/note-groups");
  return data.groups || data.noteGroups || [];
}

export async function createNoteGroup(payload: { name: string; color?: string }): Promise<NoteGroupDTO> {
  const data = await apiFetch<{ group: NoteGroupDTO }>("/api/note-groups", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.group;
}

export async function getNotes(groupId?: string): Promise<NoteDTO[]> {
  const query = groupId ? `?groupId=${encodeURIComponent(groupId)}` : "";
  const data = await apiFetch<{ notes: NoteDTO[] }>(`/api/notes${query}`);
  return data.notes || [];
}

export async function createNote(payload: {
  title: string;
  content?: string;
  groupId?: string;
  isPinned?: boolean;
}): Promise<NoteDTO> {
  const data = await apiFetch<{ note: NoteDTO }>("/api/notes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.note;
}

export async function updateNote(noteId: string, payload: Partial<NoteDTO>): Promise<NoteDTO> {
  const data = await apiFetch<{ note: NoteDTO }>(`/api/notes/${encodeURIComponent(noteId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  return data.note;
}

export async function deleteNote(noteId: string): Promise<void> {
  await apiFetch(`/api/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" });
}

export async function getIdeas(): Promise<IdeaDTO[]> {
  const data = await apiFetch<{ ideas: IdeaDTO[] }>("/api/ideas");
  return data.ideas || [];
}

export async function createIdea(payload: {
  title: string;
  description?: string;
  priority?: string;
  status?: string;
}): Promise<IdeaDTO> {
  const data = await apiFetch<{ idea: IdeaDTO }>("/api/ideas", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.idea;
}

export async function deleteIdea(ideaId: string): Promise<void> {
  await apiFetch(`/api/ideas/${encodeURIComponent(ideaId)}`, { method: "DELETE" });
}

// --- Routines ---

export async function getRoutines(): Promise<RoutineDTO[]> {
  const data = await apiFetch<{ routines: RoutineDTO[] }>("/api/routines");
  return data.routines || [];
}

export async function createRoutine(payload: {
  title: string;
  frequency?: string;
  startTime?: string;
  endTime?: string;
}): Promise<RoutineDTO> {
  const data = await apiFetch<{ routine: RoutineDTO }>("/api/routines", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.routine;
}

export async function completeRoutine(routineId: string, itemIndex?: number): Promise<Record<string, unknown>> {
  return apiFetch(`/api/routines/${encodeURIComponent(routineId)}/complete`, {
    method: "POST",
    body: JSON.stringify(typeof itemIndex === "number" ? { itemIndex } : {}),
  });
}

export async function deleteRoutine(routineId: string): Promise<void> {
  await apiFetch(`/api/routines/${encodeURIComponent(routineId)}`, { method: "DELETE" });
}

// --- Documents & Custom Sections ---

export async function getDocuments(): Promise<DocumentDTO[]> {
  const data = await apiFetch<{ documents: DocumentDTO[] }>("/api/documents");
  return data.documents || [];
}

export async function uploadDocumentFile(file: {
  uri: string;
  name: string;
  type: string;
}): Promise<DocumentDTO> {
  const form = new FormData();
  form.append("file", {
    uri: file.uri,
    name: file.name,
    type: file.type,
  } as unknown as Blob);
  const data = await apiFetch<{ document: DocumentDTO }>("/api/documents/upload", {
    method: "POST",
    body: form,
  });
  return data.document;
}

export async function deleteDocument(docId: string): Promise<void> {
  await apiFetch(`/api/documents/${encodeURIComponent(docId)}`, { method: "DELETE" });
}

export async function getCustomSections(): Promise<CustomSectionDTO[]> {
  const data = await apiFetch<{ sections: CustomSectionDTO[] }>("/api/custom-sections");
  return data.sections || [];
}

export async function createCustomSection(payload: {
  name: string;
  description?: string;
  defaultView?: string;
}): Promise<CustomSectionDTO> {
  const data = await apiFetch<{ section: CustomSectionDTO }>("/api/custom-sections", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.section;
}

export async function getCustomSectionRecords(slug: string): Promise<{
  section: CustomSectionDTO;
  fields: CustomFieldDTO[];
  records: CustomRecordDTO[];
}> {
  const [secRes, fieldRes, recRes] = await Promise.all([
    apiFetch<{ section: CustomSectionDTO }>(`/api/custom-sections/${encodeURIComponent(slug)}`),
    apiFetch<{ fields: CustomFieldDTO[] }>(`/api/custom-sections/${encodeURIComponent(slug)}/fields`),
    apiFetch<{ records: CustomRecordDTO[] }>(`/api/custom-sections/${encodeURIComponent(slug)}/records`),
  ]);
  return {
    section: secRes.section,
    fields: fieldRes.fields || [],
    records: recRes.records || [],
  };
}

export async function createCustomRecord(
  slug: string,
  dataPayload: Record<string, unknown>
): Promise<CustomRecordDTO> {
  const data = await apiFetch<{ record: CustomRecordDTO }>(
    `/api/custom-sections/${encodeURIComponent(slug)}/records`,
    {
      method: "POST",
      body: JSON.stringify({ data: dataPayload }),
    }
  );
  return data.record;
}

// --- Finance & Invoices ---

export async function getFinanceOverview(): Promise<{
  accounts: FinanceAccountDTO[];
  transactions: FinanceTransactionDTO[];
  investments: InvestmentDTO[];
  reminders: FinancialReminderDTO[];
  invoices: InvoiceDTO[];
  analytics: Record<string, unknown>;
}> {
  const [accRes, txRes, invRes, remRes, invcRes, anaRes] = await Promise.all([
    apiFetch<{ accounts: FinanceAccountDTO[] }>("/api/finance/accounts"),
    apiFetch<{ transactions: FinanceTransactionDTO[] }>("/api/finance/transactions"),
    apiFetch<{ investments: InvestmentDTO[] }>("/api/finance/investments"),
    apiFetch<{ reminders: FinancialReminderDTO[] }>("/api/finance/reminders"),
    apiFetch<{ invoices: InvoiceDTO[] }>("/api/invoices"),
    apiFetch<Record<string, unknown>>("/api/finance/analytics"),
  ]);
  return {
    accounts: accRes.accounts || [],
    transactions: txRes.transactions || [],
    investments: invRes.investments || [],
    reminders: remRes.reminders || [],
    invoices: invcRes.invoices || [],
    analytics: anaRes || {},
  };
}

export async function createFinanceAccount(payload: {
  name: string;
  type: string;
  balance: number;
  currency?: string;
}): Promise<FinanceAccountDTO> {
  const data = await apiFetch<{ account: FinanceAccountDTO }>("/api/finance/accounts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.account;
}

export async function createFinanceTransaction(payload: {
  accountId: string;
  toAccountId?: string;
  type: "income" | "expense" | "transfer" | "revalue";
  amount: number;
  category?: string;
  description?: string;
  date?: string;
}): Promise<FinanceTransactionDTO> {
  const data = await apiFetch<{ transaction: FinanceTransactionDTO }>("/api/finance/transactions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.transaction;
}

export async function payFinancialReminder(reminderId: string, accountId?: string): Promise<void> {
  await apiFetch(`/api/finance/reminders/${encodeURIComponent(reminderId)}/pay`, {
    method: "POST",
    body: JSON.stringify(accountId ? { accountId } : {}),
  });
}

// --- Vault ---

export async function getVaultStatus(): Promise<Record<string, unknown>> {
  return apiFetch("/api/vault/status");
}

export async function setupVault(vaultPassword: string, accountPassword?: string): Promise<Record<string, unknown>> {
  return apiFetch("/api/vault/setup", {
    method: "POST",
    body: JSON.stringify({ vaultPassword, accountPassword }),
  });
}

export async function unlockVault(password: string): Promise<{ success: boolean; vaultKey?: string }> {
  return apiFetch("/api/vault/unlock", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
}

export async function getVaultItems(): Promise<{ items: VaultItemDTO[]; vaultSettings?: Record<string, unknown> }> {
  return apiFetch("/api/vault/items");
}

export async function createVaultItem(payload: {
  title: string;
  category: string;
  plaintextData?: string;
  encryptedData?: string;
  iv?: string;
  salt?: string;
  website?: string;
  notes?: string;
}): Promise<{ item: VaultItemDTO }> {
  return apiFetch("/api/vault/items", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function deleteVaultItem(itemId: string): Promise<void> {
  await apiFetch(`/api/vault/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
}

// --- Notifications, Workspaces, Support & Profile ---

export async function getNotificationsList(): Promise<NotificationDTO[]> {
  const data = await apiFetch<{ notifications: NotificationDTO[] }>("/api/notifications");
  return data.notifications || [];
}

export async function markAllNotificationsRead(): Promise<void> {
  await apiFetch("/api/notifications", {
    method: "PATCH",
    body: JSON.stringify({ action: "markAllRead", markAllRead: true }),
  });
}

export async function getWorkspaces(): Promise<{
  workspaces: WorkspaceDTO[];
  activeWorkspaceId?: string;
}> {
  return apiFetch("/api/workspaces");
}

export async function createWorkspace(name: string): Promise<{ workspace: WorkspaceDTO }> {
  return apiFetch("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function switchWorkspace(workspaceId: string): Promise<void> {
  await apiFetch("/api/workspaces/active", {
    method: "POST",
    body: JSON.stringify({ workspaceId }),
  });
  await setActiveWorkspaceId(workspaceId);
}

export async function askSupportAgent(
  message: string,
  history: Array<{ role: "user" | "assistant"; content: string }> = []
): Promise<{ reply: string; escalate?: boolean; suggestedLinks?: Array<{ label: string; href: string }> }> {
  const messages = [...history, { role: "user" as const, content: message }];
  return apiFetch("/api/ai/support", {
    method: "POST",
    body: JSON.stringify({ messages, message, history }),
  });
}

export async function getSupportTickets(): Promise<SupportTicketDTO[]> {
  const data = await apiFetch<{ tickets: SupportTicketDTO[] }>("/api/support/tickets");
  return data.tickets || [];
}

export async function createSupportTicket(payload: {
  subject: string;
  category: string;
  priority?: string;
  message: string;
}): Promise<{ ticket: SupportTicketDTO }> {
  return apiFetch("/api/support/tickets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getUserProfile(): Promise<Record<string, unknown>> {
  return apiFetch("/api/user/profile");
}

export async function updateUserProfile(payload: {
  name?: string;
  currency?: string;
  timezone?: string;
  language?: string;
}): Promise<Record<string, unknown>> {
  if (payload.language) {
    await apiFetch("/api/user/language", {
      method: "POST",
      body: JSON.stringify({ language: payload.language }),
    });
  }
  return apiFetch("/api/user/profile", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getUpgradeRequests(): Promise<{ requests: UpgradeRequestDTO[] }> {
  return apiFetch("/api/upgrade-request");
}

export async function submitUpgradeRequest(payload: {
  requestedPlan: string;
  note?: string;
}): Promise<{ request: UpgradeRequestDTO }> {
  return apiFetch("/api/upgrade-request", {
    method: "POST",
    body: JSON.stringify({
      plan: payload.requestedPlan,
      requestedPlan: payload.requestedPlan,
      note: payload.note,
    }),
  });
}

// ============================================================================
// Trash & AI Assistant Parity
// ============================================================================

export async function getTrashItems(moduleName?: string): Promise<TrashItemDTO[]> {
  const qs =
    moduleName && moduleName !== "All"
      ? `?module=${encodeURIComponent(moduleName)}`
      : "";
  const data = await apiFetch<{ items: TrashItemDTO[] }>(`/api/trash${qs}`);
  return data.items || [];
}

export async function restoreTrashItem(id: string): Promise<void> {
  await apiFetch(`/api/trash/${encodeURIComponent(id)}/restore`, {
    method: "POST",
  });
}

export async function permanentlyDeleteTrashItem(id: string): Promise<void> {
  await apiFetch(`/api/trash/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function emptyTrash(moduleName?: string): Promise<void> {
  const qs =
    moduleName && moduleName !== "All"
      ? `?module=${encodeURIComponent(moduleName)}`
      : "";
  await apiFetch(`/api/trash/empty${qs}`, { method: "DELETE" });
}

export async function listAiConversations(): Promise<AiConversationDTO[]> {
  const data = await apiFetch<{ conversations: AiConversationDTO[] }>(
    "/api/ai/conversations"
  );
  return data.conversations || [];
}

export async function getAiConversation(id: string): Promise<{
  conversation: AiConversationDTO;
  messages: AiMessageDTO[];
}> {
  return apiFetch(`/api/ai/conversations/${encodeURIComponent(id)}`);
}

export async function sendAiChatMessage(payload: {
  conversationId?: string;
  message: string;
}): Promise<{
  conversationId: string;
  conversationTitle?: string;
  messageId?: string;
  reply: string;
  executedActions?: AiMessageDTO["executedActions"];
  mutated?: boolean;
}> {
  return apiFetch("/api/ai/chat", {
    method: "POST",
    body: JSON.stringify({
      conversationId: payload.conversationId || undefined,
      message: payload.message,
      stream: false,
    }),
  });
}

export async function deleteAiConversation(id: string): Promise<void> {
  await apiFetch(`/api/ai/conversations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ============================================================================
// Team Workspace Suite & Platform Admin Panel Parity
// ============================================================================

export async function getWorkspaceMembers(
  workspaceId: string
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`);
}

export async function getWorkspaceInvitations(
  workspaceId: string
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`);
}

export async function inviteWorkspaceMember(
  workspaceId: string,
  payload: { email: string; role?: string }
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getWorkspaceRoles(
  workspaceId: string
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/roles`);
}

export async function createWorkspaceRole(
  workspaceId: string,
  payload: { name: string; description?: string }
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/roles`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getWorkspaceAuditLogs(
  workspaceId: string
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/audit-logs`);
}

export async function getWorkspaceAnalytics(
  workspaceId: string
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/analytics`);
}

export async function getAdminOverview(): Promise<Record<string, unknown>> {
  return apiFetch("/api/admin/overview");
}

export async function getAdminUpgradeRequests(): Promise<Record<string, unknown>> {
  return apiFetch("/api/admin/upgrade-requests");
}

export async function reviewAdminUpgradeRequest(
  id: string,
  payload: { status: "approved" | "rejected"; reviewNote?: string }
): Promise<Record<string, unknown>> {
  return apiFetch(`/api/admin/upgrade-requests/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({
      status: payload.status,
      adminNotes: payload.reviewNote,
    }),
  });
}

export async function getAdminTickets(): Promise<Record<string, unknown>> {
  return apiFetch("/api/admin/tickets");
}
