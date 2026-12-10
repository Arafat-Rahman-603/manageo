"use client";

import { Lock, Check, ShieldCheck, Sliders } from "lucide-react";
import {
  MCP_ACCESS_PRESETS,
  MCP_MODULE_METADATA,
  normalizeMcpScopes,
  type IMcpKeyScopes,
  type McpModuleScopeKey,
  type NormalizedMcpScopes,
} from "@/lib/mcp-scopes";

interface McpScopeSelectorProps {
  value: IMcpKeyScopes;
  onChange: (next: NormalizedMcpScopes) => void;
  compact?: boolean;
}

const ACTION_OPTIONS: Array<{
  key: "read" | "write" | "delete";
  label: string;
  desc: string;
}> = [
  {
    key: "read",
    label: "Read",
    desc: "List & inspect allowed modules",
  },
  {
    key: "write",
    label: "Write",
    desc: "Create & update records",
  },
  {
    key: "delete",
    label: "Delete",
    desc: "Move items to 7-day Trash",
  },
];

export default function McpScopeSelector({
  value,
  onChange,
  compact = false,
}: McpScopeSelectorProps) {
  const normalized = normalizeMcpScopes(value, value.finance);

  const toggleAction = (key: "read" | "write" | "delete") => {
    onChange(
      normalizeMcpScopes(
        {
          ...normalized,
          [key]: !normalized[key],
        },
        normalized.finance
      )
    );
  };

  const toggleModule = (modKey: McpModuleScopeKey) => {
    const nextVal = !normalized.modules[modKey];
    onChange(
      normalizeMcpScopes(
        {
          ...normalized,
          finance: modKey === "finance" ? nextVal : normalized.finance,
          modules: {
            ...normalized.modules,
            [modKey]: nextVal,
          },
        },
        modKey === "finance" ? nextVal : normalized.finance
      )
    );
  };

  return (
    <div className={compact ? "space-y-3" : "space-y-4"}>
      {/* 1. Quick Access Presets */}
      <div className="space-y-1.5">
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
          <Sliders className="w-3.5 h-3.5 text-stitch-primary" aria-hidden="true" />
          Quick Restriction Presets
        </span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {MCP_ACCESS_PRESETS.map((preset) => {
            const isMatch =
              normalized.read === preset.scopes.read &&
              normalized.write === preset.scopes.write &&
              normalized.delete === preset.scopes.delete &&
              normalized.finance === preset.scopes.finance &&
              MCP_MODULE_METADATA.every(
                (m) => normalized.modules[m.key] === preset.scopes.modules[m.key]
              );
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChange(normalizeMcpScopes(preset.scopes, preset.scopes.finance))}
                title={preset.description}
                className={`px-2.5 py-2 rounded-xl border text-left transition-all ${
                  isMatch
                    ? "border-stitch-primary bg-stitch-primary/15 text-on-surface"
                    : "border-surface-container-high bg-surface-container/60 text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <p className="text-[11px] font-semibold leading-tight">{preset.label}</p>
                {!compact && (
                  <p className="text-[10px] opacity-80 mt-0.5 line-clamp-2">
                    {preset.description}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Action Permissions */}
      <div className="space-y-1.5">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
          Allowed Actions
        </span>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {ACTION_OPTIONS.map((opt) => {
            const enabled = normalized[opt.key];
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={enabled}
                onClick={() => toggleAction(opt.key)}
                className={`flex items-start gap-2 rounded-xl border p-2.5 text-left transition-colors ${
                  enabled
                    ? "border-stitch-primary/60 bg-stitch-primary/10 text-on-surface"
                    : "border-surface-container-high bg-surface-container/50 text-on-surface-variant opacity-75"
                }`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                    enabled
                      ? "bg-stitch-primary border-stitch-primary text-on-primary"
                      : "bg-surface-container border-surface-container-high"
                  }`}
                >
                  {enabled && <Check className="w-3 h-3" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">{opt.label}</span>
                  {!compact && (
                    <span className="block text-[10px] text-on-surface-variant leading-tight mt-0.5">
                      {opt.desc}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Granular Module Restrictions */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Module Restrictions (Toggle What External Clients Can Access)
          </span>
          <span className="text-[10px] text-on-surface-variant">
            {MCP_MODULE_METADATA.filter((m) => normalized.modules[m.key]).length} of{" "}
            {MCP_MODULE_METADATA.length} enabled
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {MCP_MODULE_METADATA.map((mod) => {
            const enabled = normalized.modules[mod.key];
            return (
              <button
                key={mod.key}
                type="button"
                aria-pressed={enabled}
                onClick={() => toggleModule(mod.key)}
                className={`flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors ${
                  enabled
                    ? "border-emerald-500/40 bg-emerald-500/5 text-on-surface"
                    : "border-surface-container-high bg-surface-container-low/60 text-on-surface-variant opacity-70"
                }`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                    enabled
                      ? "bg-emerald-500 border-emerald-500 text-white"
                      : "bg-surface-container border-surface-container-high"
                  }`}
                >
                  {enabled && <Check className="w-3 h-3" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-semibold truncate">{mod.label}</span>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded font-medium shrink-0 ${
                        enabled
                          ? "bg-emerald-500/15 text-emerald-500"
                          : "bg-surface-container-high text-on-surface-variant"
                      }`}
                    >
                      {enabled ? "Allowed" : "Blocked"}
                    </span>
                  </span>
                  {!compact && (
                    <span className="block text-[10px] text-on-surface-variant mt-0.5 leading-tight">
                      {mod.shortDesc}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. Permanent Vault Lock Guarantee */}
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-semibold">
          <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Vault Secrets: Permanently Blocked (Zero-Knowledge Isolation)</span>
        </div>
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" aria-hidden="true" />
      </div>
    </div>
  );
}
