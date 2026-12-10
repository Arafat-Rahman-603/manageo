export const MCP_MODULE_KEYS = [
  "tasks",
  "routines",
  "notes",
  "ideas",
  "finance",
  "customSections",
  "documents",
  "trash",
] as const;

export type McpModuleScopeKey = (typeof MCP_MODULE_KEYS)[number];
export type McpModuleScopes = Record<McpModuleScopeKey, boolean>;

export interface IMcpKeyScopes {
  read: boolean;
  write: boolean;
  delete: boolean;
  finance: boolean;
  modules?: Partial<McpModuleScopes>;
}

export interface NormalizedMcpScopes {
  read: boolean;
  write: boolean;
  delete: boolean;
  finance: boolean;
  modules: McpModuleScopes;
}

export interface McpModuleMeta {
  key: McpModuleScopeKey;
  label: string;
  shortDesc: string;
  scopeNote: string;
}

export const MCP_MODULE_METADATA: McpModuleMeta[] = [
  {
    key: "tasks",
    label: "Tasks & Projects",
    shortDesc: "Create, list, update & organize tasks",
    scopeNote: "Workspace-scoped",
  },
  {
    key: "routines",
    label: "Routines & Habits",
    shortDesc: "Schedules, checklists & recurring habits",
    scopeNote: "Workspace-scoped",
  },
  {
    key: "notes",
    label: "Notes & Notebooks",
    shortDesc: "Read, draft & edit personal or team notes",
    scopeNote: "Workspace-scoped",
  },
  {
    key: "ideas",
    label: "Ideas & Concepts",
    shortDesc: "Capture & refine brainstorms and roadmaps",
    scopeNote: "Workspace-scoped",
  },
  {
    key: "finance",
    label: "Money & Investments",
    shortDesc: "Accounts, cashflow, holdings, reminders & invoices",
    scopeNote: "Personal user-only",
  },
  {
    key: "customSections",
    label: "Custom Sections",
    shortDesc: "Read & update records in custom databases",
    scopeNote: "Workspace-scoped",
  },
  {
    key: "documents",
    label: "Cloud Documents",
    shortDesc: "Browse document metadata & asset links",
    scopeNote: "Workspace-scoped",
  },
  {
    key: "trash",
    label: "Trash & Recovery",
    shortDesc: "Inspect soft-deleted items & restore (excl. Vault)",
    scopeNote: "Workspace-scoped",
  },
];

export type McpPresetId =
  | "read_only"
  | "productivity_only"
  | "personal_assistant"
  | "full_non_vault";

export interface McpPresetOption {
  id: McpPresetId;
  label: string;
  description: string;
  scopes: NormalizedMcpScopes;
}

export function buildAllModulesMap(defaultVal = true): McpModuleScopes {
  return {
    tasks: defaultVal,
    routines: defaultVal,
    notes: defaultVal,
    ideas: defaultVal,
    finance: defaultVal,
    customSections: defaultVal,
    documents: defaultVal,
    trash: defaultVal,
  };
}

export const MCP_ACCESS_PRESETS: McpPresetOption[] = [
  {
    id: "read_only",
    label: "Read-Only Analyst",
    description: "Can inspect non-Vault modules without changing or deleting data.",
    scopes: {
      read: true,
      write: false,
      delete: false,
      finance: true,
      modules: buildAllModulesMap(true),
    },
  },
  {
    id: "productivity_only",
    label: "Productivity Only",
    description: "Tasks, Routines, Notes & Ideas (read/write). Money, Docs & Trash blocked.",
    scopes: {
      read: true,
      write: true,
      delete: false,
      finance: false,
      modules: {
        tasks: true,
        routines: true,
        notes: true,
        ideas: true,
        finance: false,
        customSections: false,
        documents: false,
        trash: false,
      },
    },
  },
  {
    id: "personal_assistant",
    label: "Standard Assistant",
    description: "All non-Vault modules with Read + Write enabled, Delete blocked.",
    scopes: {
      read: true,
      write: true,
      delete: false,
      finance: true,
      modules: buildAllModulesMap(true),
    },
  },
  {
    id: "full_non_vault",
    label: "Full Non-Vault Control",
    description: "Read, Write & Soft-Delete across all modules. Vault remains locked.",
    scopes: {
      read: true,
      write: true,
      delete: true,
      finance: true,
      modules: buildAllModulesMap(true),
    },
  },
];

export function normalizeMcpScopes(
  raw?: Partial<IMcpKeyScopes> | null,
  defaultFinance = true
): NormalizedMcpScopes {
  const read = raw ? raw.read !== false : true;
  const write = raw ? raw.write !== false : true;
  const del = Boolean(raw?.delete);
  const baseFinance =
    raw && raw.finance !== undefined ? Boolean(raw.finance) : defaultFinance;
  const fin = raw?.modules?.finance === false ? false : baseFinance;

  const modules: McpModuleScopes = {
    tasks: raw?.modules?.tasks !== false,
    routines: raw?.modules?.routines !== false,
    notes: raw?.modules?.notes !== false,
    ideas: raw?.modules?.ideas !== false,
    finance: fin,
    customSections: raw?.modules?.customSections !== false,
    documents: raw?.modules?.documents !== false,
    trash: raw?.modules?.trash !== false,
  };

  return {
    read,
    write,
    delete: del,
    finance: modules.finance,
    modules,
  };
}

export function isModuleAllowedForScopes(
  scopes: Partial<IMcpKeyScopes> | undefined | null,
  moduleKey: McpModuleScopeKey | "workspace"
): boolean {
  if (moduleKey === "workspace") return true;
  if (!scopes) return true;
  if (moduleKey === "finance") {
    if (scopes.finance === false) return false;
    if (scopes.modules?.finance === false) return false;
    return true;
  }
  if (scopes.modules && scopes.modules[moduleKey] === false) {
    return false;
  }
  return true;
}

export function summarizeMcpRestrictions(scopes?: Partial<IMcpKeyScopes> | null): {
  actions: string[];
  allowedModules: McpModuleMeta[];
  blockedModules: McpModuleMeta[];
} {
  const norm = normalizeMcpScopes(scopes);
  const actions: string[] = [];
  if (norm.read) actions.push("Read");
  if (norm.write) actions.push("Write");
  if (norm.delete) actions.push("Delete");

  const allowedModules = MCP_MODULE_METADATA.filter((m) => norm.modules[m.key]);
  const blockedModules = MCP_MODULE_METADATA.filter((m) => !norm.modules[m.key]);

  return { actions, allowedModules, blockedModules };
}
