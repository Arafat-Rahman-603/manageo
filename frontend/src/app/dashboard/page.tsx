import { getTasks } from "@/actions/task.actions";
import { getIdeas } from "@/actions/idea.actions";
import { getAccounts } from "@/actions/account.actions";
import Link from "next/link";
import { CheckSquare, Wallet, Lightbulb, TrendingUp, Zap, CircleDashed, CheckCircle, ArrowRight, XCircle, Shield, Headphones, Building2 } from "lucide-react";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { backendFetch } from "@/lib/backend-client";
import { SYSTEM_MODULES } from "@/config/modules";

import PWAInstallButton from "@/components/pwa/PWAInstallButton";
import { DashboardToolbar } from "./DashboardToolbar";

import { DashboardNotificationBanner } from "@/components/notifications/DashboardNotificationBanner";
import { DashboardPriorityTasks } from "@/components/dashboard/DashboardPriorityTasks";
import { DashboardGreeting } from "@/components/dashboard/DashboardGreeting";
import { getTimeOfDay } from "@/lib/greeting";

function HelloWaveSvg() {
  return (
    <span 
      className="animate-waving-hand inline-flex items-center justify-center align-middle shrink-0 cursor-pointer transition-transform hover:scale-110 active:scale-95" 
      title="Wave hello!"
    >
      <svg 
        viewBox="0 0 36 36" 
        fill="none" 
        xmlns="http://www.w3.org/2000/svg" 
        className="w-6 h-6 shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
        aria-hidden="true"
      >
        <defs>
          {/* Natural golden amber gradient for the main hand */}
          <linearGradient id="waveHandGolden" x1="8" y1="2" x2="28" y2="34" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FDE047" />
            <stop offset="35%" stopColor="#FBBF24" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
          {/* Warm amber shading for the under-palm & creases (natural, not muddy brown) */}
          <linearGradient id="waveHandShade" x1="6" y1="4" x2="24" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#D97706" />
          </linearGradient>
          {/* Crisp stitch-primary cyan wave motion lines */}
          <linearGradient id="waveArcGrad" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38BDF8" />
            <stop offset="100%" stopColor="#0284C7" />
          </linearGradient>
        </defs>
        {/* Shaded creases & back finger outlines */}
        <path fill="url(#waveHandShade)" d="M4.861 9.147c.94-.657 2.357-.531 3.201.166l-.968-1.407c-.779-1.111-.5-2.313.612-3.093 1.112-.777 4.263 1.312 4.263 1.312-.786-1.122-.639-2.544.483-3.331 1.122-.784 2.67-.513 3.456.611l10.42 14.72L25 31l-11.083-4.042L4.25 12.625c-.793-1.129-.519-2.686.611-3.478z"/>
        {/* Main 5-finger hand body in golden amber */}
        <path fill="url(#waveHandGolden)" d="M2.695 17.336s-1.132-1.65.519-2.781c1.649-1.131 2.78.518 2.78.518l5.251 7.658c.181-.302.379-.6.6-.894L4.557 11.21s-1.131-1.649.519-2.78c1.649-1.131 2.78.518 2.78.518l6.855 9.997c.255-.208.516-.417.785-.622L7.549 6.732s-1.131-1.649.519-2.78c1.649-1.131 2.78.518 2.78.518l7.947 11.589c.292-.179.581-.334.871-.498L12.238 4.729s-1.131-1.649.518-2.78c1.649-1.131 2.78.518 2.78.518l7.854 11.454 1.194 1.742c-4.948 3.394-5.419 9.779-2.592 13.902.565.825 1.39.26 1.39.26-3.393-4.949-2.357-10.51 2.592-13.903L24.515 8.62s-.545-1.924 1.378-2.47c1.924-.545 2.47 1.379 2.47 1.379l1.685 5.004c.668 1.984 1.379 3.961 2.32 5.831 2.657 5.28 1.07 11.842-3.94 15.279-5.465 3.747-12.936 2.354-16.684-3.11L2.695 17.336z"/>
        {/* Soft palm crease contour for realistic depth */}
        <path d="M19.5 24C17.5 21 16 17 19.5 13.5" stroke="#D97706" strokeWidth="1.2" strokeLinecap="round" opacity="0.45" />
        {/* Vibration motion wave arcs */}
        <g fill="url(#waveArcGrad)">
          <path d="M12 32.042C8 32.042 3.958 28 3.958 24c0-.553-.405-1-.958-1s-1.042.447-1.042 1C1.958 30 6 34.042 12 34.042c.553 0 1-.489 1-1.042s-.447-.958-1-.958z"/>
          <path d="M7 34c-3 0-5-2-5-5 0-.553-.447-1-1-1s-1 .447-1 1c0 4 3 7 7 7 .553 0 1-.447 1-1s-.447-1-1-1zM24 2c-.552 0-1 .448-1 1s.448 1 1 1c4 0 8 3.589 8 8 0 .552.448 1 1 1s1-.448 1-1c0-5.514-4-10-10-10z"/>
          <path d="M29 .042c-.552 0-1 .406-1 .958s.448 1.042 1 1.042c3 0 4.958 2.225 4.958 4.958 0 .552.489 1 1.042 1s.958-.448.958-1C35.958 3.163 33 .042 29 .042z"/>
        </g>
      </svg>
    </span>
  );
}

function PriorityTasksBadgeSvg() {
  return (
    <svg viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-5 h-5 text-stitch-primary shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id="priorityTaskGrad" x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7dd3fc" />
          <stop offset="1" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      <rect x="2.5" y="2.5" width="15" height="15" rx="4" className="stroke-stitch-primary/40" strokeWidth="1.5" />
      <path d="M6 10.2L8.8 13L14.5 7.2" stroke="url(#priorityTaskGrad)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="15.5" cy="4.5" r="2" className="fill-amber-400" />
    </svg>
  );
}

export default async function DashboardPage(props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await props.searchParams;
  const searchParams = params || {};
  const session = await getServerSession(authOptions);

  interface BootstrapDashboardData {
    user?: {
      name?: string;
      preferences?: { modules?: Record<string, boolean>; timezone?: string; currency?: string };
      isPlatformAdmin?: boolean;
      isSupportTeam?: boolean;
    } | null;
    activeWorkspace?: {
      _id: string;
      name: string;
      type: string;
      role?: string;
    } | null;
  }

  const bootstrap = session?.user
    ? await backendFetch<BootstrapDashboardData>("/api/v1/bootstrap").catch(() => null)
    : null;
  const user = bootstrap?.user || null;
  const activeWorkspace = bootstrap?.activeWorkspace || null;

  const userModules = user?.preferences?.modules || {};
  const userTimezone = user?.preferences?.timezone;
  const userCurrency = user?.preferences?.currency || "BDT";
  const initialTimeOfDay = getTimeOfDay(new Date(), userTimezone);
  const rawName = user?.name || session?.user?.name || "there";
  const userName = rawName.trim().split(' ')[0] || "there";

  const isModuleEnabled = (id: string) => {
    const mod = SYSTEM_MODULES[id];
    if (!mod || !mod.implemented) return false;
    return userModules[id] !== undefined ? userModules[id] : mod.defaultEnabled;
  };

  const tasksEnabled = isModuleEnabled("tasks");
  const ideasEnabled = isModuleEnabled("ideas");
  const moneyEnabled = isModuleEnabled("money");

  const [tasksRes, ideasRes, accountsRes] = await Promise.all([
    tasksEnabled ? getTasks(searchParams) : Promise.resolve({ tasks: [] }),
    ideasEnabled ? getIdeas(searchParams) : Promise.resolve({ ideas: [] }),
    // Assets are generally snapshot balances, so date filters are often ignored. We pass searchParams just in case.
    moneyEnabled ? getAccounts() : Promise.resolve({ accounts: [] }),
  ]);
  interface DashboardTaskItem {
    _id: string;
    slug?: string;
    title: string;
    description?: string;
    status: string;
    priority?: string;
    dueDate?: string | Date;
    category?: string;
  }

  const tasks = (tasksRes.tasks || []) as DashboardTaskItem[];
  const ideas = ideasRes.ideas || [];
  const accounts = accountsRes.accounts || [];

  // Robust status classification: both "Done" and "Completed" represent finished tasks
  const isTaskDone = (s?: string) => s === "Completed" || s === "Done";
  const isTaskCancelled = (s?: string) => s === "Cancelled";
  const isTaskPending = (s?: string) => !isTaskDone(s) && !isTaskCancelled(s) && s !== "Archived";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pendingTasks = tasks.filter((t: any) => isTaskPending(t.status));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const completedTasks = tasks.filter((t: any) => isTaskDone(t.status));
  
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cancelledTasks = tasks.filter((t: any) => isTaskCancelled(t.status));
  
  // Completion rate (real data)
  const totalTasksCount = tasks.length || 1; // prevent div by zero
  const completionRate = tasks.length > 0 ? Math.round((completedTasks.length / tasks.length) * 100) : 0;
  const circumference = 2 * Math.PI * 40;
  
  const completedLen = (completedTasks.length / totalTasksCount) * circumference;
  const pendingLen = (pendingTasks.length / totalTasksCount) * circumference;
  const cancelledLen = (cancelledTasks.length / totalTasksCount) * circumference;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const totalBalance = accounts.reduce((acc: number, curr: any) => {
    const val = parseFloat(curr.balance?.$numberDecimal || curr.balance || "0");
    return acc + val;
  }, 0);

  return (
    <div className="flex flex-col w-full space-y-5 pb-6">
      <DashboardNotificationBanner />

      {/* Platform Admin Quick-Access Card */}
      {user?.isPlatformAdmin && (
        <div className="flex flex-col xl:flex-row items-start xl:items-center justify-between gap-4 p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-surface-container to-surface-container-high border border-amber-500/30 shadow-lg min-w-0">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-on-surface">Platform Administrator Center</h3>
                <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-amber-400 text-black">ADMIN</span>
              </div>
              <p className="text-xs text-on-surface-variant mt-0.5 leading-relaxed">
                Full platform control: inspect users, configure plans & pricing, manage subscriptions, and oversee support queues.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto shrink-0 pt-1 xl:pt-0">
            <Link
              href="/admin"
              className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-black font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md flex-1 sm:flex-initial"
            >
              <span>Admin Panel</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
            <Link
              href="/dashboard/support/agent"
              className="px-3.5 py-2 rounded-xl bg-surface-container-high hover:bg-surface-variant text-on-surface border border-outline-variant/40 font-semibold text-xs flex items-center justify-center gap-1.5 transition-all flex-1 sm:flex-initial"
            >
              <Headphones className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
              <span>Support Agent Desk</span>
            </Link>
          </div>
        </div>
      )}

      {/* Support Team Member Quick-Access Card */}
      {user?.isSupportTeam && !user?.isPlatformAdmin && (
        <div className="flex flex-col xl:flex-row items-start xl:items-center justify-between gap-4 p-4 rounded-2xl bg-gradient-to-r from-cyan-500/15 via-surface-container to-surface-container-high border border-cyan-500/30 shadow-lg min-w-0">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/20 border border-cyan-500/30 flex items-center justify-center text-cyan-600 dark:text-cyan-400 shrink-0">
              <Headphones className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-on-surface">Support Specialist Operations Desk</h3>
                <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-cyan-400 text-black">AGENT</span>
              </div>
              <p className="text-xs text-on-surface-variant mt-0.5 leading-relaxed">
                You are registered on the Manageo Support Team. Review pending tickets, answer customer inquiries, inspect user list, and resolve issues.
              </p>
            </div>
          </div>
          <div className="w-full xl:w-auto shrink-0 pt-1 xl:pt-0">
            <Link
              href="/dashboard/support/agent"
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)] w-full xl:w-auto"
            >
              <span>Open Support Agent Desk</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      )}

      {/* Team Workspace One-Line Navigation Bar */}
      {activeWorkspace?.type === "team" && (
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bg-surface-container/60 hover:bg-surface-container border border-surface-variant/40 shadow-sm transition-all backdrop-blur-md">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-stitch-primary/10 border border-stitch-primary/20 flex items-center justify-center text-stitch-primary shrink-0">
              <Building2 className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs sm:text-sm font-bold text-on-surface truncate">
                {activeWorkspace.name}
              </span>
              <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-stitch-primary/15 text-stitch-primary border border-stitch-primary/30 shrink-0">
                {activeWorkspace.role || "TEAM"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/dashboard/workspace/performance"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-stitch-primary hover:bg-stitch-primary/90 text-on-primary font-bold text-xs transition-all shadow-sm shrink-0 whitespace-nowrap"
            >
              <span>Go to Workspace</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      )}
      <div className="relative w-full overflow-hidden rounded-3xl bg-surface-container-low/70 backdrop-blur-2xl p-4 sm:p-5 shadow-xl">
        <div className="absolute -top-16 -right-16 w-44 h-44 rounded-full bg-stitch-primary/15 blur-3xl pointer-events-none"></div>
        <div className="absolute -bottom-16 -left-16 w-40 h-40 rounded-full bg-tertiary/10 blur-3xl pointer-events-none"></div>
        
        <div className="relative flex items-center justify-between z-10 mb-3 sm:mb-4 gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="text-lg sm:text-2xl font-headline font-bold tracking-tight text-on-surface flex flex-wrap items-center gap-1.5 sm:gap-2">
              <DashboardGreeting initialTimeOfDay={initialTimeOfDay} userTimezone={userTimezone} />
              <span className="notranslate text-stitch-primary font-bold inline-flex items-center gap-1.5" translate="no">
                <span>{userName}</span>
                <HelloWaveSvg />
              </span>
            </h1>
            <p className="text-xs font-medium text-on-surface-variant mt-0.5 truncate">
              You have <span className="text-stitch-primary font-semibold">{pendingTasks.length} tasks</span> pending
            </p>
          </div>
          <DashboardToolbar />
        </div>
        
        {/* Task Completion Score Card with SVG Glow Gauge */}
        <div className="relative rounded-2xl bg-surface-container/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-lg flex items-center justify-between gap-3">
          <div className="flex flex-col space-y-1.5 flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <Zap className="text-stitch-primary w-[18px] h-[18px] shrink-0" />
              <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant truncate">Task Completion</span>
            </div>
            <div className="text-2xl sm:text-3xl font-bold font-headline text-on-surface tracking-tight">{completionRate}<span className="text-sm font-normal text-on-surface-variant font-body">%</span></div>
            <div className="flex items-center gap-1 text-[11px] font-medium text-stitch-primary">
              <TrendingUp className="w-[14px] h-[14px] shrink-0" />
              <span className="truncate">{completedTasks.length} completed of {tasks.length} total</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-medium text-on-surface-variant mt-1.5">
              <span className="flex items-center gap-1"><CircleDashed className="w-3 h-3 text-tertiary shrink-0" /> {pendingTasks.length} pending</span>
              <span className="flex items-center gap-1"><XCircle className="w-3 h-3 text-error shrink-0" /> {cancelledTasks.length} cancelled</span>
            </div>
            <p className="text-[11px] text-on-surface-variant/90 leading-tight pt-1 hidden sm:block">
              {tasks.length === 0 ? "No tasks yet. Add your first task to get started." : completionRate >= 80 ? "Excellent! You're crushing it today." : completionRate >= 50 ? "Good progress! Keep going." : "Just getting started. You've got this."}
            </p>
          </div>
          
          {/* Circular Radial Indicator */}
          <div className="relative w-20 h-20 sm:w-24 sm:h-24 flex items-center justify-center shrink-0">
            <svg className="w-full h-full -rotate-90" viewBox="0 0 100 100">
              <circle className="text-surface-variant/70 fill-none" cx="50" cy="50" r="40" stroke="currentColor" strokeWidth="8"></circle>
              {completedLen > 0 && (
                <circle className="text-stitch-primary fill-none transition-all duration-1000 ease-out" cx="50" cy="50" r="40" stroke="currentColor" strokeDasharray={`${completedLen} ${circumference - completedLen}`} strokeDashoffset={0} strokeLinecap="round" strokeWidth="8"></circle>
              )}
              {pendingLen > 0 && (
                <circle className="text-tertiary fill-none transition-all duration-1000 ease-out" cx="50" cy="50" r="40" stroke="currentColor" strokeDasharray={`${pendingLen} ${circumference - pendingLen}`} strokeDashoffset={-completedLen} strokeLinecap="round" strokeWidth="8"></circle>
              )}
              {cancelledLen > 0 && (
                <circle className="text-error fill-none transition-all duration-1000 ease-out" cx="50" cy="50" r="40" stroke="currentColor" strokeDasharray={`${cancelledLen} ${circumference - cancelledLen}`} strokeDashoffset={-(completedLen + pendingLen)} strokeLinecap="round" strokeWidth="8"></circle>
              )}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="text-base font-bold font-headline text-on-surface">{completionRate}%</span>
              <span className="text-[9px] uppercase tracking-wider text-on-surface-variant font-medium">Done</span>
            </div>
          </div>
        </div>
      </div>

      {/* PWA Install Promo */}
      <PWAInstallButton variant="card" />

      {/* Notification Health Card */}
      {/* Dashboard Grid */}

      {/* Metric Quick-Stat Cards: Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Stat 1: Total Tasks */}
        {tasksEnabled && (
          <div className="relative overflow-hidden rounded-2xl bg-surface-container/60 backdrop-blur-xl p-3.5 shadow-md flex flex-col justify-between hover:bg-surface-container/80 transition-all">
            <div className="flex items-center justify-between">
              <div className="w-8 h-8 rounded-xl bg-surface-container-high flex items-center justify-center text-stitch-primary shadow-inner">
                <CheckSquare className="w-[18px] h-[18px]" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-surface-variant text-on-surface-variant">Active</span>
            </div>
            <div className="mt-3">
              <span className="text-2xl font-bold font-headline text-on-surface tracking-tight">{tasks.length}</span>
              <p className="text-xs text-on-surface-variant font-medium mt-0.5">Total Tasks</p>
            </div>
          </div>
        )}
        
        {/* Stat 2: Captured Ideas */}
        {ideasEnabled && (
          <div className="relative overflow-hidden rounded-2xl bg-surface-container/60 backdrop-blur-xl p-3.5 shadow-md flex flex-col justify-between hover:bg-surface-container/80 transition-all">
            <div className="flex items-center justify-between">
              <div className="w-8 h-8 rounded-xl bg-primary-container/40 flex items-center justify-center text-stitch-primary shadow-inner">
                <Lightbulb className="w-[18px] h-[18px]" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-primary-container text-on-primary-container">Focused</span>
            </div>
            <div className="mt-3">
              <span className="text-2xl font-bold font-headline text-on-surface tracking-tight">{ideas.length}</span>
              <p className="text-xs text-on-surface-variant font-medium mt-0.5">Captured Ideas</p>
            </div>
          </div>
        )}
        
        {/* Stat 3: Liquid Assets (Money) */}
        {moneyEnabled && (
          <div className="relative overflow-hidden rounded-2xl bg-surface-container/60 backdrop-blur-xl p-3.5 shadow-md flex flex-col justify-between hover:bg-surface-container/80 transition-all">
            <div className="flex items-center justify-between">
              <div className="w-8 h-8 rounded-xl bg-surface-container-high flex items-center justify-center text-tertiary shadow-inner">
                <Wallet className="w-[18px] h-[18px]" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-tertiary-container text-on-tertiary-container">Liquid</span>
            </div>
            <div className="mt-3">
              <span className="text-xl font-bold font-headline text-on-surface tracking-tight truncate block">
                {(() => {
                  try {
                    return new Intl.NumberFormat('en-US', {
                      style: 'currency',
                      currency: userCurrency,
                      maximumFractionDigits: 0,
                    }).format(totalBalance);
                  } catch {
                    return `${userCurrency} ${Math.round(totalBalance).toLocaleString('en-US')}`;
                  }
                })()}
              </span>
              <p className="text-xs text-on-surface-variant font-medium mt-0.5">Total Assets</p>
            </div>
          </div>
        )}
        
        {/* Stat 4: Completed Tasks */}
        {tasksEnabled && (
          <div className="relative overflow-hidden rounded-2xl bg-surface-container/60 backdrop-blur-xl p-3.5 shadow-md flex flex-col justify-between hover:bg-surface-container/80 transition-all">
            <div className="flex items-center justify-between">
              <div className="w-8 h-8 rounded-xl bg-surface-container-high flex items-center justify-center text-success shadow-inner">
                <CheckCircle className="w-[18px] h-[18px]" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-success/20 text-success">Done</span>
            </div>
            <div className="mt-3">
              <span className="text-2xl font-bold font-headline text-on-surface tracking-tight">{completedTasks.length}</span>
              <p className="text-xs text-on-surface-variant font-medium mt-0.5">Completed</p>
            </div>
          </div>
        )}

      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Priority Tasks Section */}
        {tasksEnabled && (
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-2">
                <PriorityTasksBadgeSvg />
                <h2 className="text-sm font-bold font-headline uppercase tracking-wider text-on-surface">Priority Tasks</h2>
              </div>
              <Link href="/dashboard/tasks" className="text-xs font-semibold text-stitch-primary hover:text-primary-fixed transition-colors flex items-center gap-0.5">
                View All <ArrowRight className="w-[14px] h-[14px]" />
              </Link>
            </div>
            
            {/* Task List Stack */}
            <DashboardPriorityTasks initialTasks={pendingTasks} />
          </div>
        )}

        {/* Quick Actions (Replacing Recent Activity for functionality) */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <Zap className="text-stitch-secondary w-5 h-5" />
              <h2 className="text-sm font-bold font-headline uppercase tracking-wider text-on-surface">Quick Actions</h2>
            </div>
          </div>
          
          <div className="rounded-2xl bg-surface-container/60 backdrop-blur-xl p-4 shadow-lg space-y-4">
            {tasksEnabled && (
              <Link href="/dashboard/tasks?new=true" className="flex items-start gap-3 group">
                <div className="relative flex flex-col items-center">
                  <div className="w-8 h-8 rounded-full bg-stitch-primary/20 text-stitch-primary flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform">
                    <CheckSquare className="w-4 h-4" />
                  </div>
                  {moneyEnabled && <div className="w-0.5 h-7 bg-surface-variant mt-1 group-hover:bg-stitch-primary/50 transition-colors"></div>}
                </div>
                <div className="flex-1 min-w-0 pt-0.5">
                  <p className="text-xs font-semibold text-on-surface truncate group-hover:text-stitch-primary transition-colors">Create New Task</p>
                  <p className="text-[11px] text-on-surface-variant mt-0.5">Quickly add a new task to your inbox.</p>
                </div>
              </Link>
            )}
            
            {moneyEnabled && (
              <Link href="/dashboard/money/transactions/new?type=expense" className="flex items-start gap-3 group">
                <div className="relative flex flex-col items-center">
                  <div className="w-8 h-8 rounded-full bg-error-container text-error flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform">
                    <Wallet className="w-4 h-4" />
                  </div>
                  {ideasEnabled && <div className="w-0.5 h-7 bg-surface-variant mt-1 group-hover:bg-error/50 transition-colors"></div>}
                </div>
                <div className="flex-1 min-w-0 pt-0.5">
                  <p className="text-xs font-semibold text-on-surface truncate group-hover:text-error transition-colors">Log Expense</p>
                  <p className="text-[11px] text-on-surface-variant mt-0.5">Record a new transaction instantly.</p>
                </div>
              </Link>
            )}
            
            {ideasEnabled && (
              <Link href="/dashboard/ideas" className="flex items-start gap-3 group">
                <div className="relative flex flex-col items-center">
                  <div className="w-8 h-8 rounded-full bg-secondary-container text-stitch-secondary flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform">
                    <Lightbulb className="w-4 h-4" />
                  </div>
                </div>
                <div className="flex-1 min-w-0 pt-0.5">
                  <p className="text-xs font-semibold text-on-surface truncate group-hover:text-stitch-secondary transition-colors">Capture Idea</p>
                  <p className="text-[11px] text-on-surface-variant mt-0.5">Jot down thoughts before you forget them.</p>
                </div>
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
