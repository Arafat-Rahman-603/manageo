export interface WorkspaceDTO {
  _id: string;
  name: string;
  type: "personal" | "team";
  role?: "owner" | "admin" | "member" | "viewer";
  ownerId?: string;
  subscription?: {
    plan?: string;
    status?: string;
  };
  memberCount?: number;
}

export interface TaskDTO {
  _id: string;
  title: string;
  description?: string;
  status: "todo" | "in_progress" | "done" | string;
  priority: "low" | "medium" | "high" | "urgent" | string;
  dueDate?: string;
  slug?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface NoteGroupDTO {
  _id: string;
  name: string;
  slug?: string;
  color?: string;
  icon?: string;
  noteCount?: number;
}

export interface NoteDTO {
  _id: string;
  title: string;
  content?: string;
  slug?: string;
  groupId?: string;
  isPinned?: boolean;
  tags?: string[];
  updatedAt?: string;
}

export interface IdeaDTO {
  _id: string;
  title: string;
  description?: string;
  status?: string;
  priority?: string;
  timeframe?: string;
  slug?: string;
  updatedAt?: string;
}

export interface RoutineItemDTO {
  title: string;
  time?: string;
  isCompleted?: boolean;
}

export interface RoutineDTO {
  _id: string;
  title: string;
  description?: string;
  frequency: string;
  startTime?: string;
  endTime?: string;
  isActive?: boolean;
  currentStreak?: number;
  items?: RoutineItemDTO[];
}

export interface DocumentDTO {
  _id: string;
  title?: string;
  originalFilename?: string;
  publicId?: string;
  resourceType?: string;
  sizeBytes?: number;
  sizeFormatted?: string;
  mimeType?: string;
  createdAt?: string;
}

export interface CustomSectionDTO {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  defaultView?: string;
}

export interface CustomFieldDTO {
  _id: string;
  name: string;
  key: string;
  type: string;
  required?: boolean;
  options?: string[];
}

export interface CustomRecordDTO {
  _id: string;
  slug?: string;
  data: Record<string, unknown>;
  createdAt?: string;
}

export interface FinanceAccountDTO {
  _id: string;
  name: string;
  type: string;
  balance: number;
  currency?: string;
  institution?: string;
  lowBalanceThreshold?: number;
}

export interface FinanceTransactionDTO {
  _id: string;
  type: "income" | "expense" | "transfer" | "revalue" | string;
  amount: number;
  category?: string;
  description?: string;
  date: string;
  accountId?: string | { _id: string; name: string; type?: string };
  toAccountId?: string | { _id: string; name: string; type?: string };
}

export interface InvestmentDTO {
  _id: string;
  symbol: string;
  name: string;
  assetType?: string;
  quantity: number;
  averageBuyPrice: number;
  currentPrice: number;
  currency?: string;
}

export interface FinancialReminderDTO {
  _id: string;
  title: string;
  amount: number;
  category: string;
  status: string;
  nextDueDate: string;
  frequency?: string;
}

export interface InvoiceDTO {
  _id: string;
  invoiceNumber: string;
  clientName: string;
  status: string;
  totalAmount: number;
  currency?: string;
  issueDate: string;
  dueDate?: string;
  qrVerificationToken?: string;
}

export interface VaultItemDTO {
  _id: string;
  title: string;
  category: string;
  encryptedData: string;
  iv: string;
  salt: string;
  isCustomPassword?: boolean;
  notes?: string;
  website?: string;
  iconEmoji?: string;
  createdAt?: string;
}

export interface NotificationDTO {
  _id: string;
  title: string;
  message: string;
  type?: string;
  read?: boolean;
  link?: string;
  createdAt?: string;
}

export interface SupportTicketDTO {
  _id: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  userHasUnread?: boolean;
  messages?: Array<{
    senderRole: string;
    senderName?: string;
    body: string;
    createdAt?: string;
  }>;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpgradeRequestDTO {
  _id: string;
  requestedPlan: string;
  status: "pending" | "approved" | "rejected" | string;
  note?: string;
  reviewNote?: string;
  createdAt?: string;
}

export interface TrashItemDTO {
  _id: string;
  entityId: string;
  title: string;
  module: string;
  entityType: string;
  deletedAt?: string;
  purgeAt?: string;
  daysRemaining?: number;
  hoursRemaining?: number;
  expiresLabel?: string;
  status?: string;
}

export interface AiConversationDTO {
  id: string;
  title: string;
  messageCount: number;
  lastMessageAt?: string | null;
  isPinned?: boolean;
  workspaceId?: string;
}

export interface AiMessageDTO {
  id: string;
  role: "user" | "assistant" | string;
  content: string;
  executedActions?: Array<{
    tool?: string;
    name?: string;
    summary?: string;
    success?: boolean;
  }>;
  pendingCalls?: Array<{ id?: string; name?: string }>;
  createdAt?: string | null;
}
