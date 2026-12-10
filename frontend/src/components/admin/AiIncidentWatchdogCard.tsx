"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  Loader2,
  PhoneCall,
  Radio,
  RefreshCw,
  ShieldAlert,
  Terminal,
  UserPlus,
  X,
} from "lucide-react";

interface WatchdogUserOption {
  _id: string;
  id?: string;
  name: string;
  email: string;
  isPlatformAdmin?: boolean;
}

interface IncidentConfigState {
  enabled: boolean;
  includePlatformAdmins: boolean;
  recipientUserIds: string[];
  autoCallSeverities: Array<"critical" | "high" | "warning">;
  cooldownSeconds: number;
  voiceLang: "en-US" | "bn-BD";
  memoryThresholdPct: number;
  dbLatencyThresholdMs: number;
}

interface IncidentItem {
  _id: string;
  title: string;
  severity: "critical" | "high" | "warning";
  source: string;
  summary: string;
  route?: string;
  status: "active" | "acknowledged" | "resolved";
  occurrences: number;
  lastOccurredAt: string;
}

interface HealthSnapshot {
  ok: boolean;
  status: "healthy" | "degraded" | "critical";
  dbConnected: boolean;
  dbLatencyMs: number;
  heapUsedMb: number;
  heapTotalMb: number;
  heapUsedPct: number;
  uptimeSeconds: number;
  activeSseUsers: number;
}

export function AiIncidentWatchdogCard({
  users,
}: {
  users: WatchdogUserOption[];
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingCall, setTestingCall] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [config, setConfig] = useState<IncidentConfigState>({
    enabled: true,
    includePlatformAdmins: true,
    recipientUserIds: [],
    autoCallSeverities: ["critical", "high"],
    cooldownSeconds: 300,
    voiceLang: "en-US",
    memoryThresholdPct: 85,
    dbLatencyThresholdMs: 1500,
  });
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [responderQuery, setResponderQuery] = useState("");

  const loadWatchdog = useCallback(async () => {
    try {
      const res = await fetch("/api/incidents", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        config?: IncidentConfigState;
        incidents?: IncidentItem[];
        health?: HealthSnapshot;
      };
      if (data.config) {
        setConfig({
          enabled: Boolean(data.config.enabled),
          includePlatformAdmins: Boolean(data.config.includePlatformAdmins),
          recipientUserIds: (data.config.recipientUserIds || []).map(String),
          autoCallSeverities: data.config.autoCallSeverities || ["critical", "high"],
          cooldownSeconds: data.config.cooldownSeconds || 300,
          voiceLang: data.config.voiceLang || "en-US",
          memoryThresholdPct: data.config.memoryThresholdPct || 85,
          dbLatencyThresholdMs: data.config.dbLatencyThresholdMs || 1500,
        });
      }
      if (data.incidents) setIncidents(data.incidents);
      if (data.health) setHealth(data.health);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWatchdog();
  }, [loadWatchdog]);

  const saveConfig = async (nextConfig: IncidentConfigState) => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/incidents/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextConfig),
      });
      if (res.ok) {
        setConfig(nextConfig);
        setNotice("AI Incident Watchdog settings saved.");
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice(d.error || "Failed to save watchdog config.");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTestIncidentCall = async () => {
    setTestingCall(true);
    setNotice(null);
    try {
      const res = await fetch("/api/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "AI Watchdog Diagnostic Call Test",
          severity: "high",
          source: "manual",
          route: "/admin",
          summary:
            "Manual verification call triggered from Platform Admin System Operations.",
          diagnosis:
            "DB latency, memory usage, and SSE delivery pipelines were tested on demand.",
          suggestedFix: "Answer the AI call and mark resolved once confirmed.",
          metrics: health || {},
          forceCall: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        notifiedCount?: number;
        error?: string;
      };
      if (res.ok) {
        setNotice(
          `AI Watchdog test call dispatched to ${data.notifiedCount ?? 0} responder(s).`
        );
        await loadWatchdog();
      } else {
        setNotice(data.error || "Failed to trigger test call.");
      }
    } finally {
      setTestingCall(false);
    }
  };

  const handleIncidentAction = async (
    incidentId: string,
    action: "acknowledge" | "resolve"
  ) => {
    const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      await loadWatchdog();
    }
  };

  const normalizedUsers = useMemo(
    () =>
      users.map((u) => ({
        id: String(u._id || u.id || ""),
        name: u.name || "User",
        email: u.email || "",
        isPlatformAdmin: Boolean(u.isPlatformAdmin),
      })),
    [users]
  );

  const selectedResponders = useMemo(
    () =>
      normalizedUsers.filter((u) => config.recipientUserIds.includes(u.id)),
    [normalizedUsers, config.recipientUserIds]
  );

  const candidateUsers = useMemo(() => {
    const q = responderQuery.trim().toLowerCase();
    return normalizedUsers
      .filter((u) => !config.recipientUserIds.includes(u.id))
      .filter((u) =>
        q
          ? u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
          : true
      )
      .slice(0, 8);
  }, [normalizedUsers, config.recipientUserIds, responderQuery]);

  const watchdogScriptCmd = "node scripts/monitor-watchdog.js";

  return (
    <div className="rounded-3xl border border-outline-variant/60 bg-surface-container-low p-5 shadow-sm space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-stitch-primary/30 bg-primary-container/60 text-on-primary-container shadow-inner">
            <Radio className="h-6 w-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-on-surface">
                AI System Incident Watchdog & In-App Alert Calls
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  config.enabled
                    ? "bg-emerald-500/15 text-emerald-500"
                    : "bg-surface-container-high text-on-surface-variant"
                }`}
              >
                {config.enabled ? "Armed" : "Paused"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-on-surface-variant">
              Monitors DB latency, heap memory, server 5xx & fatal client crashes — automatically places an in-app AI voice call to Platform Admins and added responders.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadWatchdog()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-high"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            disabled={testingCall}
            onClick={() => void handleTestIncidentCall()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-3.5 py-2 text-xs font-semibold text-on-primary transition hover:opacity-90 disabled:opacity-50"
          >
            {testingCall ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PhoneCall className="h-3.5 w-3.5" />
            )}
            <span>Test AI Incident Call</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between rounded-2xl bg-primary-container/50 px-3.5 py-2 text-xs font-medium text-on-primary-container">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-1 hover:bg-black/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-8 text-on-surface-variant">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : (
        <>
          {/* Live Health Bar */}
          {health && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-2xl border border-outline-variant/50 bg-surface-container p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-on-surface-variant">
                  <Activity className="h-3.5 w-3.5 text-emerald-500" />
                  <span>Health Status</span>
                </div>
                <p className="mt-1 text-sm font-bold capitalize text-on-surface">
                  {health.status}
                </p>
              </div>
              <div className="rounded-2xl border border-outline-variant/50 bg-surface-container p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-on-surface-variant">
                  <Database className="h-3.5 w-3.5 text-stitch-primary" />
                  <span>MongoDB Ping</span>
                </div>
                <p className="mt-1 text-sm font-bold text-on-surface">
                  {health.dbConnected ? `${health.dbLatencyMs} ms` : "Offline"}
                </p>
              </div>
              <div className="rounded-2xl border border-outline-variant/50 bg-surface-container p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-on-surface-variant">
                  <Cpu className="h-3.5 w-3.5 text-amber-500" />
                  <span>Node Heap Usage</span>
                </div>
                <p className="mt-1 text-sm font-bold text-on-surface">
                  {health.heapUsedPct}% ({health.heapUsedMb} MB)
                </p>
              </div>
              <div className="rounded-2xl border border-outline-variant/50 bg-surface-container p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-on-surface-variant">
                  <BellRing className="h-3.5 w-3.5 text-stitch-secondary" />
                  <span>Active SSE Users</span>
                </div>
                <p className="mt-1 text-sm font-bold text-on-surface">
                  {health.activeSseUsers} online
                </p>
              </div>
            </div>
          )}

          {/* Watchdog Controls Grid */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-outline-variant/50 bg-surface-container p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Trigger & Voice Settings
              </p>

              <label className="flex items-center justify-between gap-3 text-xs font-medium text-on-surface">
                <span>Enable AI In-App Alert Calls</span>
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) =>
                    void saveConfig({ ...config, enabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-stitch-primary"
                />
              </label>

              <label className="flex items-center justify-between gap-3 text-xs font-medium text-on-surface">
                <span>Always Call All Platform Admins</span>
                <input
                  type="checkbox"
                  checked={config.includePlatformAdmins}
                  onChange={(e) =>
                    void saveConfig({
                      ...config,
                      includePlatformAdmins: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-stitch-primary"
                />
              </label>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                    AI Voice Language
                  </label>
                  <select
                    value={config.voiceLang}
                    onChange={(e) =>
                      void saveConfig({
                        ...config,
                        voiceLang: e.target.value as "en-US" | "bn-BD",
                      })
                    }
                    className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low px-2.5 py-2 text-xs text-on-surface"
                  >
                    <option value="en-US">English (en-US)</option>
                    <option value="bn-BD">বাংলা (bn-BD)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                    Alert Cooldown (sec)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={86400}
                    value={config.cooldownSeconds}
                    onChange={(e) =>
                      setConfig((c) => ({
                        ...c,
                        cooldownSeconds: Math.max(15, Number(e.target.value) || 300),
                      }))
                    }
                    onBlur={() => void saveConfig(config)}
                    className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low px-2.5 py-2 text-xs text-on-surface"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                    Memory Threshold (%)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={99}
                    value={config.memoryThresholdPct}
                    onChange={(e) =>
                      setConfig((c) => ({
                        ...c,
                        memoryThresholdPct: Math.min(99, Math.max(50, Number(e.target.value) || 85)),
                      }))
                    }
                    onBlur={() => void saveConfig(config)}
                    className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low px-2.5 py-2 text-xs text-on-surface"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                    DB Latency Threshold (ms)
                  </label>
                  <input
                    type="number"
                    min={200}
                    max={20000}
                    value={config.dbLatencyThresholdMs}
                    onChange={(e) =>
                      setConfig((c) => ({
                        ...c,
                        dbLatencyThresholdMs: Math.max(200, Number(e.target.value) || 1500),
                      }))
                    }
                    onBlur={() => void saveConfig(config)}
                    className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low px-2.5 py-2 text-xs text-on-surface"
                  />
                </div>
              </div>
            </div>

            {/* Extra Responders Picker */}
            <div className="space-y-3 rounded-2xl border border-outline-variant/50 bg-surface-container p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                  Added Extra Responders ({selectedResponders.length})
                </p>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-stitch-primary" />}
              </div>

              {selectedResponders.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedResponders.map((u) => (
                    <span
                      key={u.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-stitch-primary/40 bg-primary-container/50 px-2.5 py-1 text-[11px] font-medium text-on-primary-container"
                    >
                      <span>{u.name}</span>
                      <button
                        type="button"
                        onClick={() =>
                          void saveConfig({
                            ...config,
                            recipientUserIds: config.recipientUserIds.filter(
                              (id) => id !== u.id
                            ),
                          })
                        }
                        className="rounded-full p-0.5 hover:bg-black/15"
                        aria-label={`Remove ${u.name}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <input
                type="search"
                value={responderQuery}
                onChange={(e) => setResponderQuery(e.target.value)}
                placeholder="Search users to add to incident calls..."
                className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low px-3 py-1.5 text-xs text-on-surface placeholder:text-on-surface-variant"
              />

              <div className="max-h-36 space-y-1 overflow-y-auto">
                {candidateUsers.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() =>
                      void saveConfig({
                        ...config,
                        recipientUserIds: [...config.recipientUserIds, u.id],
                      })
                    }
                    className="flex w-full items-center justify-between rounded-xl bg-surface-container-low px-3 py-1.5 text-left text-xs hover:bg-surface-container-high"
                  >
                    <span className="truncate font-medium text-on-surface">
                      {u.name} <span className="text-on-surface-variant">({u.email})</span>
                    </span>
                    <UserPlus className="h-3.5 w-3.5 shrink-0 text-stitch-primary" />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Standalone Monitor Script Command */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-outline-variant/50 bg-surface-container px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-on-surface-variant">
              <Terminal className="h-4 w-4 text-stitch-primary" />
              <span>Optional external process watchdog:</span>
              <code className="rounded-lg bg-surface-container-high px-2 py-0.5 font-mono text-[11px] text-on-surface">
                {watchdogScriptCmd}
              </code>
            </div>
            <button
              type="button"
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(watchdogScriptCmd).then(() => {
                    setCopiedCmd(true);
                    window.setTimeout(() => setCopiedCmd(false), 1800);
                  });
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 text-[11px] font-semibold text-on-surface hover:bg-surface-container-high"
            >
              {copiedCmd ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              <span>{copiedCmd ? "Copied" : "Copy"}</span>
            </button>
          </div>

          {/* Recent Incidents List */}
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-on-surface-variant">
              Recent Incident Alerts ({incidents.length})
            </p>
            {incidents.length === 0 ? (
              <div className="flex items-center gap-2 rounded-2xl border border-outline-variant/40 bg-surface-container px-4 py-3 text-xs text-on-surface-variant">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                <span>No system incidents logged yet.</span>
              </div>
            ) : (
              <div className="space-y-2">
                {incidents.slice(0, 8).map((inc) => (
                  <div
                    key={inc._id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-outline-variant/50 bg-surface-container px-4 py-3 text-xs"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      {inc.severity === "critical" ? (
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-error" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-on-surface">{inc.title}</span>
                          <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-[10px] font-semibold uppercase text-on-surface-variant">
                            {inc.status}
                          </span>
                          {inc.occurrences > 1 && (
                            <span className="rounded-full bg-primary-container/60 px-2 py-0.5 text-[10px] font-semibold text-on-primary-container">
                              x{inc.occurrences}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-on-surface-variant">
                          {inc.summary}
                        </p>
                      </div>
                    </div>

                    {inc.status !== "resolved" && (
                      <div className="flex items-center gap-1.5">
                        {inc.status === "active" && (
                          <button
                            type="button"
                            onClick={() => void handleIncidentAction(inc._id, "acknowledge")}
                            className="rounded-xl border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 text-[11px] font-semibold text-on-surface hover:bg-surface-container-high"
                          >
                            Acknowledge
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleIncidentAction(inc._id, "resolve")}
                          className="rounded-xl bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                        >
                          Resolve
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
