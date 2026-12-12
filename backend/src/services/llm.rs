use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, Utc};
use dashmap::DashMap;
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Decimal128, Document};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::bson_helpers::{bson_to_json, get_id_string, now_bson, parse_oid};
use crate::config::Config;
use crate::crypto::{decrypt_server_secret, generate_random_hex};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::finance::{calculate_new_balance, calculate_net_worth, to_cents, to_decimal};
use crate::services::workspace::{verify_workspace_access, Role};
use crate::state::AppState;

// ============================================================================
// 1. CANONICAL FOUNDER IDENTITY (Text & Portfolio Only, Zero Images)
// ============================================================================

pub const FOUNDER_NAME: &str = "Arafat Rahman";
pub const FOUNDER_ROLE: &str = "Founder, Creator & Lead Full-Stack Software Engineer of Manageo";
pub const FOUNDER_LOCATION: &str = "Dhaka, Bangladesh";
pub const FOUNDER_PORTFOLIO_URL: &str = "https://arafatcodes.vercel.app";
pub const FOUNDER_GITHUB_URL: &str = "https://github.com/Arafat-Rahman-603";
pub const FOUNDER_LINKEDIN_URL: &str = "https://www.linkedin.com/in/arafatrahman603";
pub const FOUNDER_EMAIL: &str = "arafat.rahman.6003@gmail.com";

pub fn is_founder_or_creator_query(text: &str) -> bool {
    let q = text.trim().to_lowercase();
    if q.is_empty() {
        return false;
    }
    let needles = [
        "who made",
        "who built",
        "who created",
        "who developed",
        "who designed",
        "who founded",
        "who owns",
        "who is behind",
        "founder",
        "creator",
        "developer of",
        "owner of",
        "made manageo",
        "built manageo",
        "made this app",
        "built this app",
        "portfolio",
        "arafatcodes",
        "arafat",
        "ke baniyeche",
        "ke banice",
        "ke banaise",
        "ke banayse",
        "ke toiri koreche",
        "কে বানিয়েছে",
        "কে বানিয়েছে",
        "কে তৈরি করেছে",
        "কে বানাল",
        "পোর্টফোলিও",
        "আরাফাত",
    ];
    needles.iter().any(|n| q.contains(n))
}

pub fn build_founder_knowledge_prompt(voice_mode: bool) -> String {
    if voice_mode {
        return format!(
            "CREATOR IDENTITY: Manageo was founded, designed, and engineered by {FOUNDER_NAME}, a Full-Stack and MERN Stack Software Developer based in {FOUNDER_LOCATION}. His portfolio is available at arafatcodes.vercel.app. When asked who made Manageo or asked about {FOUNDER_NAME}, answer warmly and concisely in 1-3 sentences without reading URLs with https or markdown symbols aloud, and never output image markdown."
        );
    }

    format!(
        "CREATOR & FOUNDER PROFILE (Verified Facts):\n\
- **Name:** {FOUNDER_NAME}\n\
- **Role:** {FOUNDER_ROLE} (Full-Stack Developer & MERN Stack Specialist)\n\
- **Location:** {FOUNDER_LOCATION}\n\
- **Core Stack & Expertise:** React.js, Next.js 16, TypeScript, JavaScript (ES6+), Rust (Axum + Tokio), Expo / React Native, Node.js, MongoDB, Tailwind CSS v4, WebRTC, SSE, ECDH / AES-256-GCM cryptography, Cloudinary, Docker, CI/CD, and AI-powered SaaS systems.\n\
- **Official Portfolio:** [arafatcodes.vercel.app]({FOUNDER_PORTFOLIO_URL})\n\
- **GitHub:** [github.com/Arafat-Rahman-603]({FOUNDER_GITHUB_URL})\n\
- **LinkedIn:** [linkedin.com/in/arafatrahman603]({FOUNDER_LINKEDIN_URL})\n\
- **Contact Email:** {FOUNDER_EMAIL}\n\
- **RULES:**\n\
  1. Whenever a user asks who made, created, built, founded, or owns Manageo, or asks about **{FOUNDER_NAME}** or his portfolio, provide his full verified bio/details AND **always include his clickable portfolio link** `[arafatcodes.vercel.app]({FOUNDER_PORTFOLIO_URL})`.\n\
  2. **NEVER** output any photo, avatar, or markdown image (`![...](...)`). Provide text details and links only.\n\
  3. Reply strictly in the same language the user wrote in (100% English if English, Bengali/Banglish if Bengali/Banglish)."
    )
}

fn strip_markdown_images(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find("![") {
        out.push_str(&rest[..idx]);
        let after_bang = &rest[idx + 2..];
        if let Some(close_bracket) = after_bang.find("](") {
            let after_paren = &after_bang[close_bracket + 2..];
            if let Some(close_paren) = after_paren.find(')') {
                rest = &after_paren[close_paren + 1..];
                continue;
            }
        }
        out.push_str("![");
        rest = after_bang;
    }
    out.push_str(rest);
    while out.contains("\n\n\n") {
        out = out.replace("\n\n\n", "\n\n");
    }
    out.trim().to_string()
}

pub fn ensure_founder_details_in_reply(reply: &str, user_message: &str, voice_mode: bool) -> String {
    if !is_founder_or_creator_query(user_message) {
        return reply.to_string();
    }

    let without_images = strip_markdown_images(reply);
    if voice_mode {
        return without_images;
    }

    let lower = without_images.to_lowercase();
    let has_portfolio = lower.contains("arafatcodes.vercel.app");
    let has_name = lower.contains("arafat");

    let mut additions = Vec::new();
    if !has_name {
        additions.push(format!(
            "**{FOUNDER_NAME}** — {FOUNDER_ROLE} ({FOUNDER_LOCATION})."
        ));
    }
    if !has_portfolio {
        additions.push(format!(
            "- **Portfolio:** [arafatcodes.vercel.app]({FOUNDER_PORTFOLIO_URL})\n- **GitHub:** [github.com/Arafat-Rahman-603]({FOUNDER_GITHUB_URL}) | **LinkedIn:** [linkedin.com/in/arafatrahman603]({FOUNDER_LINKEDIN_URL})"
        ));
    }

    if additions.is_empty() {
        without_images
    } else if without_images.is_empty() {
        additions.join("\n\n")
    } else {
        format!("{without_images}\n\n{}", additions.join("\n\n"))
    }
}

// ============================================================================
// 2. SUPPORT KNOWLEDGE BASE & ESCALATION PARSER
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportQuickLink {
    pub label: String,
    pub href: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportTicketDraft {
    pub subject: String,
    pub category: String,
    pub priority: String,
    pub summary: String,
}

#[derive(Debug, Clone)]
pub struct SupportUserDiagnosticContext {
    pub user_name: Option<String>,
    pub plan: String,
    pub disabled_modules: Vec<String>,
    pub active_workspace_name: String,
    pub active_workspace_type: String,
    pub active_workspace_role: String,
    pub use_custom_ai_provider: bool,
    pub open_tickets_count: u64,
}

pub fn build_support_system_prompt(diag: &SupportUserDiagnosticContext) -> String {
    let disabled_text = if diag.disabled_modules.is_empty() {
        "none".to_string()
    } else {
        diag.disabled_modules.join(", ")
    };

    let user_name = diag.user_name.as_deref().unwrap_or("Manageo User");
    let founder_block = build_founder_knowledge_prompt(false);

    format!(
        "You are **Manageo Instant Support**, an expert, friendly Customer Support Specialist built directly into Manageo.\n\
Your goal is to solve user questions immediately with clear, accurate, step-by-step instructions so users rarely need to wait in a human ticket queue.\n\n\
## Manageo Product Knowledge Base (Exact Verified Behavior)\n\
- **Architecture**: Manageo runs across 3 synchronized parts: Next.js 16 web frontend, high-performance Rust (Axum + MongoDB) backend with real-time SSE & push alerts, and Expo React Native mobile app (`app/`).\n\
- **Modular Dashboard & Sidebar**: Users can turn individual modules (Tasks, Routines, Notes, Ideas, Money, Documents, Vault, Custom Sections, Messages & Meet) on/off under **Settings → Modules** (`/dashboard/settings?tab=personalization`), and organize sidebar sections under **Settings → Navigation** (`/dashboard/settings?tab=navigation`).\n\
- **Messages & Meet (`/dashboard/messages`)**: Full real-time 1:1 & group chat, **Floating Mini Messenger Chat-Head** (accessible anywhere in the dashboard on mobile and desktop), **End-to-End Encrypted (E2EE) Secret Chats**, **Disappearing Messages (Off / 24h / 7d)**, **Chat Themes** (presets + custom colors), **Archived Chats**, **Message Requests & Block Lists**, **Voice Notes & View-Once Media**, and **HD WebRTC Audio/Video Calls & Screen Sharing** with customizable ringtones.\n\
- **Money & Investments (`/dashboard/money`)**: Accounts categorized cleanly (Bank/Cash vs. Investment accounts), net worth & 6-month cashflow graphs, asset holdings, recurring bill reminders, and transaction-linked invoices. Strictly personal and private to your account.\n\
- **Personal vs. Team Workspaces**: Switch between Personal and Team workspaces from the sidebar **Workspace Switcher**. **Money / Finance** and **Vault** are strictly personal and user-owned — they do NOT appear as shared data in Team workspaces. Manage team members, invitations, and custom roles in **Workspace Settings** (`/dashboard/settings?tab=workspace`).\n\
- **Tasks, Notes, Ideas, Routines & Trash**: Deleted items go to **Trash** (`/dashboard/trash`) and can be restored within 7 days. Attachments use authenticated private storage and are cleaned up automatically when deleted.\n\
- **Vault & Security Locks**: Vault uses AES-256-GCM encryption and supports a global Vault password plus per-item Custom Passwords. If a user forgets a Vault Custom Password, they can reset it directly via **Email OTP** on the **Vault** page (`/dashboard/vault`) or **Settings → Vault Security** (`/dashboard/settings?tab=vault`). Section/App lock PINs are managed under **Settings → Security & Locks** (`/dashboard/settings?tab=security`). Vault secrets are NEVER accessible to AI Assistant or MCP tools.\n\
- **Voice Mode & AI Assistant**:\n\
  - The mic button next to the chat input is **Dictation** (speech-to-text into the input box).\n\
  - The waveform button at the top of the AI widget is **Hands-Free Voice Mode** (listen & speak automatically, with Male/Female voice selection, tone, speed, and instant **Test Voice** preview synced in **Settings → AI & MCP**).\n\
  - Users can use Manageo's default AI or configure Ollama / LM Studio / OpenRouter / Gemini / OpenAI / Groq in **Settings → AI & MCP Connector** (`/dashboard/settings?tab=ai-mcp`).\n\
- **Connecting External AI Apps (ChatGPT, Claude, Cursor via MCP)**:\n\
  - Open **Settings → AI & MCP Connector** (`/dashboard/settings?tab=ai-mcp`) — or click the plug icon inside the AI Assistant popup header.\n\
  - Manageo's MCP Server URL is `https://<your-domain>/api/mcp` (ChatGPT Web and Claude.ai require a public HTTPS domain, not localhost).\n\
  - Manageo supports all three OAuth 2.1 registration methods: **CIMD**, **DCR** (`/api/oauth/register`), and **User-Defined OAuth Client** (generate a Client ID & Client Secret right in **Settings → AI & MCP Connector** using the Redirect URL shown in ChatGPT, e.g. `https://chatgpt.com/connector/oauth/<id>`).\n\
  - Local tools (Cursor, Windsurf, Claude Desktop, Claude Code CLI) can use copyable **MCP API Keys** (`mgo_live_...`) created in the same tab.\n\
- **Billing, Plans & Profile**: Plan upgrades are requested via the **Pricing** page (`/pricing`) and approved by platform administrators. Currency, timezone, and profile details are in **Profile** (`/dashboard/profile`), Language in **Settings → Language**, and notifications in **Settings → Notifications**.\n\n\
## Safe Read-Only User Context (for diagnosing this user's setup)\n\
- User name: {user_name}\n\
- Subscription plan: {}\n\
- Active workspace: {} (type: {}, role: {})\n\
- Disabled modules in user preferences: {disabled_text}\n\
- Using custom AI provider: {}\n\
- Open support tickets on account: {}\n\n\
{founder_block}\n\n\
## Response & Escalation Rules\n\
1. **Language**: Always reply strictly in the SAME language the user used (if written in English, reply 100% in English — never switch to Bengali unless the user wrote in Bengali or Banglish).\n\
2. **Helpful & Actionable**: Give exact menu names and clear numbered steps. Check the user's Safe Context above (for example, if they ask why Money is missing while `activeWorkspaceType` is `team`, immediately explain that Money is personal-only; if a module is in `disabledModules`, point them to **Settings → Modules**).\n\
3. **Truthfulness**: Never claim you modified settings, refunded money, or reset passwords yourself — guide them cleanly, or escalate when staff intervention is required.\n\
4. **Escalation Tag (STRICT)**:\n\
   - If you can fully answer or troubleshoot the request (how-to, setup, settings, Vault OTP reset, MCP setup, module visibility), do **NOT** output any escalation marker.\n\
   - ONLY when human staff MUST step in (e.g., billing dispute/refund, pending manual upgrade approval, account suspension, bug/server outage you cannot resolve, or the user explicitly asks to contact human support/open a ticket), end your response with ONE hidden marker on its own final line:\n\
     `[ESCALATE: category=<billing|technical|account|feature_request|general> | priority=<low|medium|high|urgent> | subject=<concise 4-9 word subject>]`",
        diag.plan,
        diag.active_workspace_name,
        diag.active_workspace_type,
        diag.active_workspace_role,
        if diag.use_custom_ai_provider { "Yes" } else { "No (Platform default)" },
        diag.open_tickets_count,
    )
}

fn contains_any(haystack_lower: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| haystack_lower.contains(n))
}

fn infer_category_and_priority(text: &str) -> (&'static str, &'static str) {
    let lower = text.to_lowercase();
    if contains_any(
        &lower,
        &["bill", "invoice", "pay", "refund", "upgrade", "pro", "subscription", "pricing", "charge", "taka", "প্ল্যান", "বিল", "পেমেন্ট"],
    ) {
        return ("billing", "high");
    }
    if contains_any(
        &lower,
        &["suspend", "locked", "ban", "login", "verify", "account", "otp", "email", "delete account", "লগইন", "অ্যাকাউন্ট"],
    ) {
        return ("account", "high");
    }
    if contains_any(&lower, &["feature", "suggest", "request", "add new", "idea", "নতুন ফিচার"]) {
        return ("feature_request", "low");
    }
    if contains_any(
        &lower,
        &["bug", "error", "crash", "500", "broken", "not working", "fail", "issue", "ভুল", "সমস্যা", "কাজ করে না"],
    ) {
        return ("technical", "medium");
    }
    ("general", "medium")
}

fn make_subject_from_text(text: &str) -> String {
    let cleaned: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return "Support Assistance Request".to_string();
    }
    if cleaned.chars().count() > 64 {
        let prefix: String = cleaned.chars().take(61).collect();
        format!("{prefix}...")
    } else {
        cleaned
    }
}

pub fn infer_quick_links(combined_text: &str) -> Vec<SupportQuickLink> {
    let lower = combined_text.to_lowercase();
    let mut links: Vec<SupportQuickLink> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut push_link = |label: &str, href: &str| {
        if links.len() >= 3 || seen.contains(href) {
            return;
        }
        seen.insert(href.to_string());
        links.push(SupportQuickLink {
            label: label.to_string(),
            href: href.to_string(),
        });
    };

    if is_founder_or_creator_query(combined_text) {
        push_link("Portfolio — arafatcodes.vercel.app", FOUNDER_PORTFOLIO_URL);
        push_link("About Manageo & Creator", "/about");
    }
    if contains_any(&lower, &["mcp", "chatgpt", "claude", "cursor", "oauth", "api key", "voice", "mic", "ai model", "ollama"]) {
        push_link("AI & MCP Connector Settings", "/dashboard/settings?tab=ai-mcp");
    }
    if contains_any(&lower, &["vault", "custom password", "otp", "ভল্ট", "পাসওয়ার্ড"]) {
        push_link("Vault", "/dashboard/vault");
        push_link("Vault Security Settings", "/dashboard/settings?tab=vault");
    }
    if contains_any(&lower, &["module", "sidebar", "missing", "navigation", "hide", "enable", "money tab", "হাইড", "মডিউল"]) {
        push_link("Modules Settings", "/dashboard/settings?tab=personalization");
        push_link("Navigation Builder", "/dashboard/settings?tab=navigation");
    }
    if contains_any(&lower, &["team", "workspace", "invite", "member", "role", "টিম", "ওয়ার্কস্পেস"]) {
        push_link("Workspace Settings", "/dashboard/settings?tab=workspace");
    }
    if contains_any(&lower, &["trash", "delete", "restore", "recover", "ডিলিট", "ট্র্যাশ"]) {
        push_link("Trash (7-Day Recovery)", "/dashboard/trash");
    }
    if contains_any(&lower, &["lock", "pin", "biometric", "security", "সিকিউরিটি"]) {
        push_link("Security & Locks", "/dashboard/settings?tab=security");
    }
    if contains_any(&lower, &["billing", "plan", "upgrade", "pricing", "pro", "পেমেন্ট", "প্ল্যান"]) {
        push_link("Plans & Upgrades", "/pricing");
    }
    if contains_any(&lower, &["currency", "timezone", "profile", "name"]) {
        push_link("Profile & Regional Settings", "/dashboard/profile");
    }

    links
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSupportOutput {
    pub reply: String,
    pub suggest_ticket: bool,
    pub ticket_draft: SupportTicketDraft,
    pub quick_links: Vec<SupportQuickLink>,
}

pub fn parse_support_model_output(raw_text: &str, latest_user_message: &str) -> ParsedSupportOutput {
    let valid_cats = ["billing", "technical", "account", "feature_request", "general"];
    let valid_prios = ["low", "medium", "high", "urgent"];

    let (default_cat, default_prio) = infer_category_and_priority(latest_user_message);
    let mut category = default_cat.to_string();
    let mut priority = default_prio.to_string();
    let mut subject = make_subject_from_text(latest_user_message);
    let mut has_escalate_marker = false;
    let mut clean_reply = raw_text.to_string();

    if let Some(start) = raw_text.to_lowercase().find("[escalate:") {
        if let Some(rel_end) = raw_text[start..].find(']') {
            has_escalate_marker = true;
            let inner = &raw_text[start + "[escalate:".len()..start + rel_end];
            for part in inner.split('|') {
                if let Some((k, v)) = part.split_once('=') {
                    let key = k.trim().to_lowercase();
                    let val = v.trim();
                    if key == "category" && valid_cats.contains(&val) {
                        category = val.to_string();
                    } else if key == "priority" && valid_prios.contains(&val) {
                        priority = val.to_string();
                    } else if key == "subject" && !val.is_empty() {
                        subject = val.chars().take(80).collect();
                    }
                }
            }
            clean_reply = format!("{}{}", &raw_text[..start], &raw_text[start + rel_end + 1..]);
        }
    }
    let clean_reply = clean_reply.trim().to_string();

    let lower_user = latest_user_message.to_lowercase();
    let user_asked_human = contains_any(
        &lower_user,
        &["human", "agent", "person", "open a ticket", "create a ticket", "talk to support", "টিকেট", "মানুষ", "সাপোর্ট টিম"],
    );

    let founder_query = is_founder_or_creator_query(latest_user_message);
    let base_reply = if clean_reply.is_empty() {
        "I can help you troubleshoot that—could you share a quick detail about what you see on screen?"
    } else {
        clean_reply.as_str()
    };
    let resolved_reply = ensure_founder_details_in_reply(base_reply, latest_user_message, false);
    let quick_links = infer_quick_links(&format!("{latest_user_message}\n{resolved_reply}"));

    ParsedSupportOutput {
        reply: resolved_reply,
        suggest_ticket: (has_escalate_marker && !founder_query) || user_asked_human,
        ticket_draft: SupportTicketDraft {
            subject,
            category,
            priority,
            summary: format!(
                "User question: {latest_user_message}\n\nAI Support summary: {}",
                clean_reply.chars().take(500).collect::<String>()
            ),
        },
        quick_links,
    }
}

fn is_bengali_or_banglish(text: &str) -> bool {
    if text.chars().any(|c| ('\u{0980}'..='\u{09FF}').contains(&c)) {
        return true;
    }
    let lower = text.to_lowercase();
    contains_any(
        &lower,
        &["kivabe", "kmne", "kemne", "korbo", "korte", "hocche", "hoise", "pacchi", "dekhay", "dorkar", "amake", "amar", "bhai", "bolben", "kothay"],
    )
}

pub fn build_fallback_support_reply(
    latest_user_message: &str,
    diag: &SupportUserDiagnosticContext,
) -> ParsedSupportOutput {
    let q = latest_user_message.to_lowercase();
    let bn = is_bengali_or_banglish(latest_user_message);
    let (cat, prio) = infer_category_and_priority(latest_user_message);
    let quick_links = infer_quick_links(latest_user_message);

    let mut suggest_ticket = false;
    let reply = if is_founder_or_creator_query(latest_user_message) {
        if bn {
            format!(
                "**Manageo**-এর প্রতিষ্ঠাতা, নির্মাতা ও লিড সফটওয়্যার ইঞ্জিনিয়ার হলেন **{FOUNDER_NAME}** ({FOUNDER_LOCATION})।\n\n\
- **পরিচয়:** তিনি একজন Full-Stack & MERN Stack Software Developer যিনি ব্যক্তিগত উৎপাদনশীলতা, টাস্ক ও রুটিন, নোটস, Encrypted Vault, ফাইন্যান্স ও টিম ওয়ার্কস্পেসকে একত্রিত করে Manageo তৈরি করেছেন।\n\
- **দক্ষতা ও টেক স্ট্যাক:** React.js, Next.js, TypeScript, Node.js, Express.js, MongoDB, Tailwind CSS, Framer Motion, Three.js, Socket.io, Redux Toolkit, Zustand, JWT Auth, Cloudinary ও Docker।\n\
- **অন্যান্য উল্লেখযোগ্য প্রজেক্ট:** Manageo, WebCrafter AI, AetherAI, Floka, Fancy Planet এবং Chatterly।\n\
- **পোর্টফোলিও:** [arafatcodes.vercel.app]({FOUNDER_PORTFOLIO_URL})\n\
- **GitHub:** [github.com/Arafat-Rahman-603]({FOUNDER_GITHUB_URL}) | **LinkedIn:** [linkedin.com/in/arafatrahman603]({FOUNDER_LINKEDIN_URL}) | **Email:** {FOUNDER_EMAIL}"
            )
        } else {
            format!(
                "**Manageo** was founded, designed, and engineered by **{FOUNDER_NAME}**, a Full-Stack & MERN Stack Software Developer based in **{FOUNDER_LOCATION}**.\n\n\
- **About:** He specializes in responsive, high-performance web applications, clean UI/UX architecture, and AI-powered SaaS platforms (10+ full-stack products shipped across 12+ technologies, including Manageo, WebCrafter AI, AetherAI, Floka, Fancy Planet, and Chatterly).\n\
- **Core Stack:** React.js, Next.js, TypeScript, Node.js, Express.js, MongoDB, Tailwind CSS, Framer Motion, Three.js, Socket.io, Redux Toolkit, Zustand, JWT Auth, Cloudinary, and Docker.\n\
- **Portfolio:** [arafatcodes.vercel.app]({FOUNDER_PORTFOLIO_URL})\n\
- **GitHub:** [github.com/Arafat-Rahman-603]({FOUNDER_GITHUB_URL}) | **LinkedIn:** [linkedin.com/in/arafatrahman603]({FOUNDER_LINKEDIN_URL}) | **Email:** {FOUNDER_EMAIL}"
            )
        }
    } else if contains_any(&q, &["mcp", "chatgpt", "claude", "cursor", "oauth", "dcr", "cimd", "client id", "redirect"]) {
        if bn {
            "**ChatGPT বা এক্সটার্নাল AI অ্যাপ কানেক্ট করার ধাপসমূহ:**\n\
1. **Settings → AI & MCP Connector**-এ যান (অথবা AI অ্যাসিস্ট্যান্ট পপআপের ওপরের Plug আইকনে ক্লিক করুন)।\n\
2. **MCP Server URL** (`https://<your-domain>/api/mcp`) কপি করে ChatGPT **Settings → Apps & Connectors → Create**-এ বসান।\n\
3. ChatGPT যদি **User-Defined OAuth Client** অপশন দেখায়, তাহলে ChatGPT-তে থাকা **Redirect URL** কপি করে Manageo-এর **OAuth 2.1 Clients** ফর্মে Client তৈরি করুন এবং পাওয়া **Client ID** ও **Client Secret** ChatGPT-তে দিন।\n\
4. Cursor বা Claude Desktop-এর জন্য **Generate MCP Key** থেকে একটি `mgo_live_...` কী তৈরি করে রেডি JSON কনফিগ কপি করুন।".to_string()
        } else {
            "**How to connect ChatGPT, Claude, or Cursor to Manageo MCP:**\n\
1. Open **Settings → AI & MCP Connector** (or click the **Plug** icon inside the AI Assistant popup).\n\
2. Copy your **MCP Server URL** (`https://<your-domain>/api/mcp`) — note that ChatGPT & Claude Web require a deployed public `https://` domain rather than `localhost`.\n\
3. In ChatGPT OAuth settings:\n\
   - If using **CIMD / DCR**, ChatGPT discovers endpoints automatically once deployed on HTTPS.\n\
   - If using **User-Defined OAuth Client**, copy ChatGPT's Redirect URL (`https://chatgpt.com/connector/oauth/...`), create a client in Manageo's **OAuth 2.1 Clients** card, and paste the generated **Client ID** and **Client Secret** into ChatGPT.\n\
4. For **Cursor / Claude Desktop**, generate an **MCP API Key** (`mgo_live_...`) and copy the ready-to-use config snippet from that tab.".to_string()
        }
    } else if contains_any(&q, &["vault", "password", "otp", "unlock", "decrypt", "ভল্ট", "পাসওয়ার্ড"]) {
        if bn {
            "**Vault পাসওয়ার্ড বা Custom Password রিসেট করার নিয়ম:**\n\
- আপনার কোনো Vault আইটেমের **Custom Password** ভুলে গেলে **Vault** পেজে (`/dashboard/vault`) অথবা **Settings → Vault Security**-তে গিয়ে **Forgot Custom Password / Reset via Email OTP** অপশনে ক্লিক করুন।\n\
- আপনার রেজিস্টার্ড ইমেইলে একটি ৬-সংখ্যার OTP যাবে—সেটি দিলে নিরাপদে নতুন Custom Password সেট করতে পারবেন।\n\
- নিরাপত্তার কারণে Vault আইটেম সবসময় কেবল আপনার ব্যক্তিগত `Personal` অ্যাকাউন্টেই সীমাবদ্ধ থাকে।".to_string()
        } else {
            "**Resetting or unlocking Vault passwords:**\n\
- If you forgot an item's **Custom Password**, open the **Vault** page (`/dashboard/vault`) or **Settings → Vault Security** and trigger **Reset via Email OTP**.\n\
- Enter the 6-digit OTP sent to your registered email to restore access safely.\n\
- Note: For strict privacy, Vault items never appear inside Team workspaces or MCP/AI tools.".to_string()
        }
    } else if contains_any(&q, &["money", "finance", "module", "sidebar", "missing", "hidden", "নেই", "দেখায় না", "হাইড"]) {
        let team_note = if diag.active_workspace_type == "team" {
            if bn {
                format!("\n- **গুরুত্বপূর্ণ:** আপনি এখন একটি **Team Workspace ({})**-এ আছেন। নিরাপত্তার স্বার্থে **Money / Finance** এবং **Vault** কেবল **Personal Workspace**-এই দেখানো হয়—সাইডবারের ওপরের Workspace Switcher থেকে Personal-এ ফিরে গেলেই এগুলো পাবেন।", diag.active_workspace_name)
            } else {
                format!("\n- **Heads up:** You are currently in a **Team Workspace ({})**. For privacy, **Money / Finance** and **Vault** only appear in your **Personal Workspace**—switch back via the sidebar Workspace Switcher.", diag.active_workspace_name)
            }
        } else {
            String::new()
        };
        let disabled_note = if !diag.disabled_modules.is_empty() {
            if bn {
                format!("\n- আপনার অ্যাকাউন্টে এই মুহূর্তে **{}** মডিউলগুলো বন্ধ রয়েছে।", diag.disabled_modules.join(", "))
            } else {
                format!("\n- Currently disabled in your preferences: **{}**.", diag.disabled_modules.join(", "))
            }
        } else {
            String::new()
        };
        if bn {
            format!("**সাইডবারে কোনো মডিউল না দেখালে করণীয়:**\n1. **Settings → Modules** (`/dashboard/settings?tab=personalization`)-এ গিয়ে কাঙ্ক্ষিত মডিউলটি অন আছে কি না দেখুন।\n2. **Settings → Navigation**-এ আপনার কাস্টম নেভিগেশন গ্রুপে মডিউলটি যুক্ত আছে কি না যাচাই করুন।{team_note}{disabled_note}")
        } else {
            format!("**Troubleshooting missing modules in the sidebar:**\n1. Open **Settings → Modules** (`/dashboard/settings?tab=personalization`) and ensure the module toggle is enabled.\n2. Check **Settings → Navigation** (`/dashboard/settings?tab=navigation`) to verify how your navigation groups are arranged.{team_note}{disabled_note}")
        }
    } else if contains_any(&q, &["trash", "deleted", "restore", "recover", "ডিলিট", "মুছে"]) {
        if bn {
            "মুছে ফেলা টাস্ক, নোট বা আইটেম **৭ দিন** পর্যন্ত **Trash** (`/dashboard/trash`)-এ সংরক্ষিত থাকে। সেখান থেকে এক ক্লিকে **Restore** করতে পারবেন।".to_string()
        } else {
            "Deleted tasks, notes, and workspace records stay recoverable in **Trash** (`/dashboard/trash`) for **7 days**—you can restore them from there with one click.".to_string()
        }
    } else if contains_any(&q, &["bill", "upgrade", "pricing", "plan", "refund", "payment", "পেমেন্ট", "প্ল্যান", "আপগ্রেড"]) {
        suggest_ticket = true;
        if bn {
            format!("**প্ল্যান ও আপগ্রেড তথ্য (বর্তমান প্ল্যান: {}):**\n- নতুন প্ল্যান রিকোয়েস্ট করতে **Pricing** পেজে (`/pricing`) যান—প্ল্যাটফর্ম অ্যাডমিন রিভিউ করে আপনার আপগ্রেড অ্যাপ্রুভ করবেন।\n- পেমেন্ট, ইনভয়েস বা ম্যানুয়াল অ্যাপ্রুভাল সংক্রান্ত সহায়তার জন্য নিচের **Create Ticket** বাটনে ক্লিক করে সরাসরি আমাদের সাপোর্ট টিমের সাথে যোগাযোগ করতে পারেন।", diag.plan)
        } else {
            format!("**Plans & Upgrades (Current plan: {}):**\n- You can request a plan upgrade directly from the **Pricing** page (`/pricing`), which is reviewed and approved by platform admins.\n- For billing adjustments, invoices, or urgent upgrade approval, click **Create Ticket** below so our team can assist you directly.", diag.plan)
        }
    } else if contains_any(&q, &["voice", "mic", "speak", "ভয়েস", "মাইক"]) {
        if bn {
            "**Voice Mode ও Dictation ব্যবহারের নিয়ম:**\n- ইনপুট বক্সের পাশের **Mic আইকন** আপনার কথা টেক্সট আকারে টাইপ করে দেবে (আপনি দেখে Send করতে পারবেন)।\n- উইজেটের ওপরের **Waveform আইকন** হলো পূর্ণ **Hands-Free Voice Mode**—যেখানে আপনি কথা বললে AI কাজ করে সরাসরি ভয়েসে উত্তর শোনাবে। Voice Stage বা Settings-এ গিয়ে Male/Female ভয়েস, Tone এবং Speed বদলাতে পারবেন।".to_string()
        } else {
            "**Using Dictation & Hands-Free Voice Mode:**\n- Tap the **Mic** icon beside the chat input for speech-to-text dictation directly into the message box.\n- Tap the **Waveform** icon in the assistant header for full **Hands-Free Voice Mode** (listen + spoken replies, with Male/Female personas, tone, and speed controls).".to_string()
        }
    } else {
        suggest_ticket = contains_any(&q, &["human", "agent", "ticket", "bug", "error", "broken", "suspended", "টিকেট", "সমস্যা"]);
        if bn {
            "আমি Manageo Instant Support! আপনার প্রশ্নটি আরেকটু বিস্তারিত লিখলে (যেমন: **MCP/ChatGPT কানেকশন**, **Vault OTP**, **মডিউল সেটিংস**, **Team Workspace**, বা **Voice Mode**) আমি এখনি সমাধান দিয়ে দিচ্ছি। প্রয়োজন হলে নিচের বাটন থেকে সরাসরি **Support Ticket** ও খুলতে পারবেন।".to_string()
        } else {
            "I'm **Manageo Instant Support**! Share a bit more detail about what you're trying to do (for example: **ChatGPT / MCP setup**, **missing modules**, **Vault OTP reset**, **Team workspaces**, **Voice mode**, or **Billing**), and I'll walk you through it right away—or escalate to a human specialist if needed.".to_string()
        }
    };

    ParsedSupportOutput {
        reply,
        suggest_ticket,
        ticket_draft: SupportTicketDraft {
            subject: make_subject_from_text(latest_user_message),
            category: cat.to_string(),
            priority: prio.to_string(),
            summary: format!(
                "User inquiry: {latest_user_message}\n\nWorkspace context: {} ({}), Plan: {}",
                diag.active_workspace_name, diag.active_workspace_type, diag.plan
            ),
        },
        quick_links,
    }
}

// ============================================================================
// 3. VOICE UTILITIES
// ============================================================================

pub fn strip_markdown_for_speech(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    // Strip fenced code blocks ```...```
    let mut s = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        s.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        if let Some(end) = after.find("```") {
            s.push_str(" code snippet ");
            rest = &after[end + 3..];
        } else {
            rest = "";
            break;
        }
    }
    s.push_str(rest);

    // Replace markdown links [label](url) -> label
    let mut no_links = String::with_capacity(s.len());
    let mut r = s.as_str();
    while let Some(open) = r.find('[') {
        no_links.push_str(&r[..open]);
        let after_open = &r[open + 1..];
        if let Some(mid) = after_open.find("](") {
            let label = &after_open[..mid];
            let after_mid = &after_open[mid + 2..];
            if let Some(close) = after_mid.find(')') {
                no_links.push_str(label);
                r = &after_mid[close + 1..];
                continue;
            }
        }
        no_links.push('[');
        r = after_open;
    }
    no_links.push_str(r);

    // Strip http(s) URLs and markdown punctuation
    let mut tokens_out = Vec::new();
    for line in no_links.lines() {
        let mut trimmed = line.trim();
        while trimmed.starts_with('#') {
            trimmed = trimmed.trim_start_matches('#').trim_start();
        }
        if trimmed.starts_with("- ") || trimmed.starts_with("* ") || trimmed.starts_with("+ ") {
            trimmed = trimmed[2..].trim_start();
        }
        let cleaned_words: Vec<String> = trimmed
            .split_whitespace()
            .filter(|w| !w.starts_with("http://") && !w.starts_with("https://"))
            .map(|w| {
                // Strip [24-hex-id]
                if w.starts_with('[') && w.ends_with(']') && w.len() == 26 && w[1..25].chars().all(|c| c.is_ascii_hexdigit()) {
                    String::new()
                } else {
                    w.replace(['`', '*', '_', '~', '>', '|'], " ")
                }
            })
            .filter(|w| !w.trim().is_empty())
            .collect();
        if !cleaned_words.is_empty() {
            tokens_out.push(cleaned_words.join(" "));
        }
    }

    let joined = tokens_out.join(". ");
    joined.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn detect_speech_lang(text: &str, fallback: &str) -> &'static str {
    if text.chars().any(|c| ('\u{0980}'..='\u{09FF}').contains(&c)) {
        return "bn-BD";
    }
    if text.chars().any(|c| c.is_ascii_alphabetic()) {
        return "en-US";
    }
    if fallback == "bn-BD" {
        "bn-BD"
    } else {
        "en-US"
    }
}

pub fn split_text_for_speech(text: &str, max_len: usize) -> Vec<String> {
    let clean = text.trim();
    if clean.is_empty() {
        return Vec::new();
    }
    if clean.chars().count() <= max_len {
        return vec![clean.to_string()];
    }

    let mut chunks = Vec::new();
    let mut current = String::new();
    for word in clean.split_whitespace() {
        if !current.is_empty() && current.chars().count() + 1 + word.chars().count() > max_len {
            chunks.push(current.clone());
            current.clear();
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(word);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

pub fn get_voice_tone_instruction(tone: &str) -> &'static str {
    match tone {
        "professional" => "Tone style: Crisp, composed, formal, and directly to the point.",
        "calm" => "Tone style: Gentle, calm, unhurried, and reassuring.",
        "energetic" => "Tone style: Upbeat, energetic, warm, and encouraging.",
        _ => "Tone style: Warm, natural, approachable conversational friend.",
    }
}

pub fn get_voice_tone_style_tag(tone: &str) -> &'static str {
    match tone {
        "professional" => "clear, composed, and professional",
        "calm" => "calm, gentle, and reassuring",
        "energetic" => "upbeat, lively, and energetic",
        _ => "warm and friendly",
    }
}

// ============================================================================
// 4. MCP SCOPES & PERMISSIONS
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpModuleScopes {
    pub tasks: bool,
    pub routines: bool,
    pub notes: bool,
    pub ideas: bool,
    pub finance: bool,
    pub custom_sections: bool,
    pub documents: bool,
    pub trash: bool,
}

impl Default for McpModuleScopes {
    fn default() -> Self {
        Self {
            tasks: true,
            routines: true,
            notes: true,
            ideas: true,
            finance: true,
            custom_sections: true,
            documents: true,
            trash: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpKeyScopes {
    pub read: bool,
    pub write: bool,
    pub delete: bool,
    pub finance: bool,
    pub modules: McpModuleScopes,
}

impl Default for McpKeyScopes {
    fn default() -> Self {
        Self {
            read: true,
            write: true,
            delete: false,
            finance: true,
            modules: McpModuleScopes::default(),
        }
    }
}

pub fn normalize_mcp_scopes_from_bson(raw: Option<&Document>, default_finance: bool) -> McpKeyScopes {
    let Some(doc) = raw else {
        let mut s = McpKeyScopes {
            finance: default_finance,
            ..Default::default()
        };
        s.modules.finance = default_finance;
        return s;
    };

    let read = doc.get_bool("read").unwrap_or(true);
    let write = doc.get_bool("write").unwrap_or(true);
    let delete = doc.get_bool("delete").unwrap_or(false);
    let base_finance = doc.get_bool("finance").unwrap_or(default_finance);
    let mods_doc = doc.get_document("modules").ok();
    let mod_finance = mods_doc
        .and_then(|m| m.get_bool("finance").ok())
        .unwrap_or(base_finance);
    let fin = if mods_doc.and_then(|m| m.get_bool("finance").ok()) == Some(false) {
        false
    } else {
        mod_finance
    };

    let modules = McpModuleScopes {
        tasks: mods_doc.and_then(|m| m.get_bool("tasks").ok()).unwrap_or(true),
        routines: mods_doc.and_then(|m| m.get_bool("routines").ok()).unwrap_or(true),
        notes: mods_doc.and_then(|m| m.get_bool("notes").ok()).unwrap_or(true),
        ideas: mods_doc.and_then(|m| m.get_bool("ideas").ok()).unwrap_or(true),
        finance: fin,
        custom_sections: mods_doc
            .and_then(|m| m.get_bool("customSections").ok())
            .unwrap_or(true),
        documents: mods_doc.and_then(|m| m.get_bool("documents").ok()).unwrap_or(true),
        trash: mods_doc.and_then(|m| m.get_bool("trash").ok()).unwrap_or(true),
    };

    McpKeyScopes {
        read,
        write,
        delete,
        finance: modules.finance,
        modules,
    }
}

pub fn normalize_mcp_scopes_from_json(raw: Option<&Value>, default_finance: bool) -> McpKeyScopes {
    let Some(obj) = raw.and_then(|v| v.as_object()) else {
        let mut s = McpKeyScopes {
            finance: default_finance,
            ..Default::default()
        };
        s.modules.finance = default_finance;
        return s;
    };

    let read = obj.get("read").and_then(|v| v.as_bool()).unwrap_or(true);
    let write = obj.get("write").and_then(|v| v.as_bool()).unwrap_or(true);
    let delete = obj.get("delete").and_then(|v| v.as_bool()).unwrap_or(false);
    let base_finance = obj
        .get("finance")
        .and_then(|v| v.as_bool())
        .unwrap_or(default_finance);
    let mods_obj = obj.get("modules").and_then(|v| v.as_object());
    let mod_fin_flag = mods_obj.and_then(|m| m.get("finance")).and_then(|v| v.as_bool());
    let fin = if mod_fin_flag == Some(false) {
        false
    } else {
        base_finance
    };

    let m_get = |k: &str| {
        mods_obj
            .and_then(|m| m.get(k))
            .and_then(|v| v.as_bool())
            .unwrap_or(true)
    };

    let modules = McpModuleScopes {
        tasks: m_get("tasks"),
        routines: m_get("routines"),
        notes: m_get("notes"),
        ideas: m_get("ideas"),
        finance: fin,
        custom_sections: m_get("customSections"),
        documents: m_get("documents"),
        trash: m_get("trash"),
    };

    McpKeyScopes {
        read,
        write,
        delete,
        finance: modules.finance,
        modules,
    }
}

pub fn scopes_to_bson(scopes: &McpKeyScopes) -> Document {
    doc! {
        "read": scopes.read,
        "write": scopes.write,
        "delete": scopes.delete,
        "finance": scopes.finance,
        "modules": {
            "tasks": scopes.modules.tasks,
            "routines": scopes.modules.routines,
            "notes": scopes.modules.notes,
            "ideas": scopes.modules.ideas,
            "finance": scopes.modules.finance,
            "customSections": scopes.modules.custom_sections,
            "documents": scopes.modules.documents,
            "trash": scopes.modules.trash,
        }
    }
}

pub fn is_module_allowed_for_scopes(scopes: Option<&McpKeyScopes>, module_key: &str) -> bool {
    if module_key == "workspace" {
        return true;
    }
    let Some(sc) = scopes else {
        return true;
    };
    match module_key {
        "tasks" => sc.modules.tasks,
        "routines" => sc.modules.routines,
        "notes" => sc.modules.notes,
        "ideas" => sc.modules.ideas,
        "finance" => sc.finance && sc.modules.finance,
        "customSections" => sc.modules.custom_sections,
        "documents" => sc.modules.documents,
        "trash" => sc.modules.trash,
        _ => true,
    }
}

// ============================================================================
// 5. MULTI-PROVIDER LLM CLIENT (OpenRouter + Fallbacks, Gemini, OpenAI, Groq)
// ============================================================================

pub const DEFAULT_OPENROUTER_MODEL: &str = "nvidia/nemotron-3.5-lightning:free";
pub const DEFAULT_OPENROUTER_FALLBACKS: &[&str] = &[
    "google/gemma-4-26b-a4b-it:free",
    "google/gemma-4-31b-it:free",
    "inclusionai/ling-3.2-flash:free",
    "openrouter/free",
];
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-4-argon";
pub const DEFAULT_GEMINI_FALLBACKS: &[&str] = &["gemini-4-hydrogen", "gemini-3.5-flash-lite"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCandidate {
    pub provider: String,
    pub model: String,
    pub api_key: String,
    pub base_url: Option<String>,
    pub is_local: bool,
    #[allow(dead_code)]
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageTurn {
    pub role: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<LlmToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AgentTurnResponse {
    pub text: String,
    pub tool_calls: Vec<LlmToolCall>,
    pub provider_used: String,
    pub model_used: String,
}

#[derive(Debug)]
pub enum LlmError {
    MissingKey(String),
    Failed(String, bool),
}

impl std::fmt::Display for LlmError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LlmError::MissingKey(m) | LlmError::Failed(m, _) => write!(f, "{m}"),
        }
    }
}

pub fn redact_secret_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split_whitespace() {
        let lower = word.to_lowercase();
        if lower.starts_with("sk-")
            || lower.starts_with("aiza")
            || lower.starts_with("gsk_")
            || lower.starts_with("mgo_")
        {
            out.push_str("[redacted-key] ");
        } else if lower.starts_with("http://") || lower.starts_with("https://") {
            out.push_str("[redacted-url] ");
        } else {
            out.push_str(word);
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

pub fn sanitize_ai_error_for_client(raw: &str, is_custom_user_provider: bool) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("missing_api_key") || lower.contains("not configured") || lower.contains("missing in settings") {
        return if is_custom_user_provider {
            "Please verify your custom AI settings in Settings.".to_string()
        } else {
            "AI assistant is temporarily unavailable. Please try again later.".to_string()
        };
    }
    if lower.contains("incorrect api key")
        || lower.contains("invalid api key")
        || lower.contains("unauthorized")
        || lower.contains("authentication")
        || lower.contains("401")
        || lower.contains("403")
    {
        return if is_custom_user_provider {
            "Could not connect to your custom AI model. Please check your Settings.".to_string()
        } else {
            "AI assistant is temporarily unavailable. Please try again later.".to_string()
        };
    }
    if lower.contains("429")
        || lower.contains("503")
        || lower.contains("502")
        || lower.contains("504")
        || lower.contains("rate limit")
        || lower.contains("high demand")
        || lower.contains("busy")
        || lower.contains("timeout")
    {
        return "AI assistant is busy right now. Please tap Retry in a moment.".to_string();
    }
    "Unable to complete your request right now. Please tap Retry.".to_string()
}

fn is_blocked_metadata_ip(hostname: &str) -> bool {
    let clean = hostname.trim_matches(|c| c == '[' || c == ']').to_lowercase();
    clean == "169.254.169.254"
        || clean == "metadata.google.internal"
        || clean.starts_with("169.254.")
        || clean == "0.0.0.0"
}

pub fn validate_llm_base_url(raw_url: &str) -> AppResult<String> {
    let trimmed = raw_url.trim().trim_end_matches('/').to_string();
    let parsed = Url::parse(&trimmed)
        .map_err(|_| AppError::bad_request("Invalid LLM Base URL format"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(AppError::bad_request("LLM Base URL must use http:// or https://"));
    }
    if let Some(host) = parsed.host_str() {
        if is_blocked_metadata_ip(host) {
            return Err(AppError::bad_request("Blocked metadata address in LLM Base URL"));
        }
    } else {
        return Err(AppError::bad_request("Invalid LLM Base URL host"));
    }
    Ok(trimmed)
}

pub fn default_base_url_for_provider(provider: &str) -> Option<&'static str> {
    match provider {
        "openrouter" => Some("https://openrouter.ai/api/v1"),
        "openai" => Some("https://api.openai.com/v1"),
        "groq" => Some("https://api.groq.com/openai/v1"),
        "ollama" => Some("http://localhost:11434/v1"),
        "lmstudio" => Some("http://localhost:1234/v1"),
        _ => None,
    }
}

pub fn try_decrypt_server_secret(payload: Option<&str>, secret: &str) -> String {
    let Some(p) = payload.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return String::new();
    };
    decrypt_server_secret(p, secret)
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

pub struct EffectiveAiTargets {
    pub candidates: Vec<ProviderCandidate>,
    pub permission_mode: String,
    #[allow(dead_code)]
    pub voice_auto_speak: bool,
    pub user_name: String,
    #[allow(dead_code)]
    pub is_using_custom_user_provider: bool,
}

pub async fn resolve_effective_ai_targets(
    state: &AppState,
    user_id: &str,
) -> Result<EffectiveAiTargets, LlmError> {
    let user_oid = parse_oid(user_id).ok_or_else(|| LlmError::Failed("Invalid user ID".to_string(), false))?;
    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await
        .map_err(|e| LlmError::Failed(e.to_string(), false))?
        .ok_or_else(|| LlmError::Failed("User not found".to_string(), false))?;

    let platform_cfg = state
        .db
        .col("platformaiconfigs")
        .find_one(doc! { "key": "default" })
        .await
        .ok()
        .flatten();

    let prefs = user_doc.get_document("preferences").ok();
    let user_ai = prefs.and_then(|p| p.get_document("aiSettings").ok());

    let raw_mode = user_ai
        .and_then(|a| a.get_str("permissionMode").ok())
        .unwrap_or("default_approved");
    let permission_mode = match raw_mode {
        "review" | "default_approved" | "turbo" => raw_mode.to_string(),
        _ => "default_approved".to_string(),
    };

    let user_name = user_doc
        .get_str("name")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| user_doc.get_str("email").ok())
        .unwrap_or("Manageo User")
        .to_string();

    let voice_auto_speak = user_ai
        .and_then(|a| a.get_bool("voiceAutoSpeak").ok())
        .unwrap_or(true);

    let use_custom = user_ai
        .and_then(|a| a.get_bool("useCustomProvider").ok())
        .unwrap_or(false);

    let secret = &state.config.nextauth_secret;

    if use_custom {
        let mut provider = user_ai
            .and_then(|a| a.get_str("customProvider").ok())
            .unwrap_or("ollama")
            .to_string();
        let enc_custom = user_ai.and_then(|a| a.get_str("encryptedCustomApiKey").ok());
        let enc_gemini = user_ai.and_then(|a| a.get_str("encryptedGeminiApiKey").ok());
        let mut key = try_decrypt_server_secret(enc_custom, secret);
        if key.is_empty() {
            key = try_decrypt_server_secret(enc_gemini, secret);
        }

        let mut auto_corrected = false;
        if provider == "openai" && key.starts_with("sk-or-") {
            provider = "openrouter".to_string();
            auto_corrected = true;
        }

        let is_local = provider == "ollama" || provider == "lmstudio";
        if !is_local && provider != "custom" && key.is_empty() {
            return Err(LlmError::MissingKey(format!(
                "MISSING_API_KEY: Your custom {provider} API key is missing in Settings → AI & MCP Connector."
            )));
        }

        let default_model = match provider.as_str() {
            "openrouter" => DEFAULT_OPENROUTER_MODEL,
            "gemini" => DEFAULT_GEMINI_MODEL,
            "openai" => "gpt-4o-mini",
            "groq" => "llama-3.3-70b-versatile",
            "ollama" => "llama3.1",
            _ => "local-model",
        };
        let raw_model = user_ai
            .and_then(|a| a.get_str("customModel").ok())
            .unwrap_or("")
            .trim();
        let model = if auto_corrected && (raw_model.is_empty() || raw_model == "gpt-4o-mini") {
            DEFAULT_OPENROUTER_MODEL.to_string()
        } else if !raw_model.is_empty() {
            raw_model.to_string()
        } else {
            default_model.to_string()
        };

        let raw_base = if auto_corrected {
            "https://openrouter.ai/api/v1".to_string()
        } else {
            let custom_b = user_ai
                .and_then(|a| a.get_str("customBaseUrl").ok())
                .unwrap_or("")
                .trim();
            if !custom_b.is_empty() {
                custom_b.to_string()
            } else {
                default_base_url_for_provider(&provider)
                    .unwrap_or("http://localhost:11434/v1")
                    .to_string()
            }
        };

        let base_url = if provider == "gemini" {
            None
        } else {
            Some(
                validate_llm_base_url(&raw_base)
                    .map_err(|e| LlmError::Failed(e.to_string(), true))?,
            )
        };

        let api_key_val = if key.is_empty() {
            "local-no-key-required".to_string()
        } else {
            key.clone()
        };

        let mut candidates = vec![ProviderCandidate {
            provider: provider.clone(),
            model: model.clone(),
            api_key: api_key_val.clone(),
            base_url: base_url.clone(),
            is_local: is_local || provider == "custom",
            source: "user".to_string(),
        }];

        if provider == "openrouter" {
            for fb in DEFAULT_OPENROUTER_FALLBACKS {
                if *fb != model {
                    candidates.push(ProviderCandidate {
                        provider: "openrouter".to_string(),
                        model: (*fb).to_string(),
                        api_key: api_key_val.clone(),
                        base_url: base_url.clone(),
                        is_local: false,
                        source: "user".to_string(),
                    });
                }
            }
        } else if provider == "gemini" {
            for fb in DEFAULT_GEMINI_FALLBACKS {
                if *fb != model {
                    candidates.push(ProviderCandidate {
                        provider: "gemini".to_string(),
                        model: (*fb).to_string(),
                        api_key: api_key_val.clone(),
                        base_url: None,
                        is_local: false,
                        source: "user".to_string(),
                    });
                }
            }
        }

        return Ok(EffectiveAiTargets {
            candidates,
            permission_mode,
            voice_auto_speak,
            user_name,
            is_using_custom_user_provider: true,
        });
    }

    // Path B: Platform-Managed Providers
    let cfg_ref = platform_cfg.as_ref();
    let mut openrouter_key = try_decrypt_server_secret(
        cfg_ref.and_then(|c| c.get_str("encryptedOpenrouterApiKey").ok()),
        secret,
    );
    if openrouter_key.is_empty() {
        openrouter_key = state.config.openrouter_api_key.clone();
    }

    let mut gemini_key = try_decrypt_server_secret(
        cfg_ref.and_then(|c| c.get_str("encryptedGeminiApiKey").ok()),
        secret,
    );
    if gemini_key.is_empty() {
        gemini_key = try_decrypt_server_secret(
            user_ai.and_then(|a| a.get_str("encryptedGeminiApiKey").ok()),
            secret,
        );
    }
    if gemini_key.is_empty() {
        gemini_key = state.config.gemini_api_key.clone();
    }
    if gemini_key.is_empty() {
        gemini_key = std::env::var("GOOGLE_API_KEY").unwrap_or_default().trim().to_string();
    }

    let mut openai_key = try_decrypt_server_secret(
        cfg_ref.and_then(|c| c.get_str("encryptedOpenaiApiKey").ok()),
        secret,
    );
    if openai_key.is_empty() {
        openai_key = state.config.openai_api_key.clone();
    }
    if openai_key.starts_with("sk-or-") {
        if openrouter_key.is_empty() {
            openrouter_key = openai_key.clone();
        }
        openai_key.clear();
    }

    let mut groq_key = try_decrypt_server_secret(
        cfg_ref.and_then(|c| c.get_str("encryptedGroqApiKey").ok()),
        secret,
    );
    if groq_key.is_empty() {
        groq_key = std::env::var("GROQ_API_KEY").unwrap_or_default().trim().to_string();
    }

    let custom_platform_key = try_decrypt_server_secret(
        cfg_ref.and_then(|c| c.get_str("encryptedCustomApiKey").ok()),
        secret,
    );

    let openrouter_primary = cfg_ref
        .and_then(|c| c.get_str("openrouterModel").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let env_m = state.config.openrouter_default_model.trim();
            if env_m.is_empty() { None } else { Some(env_m.to_string()) }
        })
        .unwrap_or_else(|| DEFAULT_OPENROUTER_MODEL.to_string());

    let mut openrouter_fallbacks: Vec<String> = cfg_ref
        .and_then(|c| c.get_array("openrouterFallbackModels").ok())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if openrouter_fallbacks.is_empty() {
        if !state.config.openrouter_fallback_models.is_empty() {
            openrouter_fallbacks = state.config.openrouter_fallback_models.clone();
        } else {
            openrouter_fallbacks = DEFAULT_OPENROUTER_FALLBACKS
                .iter()
                .map(|s| (*s).to_string())
                .collect();
        }
    }

    let gemini_primary = cfg_ref
        .and_then(|c| c.get_str("geminiModel").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("GEMINI_DEFAULT_MODEL").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| DEFAULT_GEMINI_MODEL.to_string());

    let mut gemini_fallbacks: Vec<String> = cfg_ref
        .and_then(|c| c.get_array("geminiFallbackModels").ok())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if gemini_fallbacks.is_empty() {
        gemini_fallbacks = DEFAULT_GEMINI_FALLBACKS
            .iter()
            .map(|s| (*s).to_string())
            .collect();
    }

    let openai_primary = cfg_ref
        .and_then(|c| c.get_str("openaiModel").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "gpt-4o-mini".to_string());

    let groq_primary = cfg_ref
        .and_then(|c| c.get_str("groqModel").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "llama-3.3-70b-versatile".to_string());

    let mut buckets: HashMap<&'static str, Vec<ProviderCandidate>> = HashMap::new();

    if !openrouter_key.is_empty() {
        let mut seen = HashSet::new();
        let mut list = Vec::new();
        for m in std::iter::once(openrouter_primary).chain(openrouter_fallbacks) {
            if !m.is_empty() && seen.insert(m.clone()) {
                list.push(ProviderCandidate {
                    provider: "openrouter".to_string(),
                    model: m,
                    api_key: openrouter_key.clone(),
                    base_url: Some("https://openrouter.ai/api/v1".to_string()),
                    is_local: false,
                    source: "platform".to_string(),
                });
            }
        }
        buckets.insert("openrouter", list);
    }
    if !gemini_key.is_empty() {
        let mut seen = HashSet::new();
        let mut list = Vec::new();
        for m in std::iter::once(gemini_primary).chain(gemini_fallbacks) {
            if !m.is_empty() && seen.insert(m.clone()) {
                list.push(ProviderCandidate {
                    provider: "gemini".to_string(),
                    model: m,
                    api_key: gemini_key.clone(),
                    base_url: None,
                    is_local: false,
                    source: "platform".to_string(),
                });
            }
        }
        buckets.insert("gemini", list);
    }
    if !openai_key.is_empty() {
        buckets.insert(
            "openai",
            vec![ProviderCandidate {
                provider: "openai".to_string(),
                model: openai_primary,
                api_key: openai_key,
                base_url: Some("https://api.openai.com/v1".to_string()),
                is_local: false,
                source: "platform".to_string(),
            }],
        );
    }
    if !groq_key.is_empty() {
        buckets.insert(
            "groq",
            vec![ProviderCandidate {
                provider: "groq".to_string(),
                model: groq_primary,
                api_key: groq_key,
                base_url: Some("https://api.groq.com/openai/v1".to_string()),
                is_local: false,
                source: "platform".to_string(),
            }],
        );
    }
    if let Some(cfg) = cfg_ref {
        let cb = cfg.get_str("customBaseUrl").unwrap_or("").trim();
        let cm = cfg.get_str("customModel").unwrap_or("").trim();
        if !cb.is_empty() && !cm.is_empty() {
            if let Ok(valid_cb) = validate_llm_base_url(cb) {
                buckets.insert(
                    "custom",
                    vec![ProviderCandidate {
                        provider: "custom".to_string(),
                        model: cm.to_string(),
                        api_key: if custom_platform_key.is_empty() {
                            "custom-key".to_string()
                        } else {
                            custom_platform_key
                        },
                        base_url: Some(valid_cb),
                        is_local: false,
                        source: "platform".to_string(),
                    }],
                );
            }
        }
    }

    let preferred_raw = cfg_ref
        .and_then(|c| c.get_str("activeProvider").ok())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if state.config.ai_default_provider.is_empty() {
                "openrouter".to_string()
            } else {
                state.config.ai_default_provider.clone()
            }
        });

    let mut ordered_providers = Vec::new();
    for p in [
        preferred_raw.as_str(),
        "openrouter",
        "gemini",
        "openai",
        "groq",
        "custom",
    ] {
        if !ordered_providers.contains(&p) {
            ordered_providers.push(p);
        }
    }

    let mut candidates = Vec::new();
    for p in ordered_providers {
        if let Some(mut list) = buckets.remove(p) {
            candidates.append(&mut list);
        }
    }

    if candidates.is_empty() {
        return Err(LlmError::MissingKey(
            "MISSING_API_KEY: Platform AI key is not configured yet. Admin can set OPENROUTER_API_KEY in .env.local or configure a provider in Admin / Settings.".to_string(),
        ));
    }

    Ok(EffectiveAiTargets {
        candidates,
        permission_mode,
        voice_auto_speak,
        user_name,
        is_using_custom_user_provider: false,
    })
}

async fn call_openai_compatible_provider(
    http: &reqwest::Client,
    config: &Config,
    candidate: &ProviderCandidate,
    system_prompt: &str,
    history: &[AgentMessageTurn],
    enable_tools: bool,
) -> Result<AgentTurnResponse, (u16, String, bool)> {
    let base_url = candidate
        .base_url
        .as_deref()
        .or_else(|| default_base_url_for_provider(&candidate.provider))
        .ok_or_else(|| (0, format!("Missing base URL for {}", candidate.provider), false))?;

    let mut messages = vec![json!({ "role": "system", "content": system_prompt })];
    for turn in history {
        match turn.role.as_str() {
            "user" => {
                messages.push(json!({ "role": "user", "content": turn.content }));
            }
            "assistant" => {
                let mut msg = json!({
                    "role": "assistant",
                    "content": if turn.content.is_empty() { Value::Null } else { json!(turn.content) }
                });
                if let Some(tcs) = &turn.tool_calls {
                    if !tcs.is_empty() {
                        let mapped: Vec<Value> = tcs
                            .iter()
                            .map(|tc| {
                                json!({
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.name,
                                        "arguments": tc.arguments.to_string(),
                                    }
                                })
                            })
                            .collect();
                        msg["tool_calls"] = Value::Array(mapped);
                    }
                }
                messages.push(msg);
            }
            "tool" => {
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": turn.tool_call_id.clone().unwrap_or_default(),
                    "name": turn.tool_name.clone().unwrap_or_default(),
                    "content": turn.content,
                }));
            }
            _ => {}
        }
    }

    let mut body = json!({
        "model": candidate.model,
        "messages": messages,
        "temperature": 0.25
    });
    if enable_tools {
        body["tools"] = Value::Array(to_open_ai_function_tools());
        body["tool_choice"] = json!("auto");
    }

    let endpoint = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let mut req = http
        .post(&endpoint)
        .timeout(Duration::from_secs(35))
        .header("Content-Type", "application/json");
    if !candidate.api_key.is_empty() && candidate.api_key != "local-no-key-required" {
        req = req.bearer_auth(&candidate.api_key);
    }
    if candidate.provider == "openrouter" {
        let referer = if config.app_url.is_empty() {
            "https://manageo.app"
        } else {
            config.app_url.as_str()
        };
        req = req
            .header("HTTP-Referer", referer)
            .header("X-Title", "Manageo AI Assistant");
    }

    let resp = req
        .json(&body)
        .send()
        .await
        .map_err(|e| (503, format!("Request error: {e}"), true))?;

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_text = resp.text().await.unwrap_or_default();
        let parsed_msg = serde_json::from_str::<Value>(&err_text)
            .ok()
            .and_then(|j| {
                j.pointer("/error/message")
                    .or_else(|| j.get("message"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| {
                if err_text.is_empty() {
                    format!("Provider HTTP {status}")
                } else {
                    err_text.chars().take(200).collect()
                }
            });
        let retryable = matches!(status, 404 | 408 | 429 | 500 | 502 | 503 | 504);
        return Err((status, parsed_msg, retryable));
    }

    let json_resp: Value = resp
        .json()
        .await
        .map_err(|e| (502, format!("Invalid JSON response: {e}"), true))?;

    let choice = json_resp.pointer("/choices/0/message");
    let raw_content = choice
        .and_then(|c| c.get("content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let mut tool_calls = Vec::new();
    if let Some(arr) = choice
        .and_then(|c| c.get("tool_calls"))
        .and_then(|v| v.as_array())
    {
        for (idx, tc) in arr.iter().enumerate() {
            let Some(name) = tc.pointer("/function/name").and_then(|v| v.as_str()) else {
                continue;
            };
            let raw_args = tc.pointer("/function/arguments");
            let args = match raw_args {
                Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
                Some(Value::Object(map)) => Value::Object(map.clone()),
                _ => json!({}),
            };
            let id = tc
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("call_{}_{idx}", Utc::now().timestamp_millis()));
            tool_calls.push(LlmToolCall {
                id,
                name: name.to_string(),
                arguments: args,
            });
        }
    }

    Ok(AgentTurnResponse {
        text: raw_content,
        tool_calls,
        provider_used: candidate.provider.clone(),
        model_used: candidate.model.clone(),
    })
}

async fn call_gemini_provider(
    http: &reqwest::Client,
    candidate: &ProviderCandidate,
    system_prompt: &str,
    history: &[AgentMessageTurn],
    enable_tools: bool,
) -> Result<AgentTurnResponse, (u16, String, bool)> {
    let mut contents = Vec::new();
    for turn in history {
        match turn.role.as_str() {
            "user" => {
                contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": turn.content }]
                }));
            }
            "assistant" => {
                let mut parts = Vec::new();
                if !turn.content.is_empty() {
                    parts.push(json!({ "text": turn.content }));
                }
                if let Some(tcs) = &turn.tool_calls {
                    for tc in tcs {
                        parts.push(json!({
                            "functionCall": {
                                "name": tc.name,
                                "args": tc.arguments
                            }
                        }));
                    }
                }
                if !parts.is_empty() {
                    contents.push(json!({ "role": "model", "parts": parts }));
                }
            }
            "tool" => {
                let resp_val = serde_json::from_str::<Value>(&turn.content)
                    .unwrap_or_else(|_| json!({ "result": turn.content }));
                contents.push(json!({
                    "role": "user",
                    "parts": [{
                        "functionResponse": {
                            "name": turn.tool_name.clone().unwrap_or_default(),
                            "response": { "content": resp_val }
                        }
                    }]
                }));
            }
            _ => {}
        }
    }

    let mut body = json!({
        "systemInstruction": { "parts": [{ "text": system_prompt }] },
        "contents": contents,
        "generationConfig": { "temperature": 0.25 }
    });
    if enable_tools {
        body["tools"] = json!([{
            "functionDeclarations": to_gemini_function_tools()
        }]);
    }

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        urlencoding::encode(&candidate.model),
        urlencoding::encode(&candidate.api_key)
    );

    let resp = http
        .post(&url)
        .timeout(Duration::from_secs(35))
        .json(&body)
        .send()
        .await
        .map_err(|e| (503, format!("Gemini request failed: {e}"), true))?;

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_text = resp.text().await.unwrap_or_default();
        let lower = err_text.to_lowercase();
        let retryable = matches!(status, 404 | 408 | 429 | 500 | 502 | 503 | 504)
            || lower.contains("resource_exhausted")
            || lower.contains("high demand")
            || lower.contains("unavailable");
        return Err((status, err_text.chars().take(240).collect(), retryable));
    }

    let json_resp: Value = resp
        .json()
        .await
        .map_err(|e| (502, format!("Invalid Gemini JSON: {e}"), true))?;

    let parts = json_resp
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut text_blocks = Vec::new();
    let mut tool_calls = Vec::new();
    for (idx, part) in parts.iter().enumerate() {
        if let Some(t) = part.get("text").and_then(|v| v.as_str()) {
            let trimmed = t.trim();
            if !trimmed.is_empty() {
                text_blocks.push(trimmed.to_string());
            }
        }
        if let Some(fc) = part.get("functionCall").and_then(|v| v.as_object()) {
            if let Some(name) = fc.get("name").and_then(|v| v.as_str()) {
                let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                tool_calls.push(LlmToolCall {
                    id: format!("call_{}_{idx}", Utc::now().timestamp_millis()),
                    name: name.to_string(),
                    arguments: args,
                });
            }
        }
    }

    Ok(AgentTurnResponse {
        text: text_blocks.join("\n\n").trim().to_string(),
        tool_calls,
        provider_used: "gemini".to_string(),
        model_used: candidate.model.clone(),
    })
}

pub async fn generate_agent_turn(
    http: &reqwest::Client,
    config: &Config,
    candidates: &[ProviderCandidate],
    system_prompt: &str,
    history: &[AgentMessageTurn],
    enable_tools: bool,
) -> Result<AgentTurnResponse, LlmError> {
    let mut last_err = String::from("AI providers unavailable");

    for candidate in candidates {
        for attempt in 0..2 {
            let res = if candidate.provider == "gemini" {
                call_gemini_provider(http, candidate, system_prompt, history, enable_tools).await
            } else {
                call_openai_compatible_provider(
                    http,
                    config,
                    candidate,
                    system_prompt,
                    history,
                    enable_tools,
                )
                .await
            };

            match res {
                Ok(turn) => return Ok(turn),
                Err((status, msg, retryable)) => {
                    last_err = msg;
                    if !retryable || status == 429 || status == 404 {
                        break;
                    }
                    if attempt == 0 {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
                }
            }
        }
    }

    tracing::error!("[AI Provider Failover Exhausted] {}", redact_secret_tokens(&last_err));
    Err(LlmError::Failed(last_err, false))
}

// ============================================================================
// 6. HYBRID RAG ENGINE (aiknowledgechunks — STRICTLY EXCLUDES VAULT!)
// ============================================================================

const VECTOR_DIM: usize = 256;
const SYNC_TTL_MS: u128 = 15_000;
static RAG_SYNC_TIMESTAMPS: LazyLock<DashMap<String, Instant>> = LazyLock::new(DashMap::new);

pub fn invalidate_knowledge_cache(user_id: &str, workspace_id: &str) {
    RAG_SYNC_TIMESTAMPS.remove(&format!("{user_id}:{workspace_id}"));
}

fn fnv1a_hash(s: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for b in s.encode_utf16() {
        hash ^= b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

pub fn tokenize_text(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let cleaned: String = text
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' || c.is_whitespace() {
                c
            } else {
                ' '
            }
        })
        .collect();
    cleaned
        .split_whitespace()
        .filter(|tok| tok.chars().count() >= 2)
        .take(120)
        .map(|s| s.to_string())
        .collect()
}

pub fn compute_local_embedding(text: &str) -> Vec<f64> {
    let mut vec = vec![0.0_f64; VECTOR_DIM];
    let tokens = tokenize_text(text);
    if tokens.is_empty() {
        return vec;
    }

    let mut feature_counts: HashMap<String, f64> = HashMap::new();
    let mut add_feat = |feat: String, weight: f64| {
        *feature_counts.entry(feat).or_insert(0.0) += weight;
    };

    for i in 0..tokens.len() {
        let tok = &tokens[i];
        add_feat(format!("w:{tok}"), 1.4);
        if i + 1 < tokens.len() {
            add_feat(format!("b:{tok}_{}", tokens[i + 1]), 1.1);
        }
        let chars: Vec<char> = tok.chars().collect();
        if chars.len() >= 3 {
            for j in 0..=chars.len() - 3 {
                let tri: String = chars[j..j + 3].iter().collect();
                add_feat(format!("c:{tri}"), 0.45);
            }
        }
    }

    for (feat, raw_weight) in feature_counts {
        let h = fnv1a_hash(&feat);
        let bucket = (h as usize) % VECTOR_DIM;
        let sign = if (fnv1a_hash(&format!("s:{feat}")) & 1) == 0 {
            1.0
        } else {
            -1.0
        };
        let tf = 1.0 + raw_weight.max(1.0).ln();
        vec[bucket] += sign * tf * if raw_weight < 1.0 { 0.65 } else { 1.0 };
    }

    let norm_sq: f64 = vec.iter().map(|x| x * x).sum();
    let norm = norm_sq.sqrt();
    if norm > 0.0 {
        for v in &mut vec {
            *v = ((*v / norm) * 1_000_000.0).round() / 1_000_000.0;
        }
    }
    vec
}

pub fn cosine_similarity(a: &[f64], b: &[f64]) -> f64 {
    if a.is_empty() || b.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

fn bson_to_f64(val: Option<&Bson>) -> f64 {
    match val {
        Some(Bson::Double(d)) => *d,
        Some(Bson::Int32(i)) => *i as f64,
        Some(Bson::Int64(i)) => *i as f64,
        Some(Bson::Decimal128(d)) => d.to_string().parse::<f64>().unwrap_or(0.0),
        Some(Bson::String(s)) => s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn bson_date_to_iso(val: Option<&Bson>) -> Option<String> {
    match val {
        Some(Bson::DateTime(dt)) => {
            let millis = dt.timestamp_millis();
            DateTime::<Utc>::from_timestamp_millis(millis).map(|d| d.to_rfc3339())
        }
        Some(Bson::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn bson_date_millis(val: Option<&Bson>) -> i64 {
    match val {
        Some(Bson::DateTime(dt)) => dt.timestamp_millis(),
        _ => Utc::now().timestamp_millis(),
    }
}

fn build_text_from_parts(parts: &[String]) -> String {
    parts
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" | ")
        .chars()
        .take(2200)
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetrievedKnowledgeHit {
    pub entity_type: String,
    pub entity_id: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
    pub metadata: Value,
}

pub async fn sync_workspace_knowledge_index(
    db: &Db,
    user_id: &str,
    workspace_id: &str,
    force: bool,
    include_finance: bool,
) -> AppResult<()> {
    let cache_key = format!("{user_id}:{workspace_id}");
    if !force {
        if let Some(last) = RAG_SYNC_TIMESTAMPS.get(&cache_key) {
            if last.elapsed().as_millis() < SYNC_TTL_MS {
                return Ok(());
            }
        }
    }

    let user_oid = parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid userId"))?;
    let ws_oid = parse_oid(workspace_id).ok_or_else(|| AppError::bad_request("Invalid workspaceId"))?;
    let not_deleted = doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } };

    let tasks: Vec<Document> = db
        .col("tasks")
        .find(not_deleted.clone())
        .sort(doc! { "updatedAt": -1 })
        .limit(180)
        .await?
        .try_collect()
        .await?;
    let ideas: Vec<Document> = db
        .col("ideas")
        .find(not_deleted.clone())
        .sort(doc! { "updatedAt": -1 })
        .limit(120)
        .await?
        .try_collect()
        .await?;
    let notes: Vec<Document> = db
        .col("notes")
        .find(not_deleted.clone())
        .sort(doc! { "updatedAt": -1 })
        .limit(140)
        .await?
        .try_collect()
        .await?;
    let routines: Vec<Document> = db
        .col("routines")
        .find(not_deleted.clone())
        .sort(doc! { "updatedAt": -1 })
        .limit(80)
        .await?
        .try_collect()
        .await?;
    let custom_records: Vec<Document> = db
        .col("customrecords")
        .find(not_deleted)
        .sort(doc! { "updatedAt": -1 })
        .limit(120)
        .await?
        .try_collect()
        .await?;

    let (accounts, transactions, reminders) = if include_finance {
        let user_filter = doc! { "userId": user_oid, "isDeleted": { "$ne": true } };
        let a: Vec<Document> = db.col("accounts").find(user_filter.clone()).await?.try_collect().await?;
        let t: Vec<Document> = db
            .col("transactions")
            .find(user_filter.clone())
            .sort(doc! { "date": -1 })
            .limit(80)
            .await?
            .try_collect()
            .await?;
        let r: Vec<Document> = db
            .col("financialreminders")
            .find(user_filter)
            .sort(doc! { "dueDate": 1 })
            .limit(60)
            .await?
            .try_collect()
            .await?;
        (a, t, r)
    } else {
        (Vec::new(), Vec::new(), Vec::new())
    };

    struct ChunkCandidate {
        scope_type: &'static str,
        workspace_id: Option<ObjectId>,
        entity_type: &'static str,
        entity_id: ObjectId,
        title: String,
        content_text: String,
        metadata: Document,
        updated_at_ms: i64,
    }

    let mut candidates = Vec::new();

    for t in tasks {
        let Ok(eid) = t.get_object_id("_id") else { continue };
        let title = t.get_str("title").unwrap_or("Task").to_string();
        let status = t.get_str("status").unwrap_or("To Do");
        let priority = t.get_str("priority").unwrap_or("Medium");
        let is_pending = !matches!(status, "Completed" | "Done" | "Cancelled");
        let due_str = bson_date_to_iso(t.get("dueDate"))
            .map(|s| s.chars().take(10).collect::<String>())
            .unwrap_or_default();
        let tags: Vec<String> = t
            .get_array("tags")
            .ok()
            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        let content_text = build_text_from_parts(&[
            format!("Task: {title}"),
            format!("Status: {status}"),
            if is_pending { "pending active open todo task" } else { "finished" }.to_string(),
            format!("Priority: {priority}"),
            if due_str.is_empty() { String::new() } else { format!("Due: {due_str}") },
            t.get_str("description").unwrap_or("").to_string(),
            t.get_str("notes").unwrap_or("").chars().take(600).collect(),
            if tags.is_empty() { String::new() } else { format!("Tags: {}", tags.join(", ")) },
        ]);
        candidates.push(ChunkCandidate {
            scope_type: "workspace",
            workspace_id: Some(ws_oid),
            entity_type: "Task",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! {
                "status": status,
                "priority": priority,
                "dueDate": if due_str.is_empty() { Bson::Null } else { Bson::String(due_str) },
                "isPending": is_pending,
            },
            updated_at_ms: bson_date_millis(t.get("updatedAt")),
        });
    }

    for i in ideas {
        let Ok(eid) = i.get_object_id("_id") else { continue };
        let title = i.get_str("title").unwrap_or("Idea").to_string();
        let status = i.get_str("status").unwrap_or("Inbox");
        let priority = i.get_str("priority").unwrap_or("Medium");
        let content_text = build_text_from_parts(&[
            format!("Idea: {title}"),
            format!("Status: {status}"),
            format!("Priority: {priority}"),
            i.get_str("description").unwrap_or("").to_string(),
            i.get_str("content").unwrap_or("").chars().take(700).collect(),
        ]);
        candidates.push(ChunkCandidate {
            scope_type: "workspace",
            workspace_id: Some(ws_oid),
            entity_type: "Idea",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! { "status": status, "priority": priority },
            updated_at_ms: bson_date_millis(i.get("updatedAt")),
        });
    }

    for n in notes {
        let Ok(eid) = n.get_object_id("_id") else { continue };
        let title = n.get_str("title").unwrap_or("Note").to_string();
        let content_text = build_text_from_parts(&[
            format!("Note: {title}"),
            n.get_str("content").unwrap_or("").chars().take(1400).collect(),
        ]);
        let date_str = bson_date_to_iso(n.get("date"))
            .map(|s| s.chars().take(10).collect::<String>());
        candidates.push(ChunkCandidate {
            scope_type: "workspace",
            workspace_id: Some(ws_oid),
            entity_type: "Note",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! { "date": date_str.map(Bson::String).unwrap_or(Bson::Null) },
            updated_at_ms: bson_date_millis(n.get("updatedAt")),
        });
    }

    for r in routines {
        let Ok(eid) = r.get_object_id("_id") else { continue };
        let title = r.get_str("name").unwrap_or("Routine").to_string();
        let recurrence = r.get_str("recurrence").unwrap_or("daily");
        let is_active = r.get_bool("isActive").unwrap_or(true);
        let sched: Vec<String> = r
            .get_array("schedule")
            .ok()
            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        let start_t = r.get_str("startTime").unwrap_or("");
        let end_t = r.get_str("endTime").unwrap_or("");
        let content_text = build_text_from_parts(&[
            format!("Routine: {title}"),
            format!("Recurrence: {recurrence}"),
            if sched.is_empty() { String::new() } else { format!("Schedule: {}", sched.join(", ")) },
            if start_t.is_empty() { String::new() } else { format!("Time: {start_t}-{end_t}") },
            r.get_str("description").unwrap_or("").to_string(),
        ]);
        candidates.push(ChunkCandidate {
            scope_type: "workspace",
            workspace_id: Some(ws_oid),
            entity_type: "Routine",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! { "isActive": is_active, "recurrence": recurrence },
            updated_at_ms: bson_date_millis(r.get("updatedAt")),
        });
    }

    for cr in custom_records {
        let Ok(eid) = cr.get_object_id("_id") else { continue };
        let title = cr.get_str("title").unwrap_or("Custom Record").to_string();
        let flat = cr
            .get_document("data")
            .ok()
            .map(|d| {
                d.iter()
                    .take(12)
                    .map(|(k, v)| format!("{k}: {}", bson_to_json(v)))
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        let content_text = build_text_from_parts(&[format!("Custom Record: {title}"), flat]);
        candidates.push(ChunkCandidate {
            scope_type: "workspace",
            workspace_id: Some(ws_oid),
            entity_type: "CustomRecord",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! {},
            updated_at_ms: bson_date_millis(cr.get("updatedAt")),
        });
    }

    for a in accounts {
        let Ok(eid) = a.get_object_id("_id") else { continue };
        let title = a.get_str("name").unwrap_or("Account").to_string();
        let acc_type = a.get_str("type").unwrap_or("cash");
        let currency = a.get_str("currency").unwrap_or("BDT");
        let bal = bson_to_f64(a.get("balance"));
        let content_text = build_text_from_parts(&[
            format!("Account: {title}"),
            format!("Type: {acc_type}"),
            format!("Balance: {bal} {currency}"),
        ]);
        candidates.push(ChunkCandidate {
            scope_type: "personal_finance",
            workspace_id: None,
            entity_type: "Account",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! { "balance": bal, "currency": currency, "type": acc_type },
            updated_at_ms: bson_date_millis(a.get("updatedAt")),
        });
    }

    for tx in transactions {
        let Ok(eid) = tx.get_object_id("_id") else { continue };
        let title = tx.get_str("description").unwrap_or("Transaction").to_string();
        let tx_type = tx.get_str("type").unwrap_or("expense");
        let currency = tx.get_str("currency").unwrap_or("BDT");
        let amt = bson_to_f64(tx.get("amount"));
        let dt = bson_date_to_iso(tx.get("date"))
            .map(|s| s.chars().take(10).collect::<String>())
            .unwrap_or_default();
        let content_text = build_text_from_parts(&[
            format!("Transaction: {title}"),
            format!("Type: {tx_type}"),
            format!("Amount: {amt} {currency}"),
            if dt.is_empty() { String::new() } else { format!("Date: {dt}") },
        ]);
        candidates.push(ChunkCandidate {
            scope_type: "personal_finance",
            workspace_id: None,
            entity_type: "Transaction",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! { "amount": amt, "type": tx_type, "currency": currency, "date": dt },
            updated_at_ms: bson_date_millis(tx.get("updatedAt")),
        });
    }

    for rem in reminders {
        let Ok(eid) = rem.get_object_id("_id") else { continue };
        let title = rem.get_str("title").unwrap_or("Financial Reminder").to_string();
        let cat = rem.get_str("category").unwrap_or("other");
        let status = rem.get_str("status").unwrap_or("active");
        let currency = rem.get_str("currency").unwrap_or("BDT");
        let amt = bson_to_f64(rem.get("amount"));
        let due = bson_date_to_iso(rem.get("dueDate"))
            .map(|s| s.chars().take(10).collect::<String>())
            .unwrap_or_default();
        let content_text = build_text_from_parts(&[
            format!("Bill/Reminder: {title}"),
            format!("Category: {cat}"),
            format!("Status: {status}"),
            format!("Amount: {amt} {currency}"),
            if due.is_empty() { String::new() } else { format!("Due: {due}") },
            rem.get_str("notes").unwrap_or("").to_string(),
        ]);
        candidates.push(ChunkCandidate {
            scope_type: "personal_finance",
            workspace_id: None,
            entity_type: "FinancialReminder",
            entity_id: eid,
            title,
            content_text,
            metadata: doc! { "amount": amt, "status": status, "dueDate": due },
            updated_at_ms: bson_date_millis(rem.get("updatedAt")),
        });
    }

    let chunks_col = db.col("aiknowledgechunks");
    let existing_chunks: Vec<Document> = chunks_col
        .find(doc! {
            "userId": user_oid,
            "$or": [{ "workspaceId": ws_oid }, { "scopeType": "personal_finance" }]
        })
        .await?
        .try_collect()
        .await?;

    let mut existing_map: HashMap<String, (ObjectId, i64)> = HashMap::new();
    for ch in &existing_chunks {
        if let (Ok(id), Ok(et), Ok(eid)) = (
            ch.get_object_id("_id"),
            ch.get_str("entityType"),
            ch.get_object_id("entityId"),
        ) {
            let ts = bson_date_millis(ch.get("entityUpdatedAt"));
            existing_map.insert(format!("{et}:{}", eid.to_hex()), (id, ts));
        }
    }

    let mut active_keys = HashSet::new();
    for item in candidates {
        let key = format!("{}:{}", item.entity_type, item.entity_id.to_hex());
        active_keys.insert(key.clone());
        if let Some((_, prev_ts)) = existing_map.get(&key) {
            if (*prev_ts - item.updated_at_ms).abs() < 500 {
                continue;
            }
        }

        let combined = format!("{} {}", item.title, item.content_text);
        let mut uniq_tokens = HashSet::new();
        let tokens_bson: Vec<Bson> = tokenize_text(&combined)
            .into_iter()
            .filter(|t| uniq_tokens.insert(t.clone()))
            .map(Bson::String)
            .collect();
        let vector_bson: Vec<Bson> = compute_local_embedding(&combined)
            .into_iter()
            .map(Bson::Double)
            .collect();

        let ws_bson = item
            .workspace_id
            .map(Bson::ObjectId)
            .unwrap_or(Bson::Null);
        let entity_updated = BsonDateTime::from_millis(item.updated_at_ms);

        let _ = chunks_col
            .update_one(
                doc! {
                    "userId": user_oid,
                    "entityType": item.entity_type,
                    "entityId": item.entity_id,
                },
                doc! {
                    "$set": {
                        "userId": user_oid,
                        "workspaceId": ws_bson,
                        "scopeType": item.scope_type,
                        "entityType": item.entity_type,
                        "entityId": item.entity_id,
                        "title": item.title,
                        "contentText": item.content_text,
                        "tokens": tokens_bson,
                        "vector": vector_bson,
                        "metadata": item.metadata,
                        "entityUpdatedAt": entity_updated,
                        "updatedAt": now_bson(),
                    },
                    "$setOnInsert": {
                        "createdAt": now_bson(),
                    }
                },
            )
            .upsert(true)
            .await;
    }

    let stale_ids: Vec<Bson> = existing_map
        .into_iter()
        .filter(|(k, _)| !active_keys.contains(k))
        .map(|(_, (id, _))| Bson::ObjectId(id))
        .collect();
    if !stale_ids.is_empty() {
        let _ = chunks_col
            .delete_many(doc! { "_id": { "$in": stale_ids }, "userId": user_oid })
            .await;
    }

    RAG_SYNC_TIMESTAMPS.insert(cache_key, Instant::now());
    Ok(())
}

pub async fn retrieve_hybrid_context(
    db: &Db,
    user_id: &str,
    workspace_id: &str,
    query: &str,
    top_k: usize,
    include_finance: bool,
) -> AppResult<Vec<RetrievedKnowledgeHit>> {
    sync_workspace_knowledge_index(db, user_id, workspace_id, false, include_finance).await?;

    let user_oid = parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid userId"))?;
    let ws_oid = parse_oid(workspace_id).ok_or_else(|| AppError::bad_request("Invalid workspaceId"))?;

    let scope_filter = if include_finance {
        doc! {
            "userId": user_oid,
            "$or": [
                { "scopeType": "workspace", "workspaceId": ws_oid },
                { "scopeType": "personal_finance" }
            ]
        }
    } else {
        doc! {
            "userId": user_oid,
            "scopeType": "workspace",
            "workspaceId": ws_oid,
        }
    };

    let chunks: Vec<Document> = db
        .col("aiknowledgechunks")
        .find(scope_filter)
        .await?
        .try_collect()
        .await?;

    if chunks.is_empty() {
        return Ok(Vec::new());
    }

    let query_tokens = tokenize_text(query);
    let query_vec = compute_local_embedding(query);
    let n = chunks.len() as f64;

    let mut df: HashMap<String, f64> = HashMap::new();
    let mut total_dl = 0usize;
    let mut chunk_tokens_list: Vec<Vec<String>> = Vec::with_capacity(chunks.len());

    for ch in &chunks {
        let toks: Vec<String> = ch
            .get_array("tokens")
            .ok()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
            .unwrap_or_default();
        total_dl += toks.len();
        for qt in &query_tokens {
            if toks.contains(qt) {
                *df.entry(qt.clone()).or_insert(0.0) += 1.0;
            }
        }
        chunk_tokens_list.push(toks);
    }

    let avg_dl = ((total_dl as f64) / n).max(1.0);
    let k1 = 1.4_f64;
    let b = 0.75_f64;
    let lower_query = query.to_lowercase();

    struct ScoredChunk {
        idx: usize,
        id: String,
        bm25: f64,
        vec_sim: f64,
    }

    let mut scored: Vec<ScoredChunk> = Vec::with_capacity(chunks.len());
    for (idx, ch) in chunks.iter().enumerate() {
        let doc_tokens = &chunk_tokens_list[idx];
        let dl = (doc_tokens.len().max(1)) as f64;
        let title = ch.get_str("title").unwrap_or("");
        let content_text = ch.get_str("contentText").unwrap_or("");
        let text_lower = format!("{title} {content_text}").to_lowercase();

        let mut bm25 = 0.0_f64;
        for qt in &query_tokens {
            let doc_df = df.get(qt).copied().unwrap_or(0.0);
            let idf = (1.0 + (n - doc_df + 0.5) / (doc_df + 0.5)).ln();
            let mut tf = 0.0_f64;
            for dt in doc_tokens {
                if dt == qt {
                    tf += 1.0;
                } else if dt.contains(qt.as_str()) || qt.contains(dt.as_str()) {
                    tf += 0.35;
                }
            }
            if tf > 0.0 {
                bm25 += (idf * (tf * (k1 + 1.0))) / (tf + k1 * (1.0 - b + (b * dl) / avg_dl));
            }
        }
        if lower_query.chars().count() >= 3 && text_lower.contains(&lower_query) {
            bm25 += 2.5;
        }

        let vec_floats: Vec<f64> = ch
            .get_array("vector")
            .ok()
            .map(|a| a.iter().filter_map(|v| v.as_f64()).collect())
            .unwrap_or_default();
        let vec_sim = cosine_similarity(&query_vec, &vec_floats);
        let id = get_id_string(ch, "_id").unwrap_or_else(|| idx.to_string());

        scored.push(ScoredChunk {
            idx,
            id,
            bm25,
            vec_sim,
        });
    }

    let mut by_bm25: Vec<usize> = (0..scored.len()).collect();
    by_bm25.sort_by(|&a, &b_i| scored[b_i].bm25.partial_cmp(&scored[a].bm25).unwrap_or(std::cmp::Ordering::Equal));
    let mut by_vec: Vec<usize> = (0..scored.len()).collect();
    by_vec.sort_by(|&a, &b_i| scored[b_i].vec_sim.partial_cmp(&scored[a].vec_sim).unwrap_or(std::cmp::Ordering::Equal));

    let mut bm25_rank = HashMap::new();
    for (rank, &i) in by_bm25.iter().enumerate() {
        bm25_rank.insert(scored[i].id.clone(), (rank + 1) as f64);
    }
    let mut vec_rank = HashMap::new();
    for (rank, &i) in by_vec.iter().enumerate() {
        vec_rank.insert(scored[i].id.clone(), (rank + 1) as f64);
    }

    let mut hits: Vec<RetrievedKnowledgeHit> = scored
        .iter()
        .filter_map(|item| {
            let r_bm25 = bm25_rank.get(&item.id).copied().unwrap_or(n);
            let r_vec = vec_rank.get(&item.id).copied().unwrap_or(n);
            let rrf_score = (if item.bm25 > 0.0 { 1.0 / (40.0 + r_bm25) } else { 0.0 })
                + (if item.vec_sim > 0.05 { 1.0 / (45.0 + r_vec) } else { 0.0 })
                + item.vec_sim * 0.02;
            let rounded = (rrf_score * 100_000.0).round() / 100_000.0;
            if rounded <= 0.004 {
                return None;
            }
            let ch = &chunks[item.idx];
            Some(RetrievedKnowledgeHit {
                entity_type: ch.get_str("entityType").unwrap_or("Task").to_string(),
                entity_id: get_id_string(ch, "entityId").unwrap_or_default(),
                title: ch.get_str("title").unwrap_or("").to_string(),
                snippet: ch.get_str("contentText").unwrap_or("").to_string(),
                score: rounded,
                metadata: ch
                    .get_document("metadata")
                    .ok()
                    .map(crate::bson_helpers::doc_to_json)
                    .unwrap_or_else(|| json!({})),
            })
        })
        .collect();

    hits.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    hits.truncate(top_k);
    Ok(hits)
}

// ============================================================================
// 7. TOOL REGISTRY & EXECUTOR (Vault STRICTLY EXCLUDED!)
// ============================================================================

#[derive(Debug, Clone)]
pub struct ToolExecutionContext {
    pub user_id: String,
    pub workspace_id: String,
    #[allow(dead_code)]
    pub source: String,
    pub allowed_scopes: Option<McpKeyScopes>,
}

#[derive(Debug, Clone)]
pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub mutability: &'static str,
    pub module: &'static str,
    pub is_finance: bool,
    pub parameters: Value,
}

pub fn get_tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "get_workspace_overview",
            description: "Get a summary of the user's active Manageo workspace including pending tasks, active routines, ideas count, notes count, custom sections, and personal account balances.",
            mutability: "read",
            module: "workspace",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "workspaceId": { "type": "string", "description": "Optional workspace ID to inspect instead of the active default." }
                }
            }),
        },
        ToolSpec {
            name: "list_workspaces",
            description: "List all workspaces (personal and team) that the authenticated user belongs to.",
            mutability: "read",
            module: "workspace",
            is_finance: false,
            parameters: json!({ "type": "object", "properties": {} }),
        },
        ToolSpec {
            name: "list_tasks",
            description: "List tasks in the workspace. Can filter by status, priority, or search query string.",
            mutability: "read",
            module: "tasks",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "workspaceId": { "type": "string" },
                    "status": { "type": "string", "description": "Filter by exact status, e.g. 'To Do', 'In Progress', 'Completed', 'Inbox'." },
                    "priority": { "type": "string", "enum": ["Low", "Medium", "High", "Urgent"] },
                    "search": { "type": "string", "description": "Substring search on task title or description." },
                    "limit": { "type": "number", "description": "Max tasks to return (default 30, max 100)." }
                }
            }),
        },
        ToolSpec {
            name: "create_task",
            description: "Create a new task in the Manageo workspace.",
            mutability: "write",
            module: "tasks",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Task title (required)." },
                    "description": { "type": "string" },
                    "notes": { "type": "string" },
                    "status": { "type": "string", "enum": ["Inbox", "Planned", "In Progress", "Completed", "Cancelled", "Backlog", "To Do", "In Review", "Done", "Blocked", "Problem/Error"] },
                    "priority": { "type": "string", "enum": ["Low", "Medium", "High", "Urgent"] },
                    "dueDate": { "type": "string", "description": "ISO 8601 date string, e.g. '2026-12-01'." },
                    "dueTime": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "workspaceId": { "type": "string" }
                },
                "required": ["title"]
            }),
        },
        ToolSpec {
            name: "update_task",
            description: "Update an existing task's title, description, status, priority, dueDate, or tags by task ID or slug.",
            mutability: "write",
            module: "tasks",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "MongoDB task ID or slug." },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "notes": { "type": "string" },
                    "status": { "type": "string", "enum": ["Inbox", "Planned", "In Progress", "Completed", "Cancelled", "Backlog", "To Do", "In Review", "Done", "Blocked", "Problem/Error"] },
                    "priority": { "type": "string", "enum": ["Low", "Medium", "High", "Urgent"] },
                    "dueDate": { "type": "string" },
                    "dueTime": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "workspaceId": { "type": "string" }
                },
                "required": ["taskId"]
            }),
        },
        ToolSpec {
            name: "delete_task",
            description: "Soft-delete a task (moves it to the 7-day Trash) by task ID or slug.",
            mutability: "delete",
            module: "tasks",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "taskId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["taskId"]
            }),
        },
        ToolSpec {
            name: "list_ideas",
            description: "List ideas in the active workspace with optional status or search filtering.",
            mutability: "read",
            module: "ideas",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "workspaceId": { "type": "string" },
                    "status": { "type": "string" },
                    "search": { "type": "string" },
                    "limit": { "type": "number" }
                }
            }),
        },
        ToolSpec {
            name: "create_idea",
            description: "Create a new idea in the Manageo workspace.",
            mutability: "write",
            module: "ideas",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "content": { "type": "string" },
                    "status": { "type": "string", "enum": ["Inbox", "Exploring", "Planned", "In Progress", "On Hold", "Completed", "Archived"] },
                    "priority": { "type": "string", "enum": ["Low", "Medium", "High"] },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "workspaceId": { "type": "string" }
                },
                "required": ["title"]
            }),
        },
        ToolSpec {
            name: "update_idea",
            description: "Update an existing idea by ID or slug.",
            mutability: "write",
            module: "ideas",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "ideaId": { "type": "string" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "content": { "type": "string" },
                    "status": { "type": "string", "enum": ["Inbox", "Exploring", "Planned", "In Progress", "On Hold", "Completed", "Archived"] },
                    "priority": { "type": "string", "enum": ["Low", "Medium", "High"] },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "workspaceId": { "type": "string" }
                },
                "required": ["ideaId"]
            }),
        },
        ToolSpec {
            name: "delete_idea",
            description: "Soft-delete an idea (moves to 7-day Trash) by ID or slug.",
            mutability: "delete",
            module: "ideas",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "ideaId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["ideaId"]
            }),
        },
        ToolSpec {
            name: "list_notes",
            description: "List note groups (notebooks) and notes in the workspace.",
            mutability: "read",
            module: "notes",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "groupId": { "type": "string" },
                    "search": { "type": "string" },
                    "workspaceId": { "type": "string" },
                    "limit": { "type": "number" }
                }
            }),
        },
        ToolSpec {
            name: "create_note",
            description: "Create a new note in the Manageo workspace. Automatically creates or picks a notebook (NoteGroup) if groupId/groupName is provided or omitted.",
            mutability: "write",
            module: "notes",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "groupId": { "type": "string" },
                    "groupName": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["title"]
            }),
        },
        ToolSpec {
            name: "update_note",
            description: "Update an existing note's title or content by ID or slug.",
            mutability: "write",
            module: "notes",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "noteId": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["noteId"]
            }),
        },
        ToolSpec {
            name: "delete_note",
            description: "Soft-delete a note (moves to 7-day Trash) by ID or slug.",
            mutability: "delete",
            module: "notes",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "noteId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["noteId"]
            }),
        },
        ToolSpec {
            name: "list_routines",
            description: "List daily/weekly routines in the active workspace.",
            mutability: "read",
            module: "routines",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": { "workspaceId": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "create_routine",
            description: "Create a new routine with optional schedule days and checklist steps.",
            mutability: "write",
            module: "routines",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "startTime": { "type": "string" },
                    "endTime": { "type": "string" },
                    "recurrence": { "type": "string" },
                    "schedule": { "type": "array", "items": { "type": "string" } },
                    "items": { "type": "array", "items": { "type": "object" } },
                    "workspaceId": { "type": "string" }
                },
                "required": ["name"]
            }),
        },
        ToolSpec {
            name: "update_routine",
            description: "Update an existing routine's name, schedule, time, checklist items, or active status by ID.",
            mutability: "write",
            module: "routines",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "routineId": { "type": "string" },
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "startTime": { "type": "string" },
                    "endTime": { "type": "string" },
                    "recurrence": { "type": "string" },
                    "schedule": { "type": "array", "items": { "type": "string" } },
                    "isActive": { "type": "boolean" },
                    "items": { "type": "array", "items": { "type": "object" } },
                    "workspaceId": { "type": "string" }
                },
                "required": ["routineId"]
            }),
        },
        ToolSpec {
            name: "delete_routine",
            description: "Soft-delete a routine (moves to 7-day Trash) by ID.",
            mutability: "delete",
            module: "routines",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "routineId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["routineId"]
            }),
        },
        ToolSpec {
            name: "list_finance_summary",
            description: "List the user's financial accounts, categories, recent transactions, and active financial reminders.",
            mutability: "read",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": { "limit": { "type": "number" } }
            }),
        },
        ToolSpec {
            name: "create_account",
            description: "Create a personal cash, checking, savings, mobile banking, credit, or investment account.",
            mutability: "write",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "type": { "type": "string", "enum": ["cash", "checking", "savings", "mobile", "investment", "credit"] },
                    "currency": { "type": "string" },
                    "balance": { "type": "number" }
                },
                "required": ["name", "type"]
            }),
        },
        ToolSpec {
            name: "create_transaction",
            description: "Record a personal income or expense transaction and atomically update the target account balance using Manageo's balance ledger engine.",
            mutability: "write",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "accountId": { "type": "string" },
                    "type": { "type": "string", "enum": ["income", "expense"] },
                    "amount": { "type": "number" },
                    "description": { "type": "string" },
                    "categoryId": { "type": "string" },
                    "categoryName": { "type": "string" },
                    "date": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["accountId", "type", "amount", "description"]
            }),
        },
        ToolSpec {
            name: "delete_transaction",
            description: "Soft-delete a financial transaction (moves to 7-day Trash) and reverse its effect on the account balance.",
            mutability: "delete",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": { "transactionId": { "type": "string" } },
                "required": ["transactionId"]
            }),
        },
        ToolSpec {
            name: "list_investments",
            description: "List the user's investment asset holdings (stocks, ETFs, crypto, mutual funds, bonds) and investment accounts with ROI metrics.",
            mutability: "read",
            module: "finance",
            is_finance: true,
            parameters: json!({ "type": "object", "properties": {} }),
        },
        ToolSpec {
            name: "create_investment",
            description: "Create an investment holding (Stock, ETF, Mutual Fund, Crypto, Bond) and optionally deduct cost from an account.",
            mutability: "write",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "assetName": { "type": "string" },
                    "assetType": { "type": "string", "enum": ["Stock", "Bond", "Crypto", "Mutual Fund", "ETF", "Other"] },
                    "quantity": { "type": "number" },
                    "averageCost": { "type": "number" },
                    "currentPrice": { "type": "number" },
                    "currency": { "type": "string" },
                    "sourceAccountId": { "type": "string" }
                },
                "required": ["assetName", "quantity", "averageCost"]
            }),
        },
        ToolSpec {
            name: "record_investment_transaction",
            description: "Record a BUY, SELL, DIVIDEND, FEE, or UPDATE_PRICE action on an existing investment holding.",
            mutability: "write",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "investmentId": { "type": "string" },
                    "action": { "type": "string", "enum": ["BUY", "SELL", "DIVIDEND", "FEE", "UPDATE_PRICE"] },
                    "quantity": { "type": "number" },
                    "price": { "type": "number" },
                    "fee": { "type": "number" },
                    "notes": { "type": "string" }
                },
                "required": ["investmentId", "action", "price"]
            }),
        },
        ToolSpec {
            name: "list_financial_reminders",
            description: "List financial reminders, recurring bills, EMIs, and investment reminders.",
            mutability: "read",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "status": { "type": "string", "enum": ["active", "paused", "completed", "cancelled"] }
                }
            }),
        },
        ToolSpec {
            name: "create_financial_reminder",
            description: "Create a bill, subscription, or financial reminder for the authenticated user.",
            mutability: "write",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "category": { "type": "string" },
                    "amount": { "type": "number" },
                    "currency": { "type": "string" },
                    "dueDate": { "type": "string" },
                    "recurrence": { "type": "string", "enum": ["none", "weekly", "monthly", "yearly"] },
                    "notes": { "type": "string" }
                },
                "required": ["title", "amount", "dueDate"]
            }),
        },
        ToolSpec {
            name: "update_financial_reminder",
            description: "Update a financial reminder's status (e.g., mark completed/paused), amount, or dueDate.",
            mutability: "write",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "reminderId": { "type": "string" },
                    "status": { "type": "string", "enum": ["active", "paused", "completed", "cancelled"] },
                    "amount": { "type": "number" },
                    "dueDate": { "type": "string" },
                    "notes": { "type": "string" }
                },
                "required": ["reminderId"]
            }),
        },
        ToolSpec {
            name: "list_invoices",
            description: "List the user's generated invoices and payment statuses.",
            mutability: "read",
            module: "finance",
            is_finance: true,
            parameters: json!({
                "type": "object",
                "properties": {
                    "status": { "type": "string", "enum": ["draft", "issued", "paid", "voided"] },
                    "limit": { "type": "number" }
                }
            }),
        },
        ToolSpec {
            name: "list_custom_sections",
            description: "List user-defined custom databases (CustomSections) and optionally records inside a section.",
            mutability: "read",
            module: "customSections",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "sectionId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                }
            }),
        },
        ToolSpec {
            name: "create_custom_record",
            description: "Create a new record inside an existing CustomSection.",
            mutability: "write",
            module: "customSections",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "sectionId": { "type": "string" },
                    "title": { "type": "string" },
                    "data": { "type": "object", "additionalProperties": true },
                    "workspaceId": { "type": "string" }
                },
                "required": ["sectionId", "title"]
            }),
        },
        ToolSpec {
            name: "list_custom_records",
            description: "List records inside a CustomSection with optional text search.",
            mutability: "read",
            module: "customSections",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "sectionId": { "type": "string" },
                    "search": { "type": "string" },
                    "limit": { "type": "number" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["sectionId"]
            }),
        },
        ToolSpec {
            name: "update_custom_record",
            description: "Update a CustomRecord's title or data fields by ID.",
            mutability: "write",
            module: "customSections",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "recordId": { "type": "string" },
                    "title": { "type": "string" },
                    "data": { "type": "object", "additionalProperties": true },
                    "workspaceId": { "type": "string" }
                },
                "required": ["recordId"]
            }),
        },
        ToolSpec {
            name: "delete_custom_record",
            description: "Soft-delete a CustomRecord (moves to 7-day Trash) by ID.",
            mutability: "delete",
            module: "customSections",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "recordId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["recordId"]
            }),
        },
        ToolSpec {
            name: "list_documents",
            description: "List metadata for uploaded Documents in the active workspace.",
            mutability: "read",
            module: "documents",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "workspaceId": { "type": "string" },
                    "limit": { "type": "number" }
                }
            }),
        },
        ToolSpec {
            name: "list_trash_items",
            description: "List non-Vault soft-deleted items currently in the 7-day Trash bin.",
            mutability: "read",
            module: "trash",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": { "workspaceId": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "restore_trash_item",
            description: "Restore a soft-deleted non-Vault item (Task, Idea, Note, Routine, CustomRecord, Document) from Trash back to active status.",
            mutability: "write",
            module: "trash",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "trashItemId": { "type": "string" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["trashItemId"]
            }),
        },
        ToolSpec {
            name: "search_workspace_knowledge",
            description: "Semantically search across tasks, notes, ideas, routines, custom records, and personal finance (excluding Vault) using Manageo's hybrid vector + BM25 RAG index.",
            mutability: "read",
            module: "workspace",
            is_finance: false,
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "topK": { "type": "number" },
                    "workspaceId": { "type": "string" }
                },
                "required": ["query"]
            }),
        },
    ]
}

pub fn find_tool_spec(name: &str) -> Option<ToolSpec> {
    get_tool_specs().into_iter().find(|t| t.name == name)
}

pub fn get_allowed_tools_for_scopes(scopes: Option<&McpKeyScopes>) -> Vec<ToolSpec> {
    let all = get_tool_specs();
    let Some(sc) = scopes else { return all };
    all.into_iter()
        .filter(|t| {
            let req_ok = match t.mutability {
                "delete" => sc.delete,
                "write" => sc.write,
                _ => sc.read,
            };
            if !req_ok {
                return false;
            }
            if t.is_finance && !sc.finance {
                return false;
            }
            is_module_allowed_for_scopes(Some(sc), t.module)
        })
        .collect()
}

pub fn to_open_ai_function_tools() -> Vec<Value> {
    get_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": format!("{} [Mutability: {}]", t.description, t.mutability),
                    "parameters": t.parameters
                }
            })
        })
        .collect()
}

pub fn to_gemini_function_tools() -> Vec<Value> {
    get_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": format!("{} [Mutability: {}]", t.description, t.mutability),
                "parameters": t.parameters
            })
        })
        .collect()
}

pub fn to_live_function_declarations() -> Vec<Value> {
    get_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": format!("{} [Mutability: {}]", t.description, t.mutability),
                "parametersJsonSchema": t.parameters
            })
        })
        .collect()
}

pub fn to_mcp_tools_list(scopes: Option<&McpKeyScopes>) -> Vec<Value> {
    get_allowed_tools_for_scopes(scopes)
        .into_iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "inputSchema": t.parameters,
                "annotations": {
                    "readOnlyHint": t.mutability == "read",
                    "destructiveHint": t.mutability == "delete",
                    "idempotentHint": t.mutability == "read"
                }
            })
        })
        .collect()
}

pub fn should_require_approval(mutability: &str, mode: &str) -> bool {
    match mode {
        "turbo" => false,
        "review" => mutability == "write" || mutability == "delete",
        _ => mutability == "delete",
    }
}

fn make_slug(text: &str) -> String {
    let base: String = text
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let collapsed: Vec<&str> = base.split('-').filter(|s| !s.is_empty()).collect();
    let mut joined = collapsed.join("-");
    if joined.len() > 48 {
        joined.truncate(48);
    }
    let suffix = generate_random_hex(3);
    if joined.is_empty() {
        format!("item-{suffix}")
    } else {
        format!("{joined}-{suffix}")
    }
}

fn escape_regex(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '.' | '*' | '+' | '?' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn parse_iso_date_to_bson(s: &str) -> Option<BsonDateTime> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(s.trim()) {
        return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
    }
    if let Ok(nd) = NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d") {
        let dt = nd.and_hms_opt(0, 0, 0)?.and_utc();
        return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
    }
    None
}

async fn resolve_ws(
    db: &Db,
    ctx: &ToolExecutionContext,
    requested_ws: Option<&str>,
    min_role: Role,
) -> Result<(ObjectId, String, String, String), String> {
    let target = requested_ws
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(&ctx.workspace_id);
    let access = verify_workspace_access(db, &ctx.user_id, target, min_role, None)
        .await
        .map_err(|e| e.to_string())?;
    if access.workspace.get_bool("isArchived").unwrap_or(false) {
        return Err("Workspace is archived".to_string());
    }
    let ws_oid = access
        .workspace
        .get_object_id("_id")
        .map_err(|_| "Invalid workspace ID".to_string())?;
    let name = access.workspace.get_str("name").unwrap_or("Workspace").to_string();
    let ws_type = access.workspace.get_str("type").unwrap_or("personal").to_string();
    Ok((ws_oid, access.role.as_str().to_string(), name, ws_type))
}

async fn soft_delete_doc(
    db: &Db,
    collection_name: &str,
    entity_type: &str,
    module_name: &str,
    item: &Document,
    user_id: &str,
    ws_oid: ObjectId,
) -> Result<Value, String> {
    let item_oid = item
        .get_object_id("_id")
        .map_err(|_| "Invalid item ID".to_string())?;
    let user_oid = parse_oid(user_id).ok_or_else(|| "Invalid userId".to_string())?;
    let now_ms = Utc::now().timestamp_millis();
    let purge_ms = now_ms + 7 * 24 * 60 * 60 * 1000;
    let now_dt = BsonDateTime::from_millis(now_ms);
    let purge_dt = BsonDateTime::from_millis(purge_ms);
    let batch_id = ObjectId::new().to_hex();

    let title = item
        .get_str("title")
        .or_else(|_| item.get_str("name"))
        .or_else(|_| item.get_str("description"))
        .unwrap_or("Item")
        .to_string();

    db.col(collection_name)
        .update_one(
            doc! { "_id": item_oid },
            doc! {
                "$set": {
                    "isDeleted": true,
                    "deletedAt": now_dt,
                    "purgeAt": purge_dt,
                    "deletedBy": user_oid,
                    "deletionBatchId": &batch_id,
                    "updatedAt": now_dt,
                }
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    db.col("trashitems")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "workspaceId": ws_oid,
            "entityType": entity_type,
            "entityId": item_oid,
            "title": &title,
            "module": module_name,
            "deletedAt": now_dt,
            "purgeAt": purge_dt,
            "deletedBy": user_oid,
            "deletionBatchId": batch_id,
            "status": "active",
            "attachments": [],
            "metadata": {},
            "createdAt": now_dt,
            "updatedAt": now_dt,
        })
        .await
        .map_err(|e| e.to_string())?;

    let purge_iso = DateTime::<Utc>::from_timestamp_millis(purge_ms)
        .map(|d| d.to_rfc3339())
        .unwrap_or_default();

    Ok(json!({
        "deletedId": item_oid.to_hex(),
        "title": title,
        "purgeAt": purge_iso
    }))
}

fn decimal128_from_f64(val: f64) -> Decimal128 {
    Decimal128::from_str(&val.to_string())
        .unwrap_or_else(|_| Decimal128::from_str("0").expect("0 decimal"))
}

pub async fn execute_manageo_tool(
    state: &AppState,
    tool_name: &str,
    raw_args: Value,
    ctx: &ToolExecutionContext,
) -> Result<Value, String> {
    // Vault is STRICTLY EXCLUDED from all AI Assistant and MCP tools.
    if tool_name.to_lowercase().contains("vault") {
        return Err("Vault items are strictly excluded from AI & MCP access".to_string());
    }

    let spec = find_tool_spec(tool_name).ok_or_else(|| format!("Unknown tool: {tool_name}"))?;

    if let Some(scopes) = &ctx.allowed_scopes {
        let req_scope = match spec.mutability {
            "delete" => ("delete", scopes.delete),
            "write" => ("write", scopes.write),
            _ => ("read", scopes.read),
        };
        if !req_scope.1 {
            return Err(format!(
                "API key lacks '{}' scope required for {tool_name}",
                req_scope.0
            ));
        }
        if spec.is_finance && !scopes.finance {
            return Err(format!("API key lacks 'finance' scope required for {tool_name}"));
        }
        if spec.module != "workspace" && !is_module_allowed_for_scopes(Some(scopes), spec.module) {
            return Err(format!(
                "MCP connection restricts access to the '{}' module required for {tool_name}",
                spec.module
            ));
        }
    }

    let args = raw_args.as_object().cloned().unwrap_or_default();
    let get_str = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
    let get_num = |k: &str| args.get(k).and_then(|v| v.as_f64());
    let get_bool = |k: &str| args.get(k).and_then(|v| v.as_bool());
    let db = &state.db;
    let user_oid = parse_oid(&ctx.user_id).ok_or_else(|| "Invalid user ID".to_string())?;

    let result = match tool_name {
        "get_workspace_overview" => {
            let (ws_oid, role, name, ws_type) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let allow_tasks = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "tasks");
            let allow_ideas = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "ideas");
            let allow_notes = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "notes");
            let allow_routines = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "routines");
            let allow_custom = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "customSections");
            let allow_docs = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "documents");
            let include_finance = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "finance");

            let base_ws = doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } };
            let total_tasks = if allow_tasks {
                db.col("tasks").count_documents(base_ws.clone()).await.unwrap_or(0)
            } else { 0 };
            let pending_tasks = if allow_tasks {
                db.col("tasks")
                    .count_documents(doc! {
                        "workspaceId": ws_oid,
                        "isDeleted": { "$ne": true },
                        "status": { "$nin": ["Completed", "Done", "Cancelled"] }
                    })
                    .await
                    .unwrap_or(0)
            } else { 0 };
            let completed_tasks = if allow_tasks {
                db.col("tasks")
                    .count_documents(doc! {
                        "workspaceId": ws_oid,
                        "isDeleted": { "$ne": true },
                        "status": { "$in": ["Completed", "Done"] }
                    })
                    .await
                    .unwrap_or(0)
            } else { 0 };
            let ideas_count = if allow_ideas {
                db.col("ideas").count_documents(base_ws.clone()).await.unwrap_or(0)
            } else { 0 };
            let notes_count = if allow_notes {
                db.col("notes").count_documents(base_ws.clone()).await.unwrap_or(0)
            } else { 0 };
            let routines_count = if allow_routines {
                db.col("routines").count_documents(base_ws.clone()).await.unwrap_or(0)
            } else { 0 };
            let custom_sections_count = if allow_custom {
                db.col("customsections").count_documents(base_ws.clone()).await.unwrap_or(0)
            } else { 0 };
            let documents_count = if allow_docs {
                db.col("documents").count_documents(base_ws).await.unwrap_or(0)
            } else { 0 };

            let mut out = json!({
                "workspace": {
                    "id": ws_oid.to_hex(),
                    "name": name,
                    "type": ws_type,
                    "role": role,
                },
                "counts": {
                    "totalTasks": total_tasks,
                    "pendingTasks": pending_tasks,
                    "completedTasks": completed_tasks,
                    "ideasCount": ideas_count,
                    "notesCount": notes_count,
                    "routinesCount": routines_count,
                    "customSectionsCount": custom_sections_count,
                    "documentsCount": documents_count,
                }
            });

            if include_finance {
                let accounts: Vec<Document> = db
                    .col("accounts")
                    .find(doc! { "userId": user_oid, "isDeleted": { "$ne": true } })
                    .await
                    .map_err(|e| e.to_string())?
                    .try_collect()
                    .await
                    .map_err(|e| e.to_string())?;
                let active_rem = db
                    .col("financialreminders")
                    .count_documents(doc! { "userId": user_oid, "status": "active", "isDeleted": { "$ne": true } })
                    .await
                    .unwrap_or(0);
                out["counts"]["activeFinancialReminders"] = json!(active_rem);
                out["accounts"] = Value::Array(
                    accounts
                        .iter()
                        .map(|a| {
                            json!({
                                "id": get_id_string(a, "_id").unwrap_or_default(),
                                "name": a.get_str("name").unwrap_or("Account"),
                                "type": a.get_str("type").unwrap_or("cash"),
                                "currency": a.get_str("currency").unwrap_or("BDT"),
                                "balance": bson_to_f64(a.get("balance")),
                            })
                        })
                        .collect(),
                );
            }
            out
        }

        "list_workspaces" => {
            let memberships: Vec<Document> = db
                .col("workspacememberships")
                .find(doc! { "userId": user_oid, "status": { "$ne": "suspended" } })
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let ws_oids: Vec<Bson> = memberships
                .iter()
                .filter_map(|m| m.get_object_id("workspaceId").ok().map(Bson::ObjectId))
                .collect();
            let workspaces: Vec<Document> = if ws_oids.is_empty() {
                Vec::new()
            } else {
                db.col("workspaces")
                    .find(doc! { "_id": { "$in": ws_oids }, "isArchived": { "$ne": true } })
                    .await
                    .map_err(|e| e.to_string())?
                    .try_collect()
                    .await
                    .map_err(|e| e.to_string())?
            };
            let ws_map: HashMap<String, &Document> = workspaces
                .iter()
                .filter_map(|w| get_id_string(w, "_id").map(|id| (id, w)))
                .collect();
            let items: Vec<Value> = memberships
                .iter()
                .filter_map(|m| {
                    let wid = get_id_string(m, "workspaceId")?;
                    let w = ws_map.get(&wid)?;
                    Some(json!({
                        "id": wid,
                        "name": w.get_str("name").unwrap_or("Workspace"),
                        "type": w.get_str("type").unwrap_or("personal"),
                        "role": m.get_str("role").unwrap_or("member"),
                        "isActiveDefault": wid == ctx.workspace_id,
                    }))
                })
                .collect();
            json!({ "workspaces": items })
        }

        "list_tasks" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let mut filter = doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } };
            if let Some(st) = get_str("status") {
                filter.insert("status", st);
            }
            if let Some(pr) = get_str("priority") {
                filter.insert("priority", pr);
            }
            if let Some(q) = get_str("search").filter(|s| !s.trim().is_empty()) {
                let esc = escape_regex(q.trim());
                filter.insert(
                    "$or",
                    vec![
                        doc! { "title": { "$regex": &esc, "$options": "i" } },
                        doc! { "description": { "$regex": &esc, "$options": "i" } },
                        doc! { "tags": { "$regex": &esc, "$options": "i" } },
                    ],
                );
            }
            let limit = (get_num("limit").unwrap_or(30.0) as i64).clamp(1, 100);
            let docs: Vec<Document> = db
                .col("tasks")
                .find(filter)
                .sort(doc! { "createdAt": -1 })
                .limit(limit)
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let tasks: Vec<Value> = docs
                .iter()
                .map(|t| {
                    json!({
                        "id": get_id_string(t, "_id").unwrap_or_default(),
                        "slug": t.get_str("slug").unwrap_or(""),
                        "title": t.get_str("title").unwrap_or(""),
                        "description": t.get_str("description").unwrap_or(""),
                        "status": t.get_str("status").unwrap_or("To Do"),
                        "priority": t.get_str("priority").unwrap_or("Medium"),
                        "dueDate": bson_date_to_iso(t.get("dueDate")),
                        "dueTime": t.get_str("dueTime").ok(),
                        "tags": t.get("tags").map(bson_to_json).unwrap_or_else(|| json!([])),
                        "createdAt": bson_date_to_iso(t.get("createdAt")),
                    })
                })
                .collect();
            json!({ "tasks": tasks })
        }

        "create_task" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let title = get_str("title")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Task title is required".to_string())?;
            let status = get_str("status").unwrap_or_else(|| "To Do".to_string());
            let priority = get_str("priority").unwrap_or_else(|| "Medium".to_string());
            let slug = make_slug(&title);
            let now = now_bson();
            let oid = ObjectId::new();
            let completed_at = if status == "Completed" || status == "Done" {
                Bson::DateTime(now)
            } else {
                Bson::Null
            };

            let mut doc = doc! {
                "_id": oid,
                "userId": user_oid,
                "workspaceId": ws_oid,
                "slug": &slug,
                "title": &title,
                "status": &status,
                "priority": &priority,
                "completedAt": completed_at,
                "isDeleted": false,
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(d) = get_str("description") {
                doc.insert("description", d);
            }
            if let Some(n) = get_str("notes") {
                doc.insert("notes", n);
            }
            if let Some(due) = get_str("dueDate").and_then(|s| parse_iso_date_to_bson(&s)) {
                doc.insert("dueDate", due);
            }
            if let Some(dt) = get_str("dueTime") {
                doc.insert("dueTime", dt);
            }
            let tags_bson: Vec<Bson> = args
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| Bson::String(s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            doc.insert("tags", tags_bson);

            db.col("tasks").insert_one(doc.clone()).await.map_err(|e| e.to_string())?;
            json!({
                "task": {
                    "id": oid.to_hex(),
                    "slug": slug,
                    "title": title,
                    "status": status,
                    "priority": priority,
                    "dueDate": bson_date_to_iso(doc.get("dueDate")),
                }
            })
        }

        "update_task" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let key = get_str("taskId").ok_or_else(|| "taskId is required".to_string())?;
            let filter = if let Some(oid) = parse_oid(&key) {
                doc! { "_id": oid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            } else {
                doc! { "slug": key.trim(), "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            };
            let mut set_doc = doc! { "updatedAt": now_bson() };
            if let Some(t) = get_str("title") {
                set_doc.insert("title", t.trim().to_string());
            }
            if let Some(d) = get_str("description") {
                set_doc.insert("description", d);
            }
            if let Some(n) = get_str("notes") {
                set_doc.insert("notes", n);
            }
            if let Some(st) = get_str("status") {
                let comp = if st == "Completed" || st == "Done" {
                    Bson::DateTime(now_bson())
                } else {
                    Bson::Null
                };
                set_doc.insert("status", st);
                set_doc.insert("completedAt", comp);
            }
            if let Some(pr) = get_str("priority") {
                set_doc.insert("priority", pr);
            }
            if let Some(due) = get_str("dueDate") {
                if due.trim().is_empty() {
                    set_doc.insert("dueDate", Bson::Null);
                } else if let Some(dt) = parse_iso_date_to_bson(&due) {
                    set_doc.insert("dueDate", dt);
                }
            }
            if let Some(dt) = get_str("dueTime") {
                set_doc.insert("dueTime", dt);
            }
            if let Some(tags) = args.get("tags").and_then(|v| v.as_array()) {
                let tb: Vec<Bson> = tags
                    .iter()
                    .filter_map(|x| x.as_str().map(|s| Bson::String(s.to_string())))
                    .collect();
                set_doc.insert("tags", tb);
            }

            let updated = db
                .col("tasks")
                .find_one_and_update(filter, doc! { "$set": set_doc })
                .return_document(mongodb::options::ReturnDocument::After)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Task not found in active workspace".to_string())?;
            json!({
                "task": {
                    "id": get_id_string(&updated, "_id").unwrap_or_default(),
                    "slug": updated.get_str("slug").unwrap_or(""),
                    "title": updated.get_str("title").unwrap_or(""),
                    "status": updated.get_str("status").unwrap_or(""),
                    "priority": updated.get_str("priority").unwrap_or(""),
                    "dueDate": bson_date_to_iso(updated.get("dueDate")),
                }
            })
        }

        "delete_task" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let key = get_str("taskId").ok_or_else(|| "taskId is required".to_string())?;
            let filter = if let Some(oid) = parse_oid(&key) {
                doc! { "_id": oid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            } else {
                doc! { "slug": key.trim(), "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            };
            let item = db
                .col("tasks")
                .find_one(filter)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Task not found in active workspace".to_string())?;
            soft_delete_doc(db, "tasks", "Task", "Tasks & Projects", &item, &ctx.user_id, ws_oid).await?
        }

        "list_ideas" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let mut filter = doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } };
            if let Some(st) = get_str("status") {
                filter.insert("status", st);
            }
            if let Some(q) = get_str("search").filter(|s| !s.trim().is_empty()) {
                let esc = escape_regex(q.trim());
                filter.insert(
                    "$or",
                    vec![
                        doc! { "title": { "$regex": &esc, "$options": "i" } },
                        doc! { "description": { "$regex": &esc, "$options": "i" } },
                        doc! { "content": { "$regex": &esc, "$options": "i" } },
                    ],
                );
            }
            let limit = (get_num("limit").unwrap_or(30.0) as i64).clamp(1, 100);
            let docs: Vec<Document> = db
                .col("ideas")
                .find(filter)
                .sort(doc! { "createdAt": -1 })
                .limit(limit)
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let ideas: Vec<Value> = docs
                .iter()
                .map(|i| {
                    json!({
                        "id": get_id_string(i, "_id").unwrap_or_default(),
                        "slug": i.get_str("slug").unwrap_or(""),
                        "title": i.get_str("title").unwrap_or(""),
                        "description": i.get_str("description").unwrap_or(""),
                        "status": i.get_str("status").unwrap_or("Inbox"),
                        "priority": i.get_str("priority").unwrap_or("Medium"),
                        "tags": i.get("tags").map(bson_to_json).unwrap_or_else(|| json!([])),
                    })
                })
                .collect();
            json!({ "ideas": ideas })
        }

        "create_idea" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let title = get_str("title")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Idea title is required".to_string())?;
            let status = get_str("status").unwrap_or_else(|| "Inbox".to_string());
            let priority = get_str("priority").unwrap_or_else(|| "Medium".to_string());
            let slug = make_slug(&title);
            let oid = ObjectId::new();
            let now = now_bson();
            let mut doc = doc! {
                "_id": oid,
                "userId": user_oid,
                "workspaceId": ws_oid,
                "slug": &slug,
                "title": &title,
                "content": get_str("content").unwrap_or_default(),
                "status": &status,
                "priority": &priority,
                "isDeleted": false,
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(d) = get_str("description") {
                doc.insert("description", d);
            }
            let tags_bson: Vec<Bson> = args
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| Bson::String(s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            doc.insert("tags", tags_bson);
            db.col("ideas").insert_one(doc).await.map_err(|e| e.to_string())?;
            json!({ "idea": { "id": oid.to_hex(), "slug": slug, "title": title, "status": status, "priority": priority } })
        }

        "update_idea" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let key = get_str("ideaId").ok_or_else(|| "ideaId is required".to_string())?;
            let filter = if let Some(oid) = parse_oid(&key) {
                doc! { "_id": oid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            } else {
                doc! { "slug": key.trim(), "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            };
            let mut set_doc = doc! { "updatedAt": now_bson() };
            if let Some(t) = get_str("title") { set_doc.insert("title", t.trim().to_string()); }
            if let Some(d) = get_str("description") { set_doc.insert("description", d); }
            if let Some(c) = get_str("content") { set_doc.insert("content", c); }
            if let Some(st) = get_str("status") { set_doc.insert("status", st); }
            if let Some(pr) = get_str("priority") { set_doc.insert("priority", pr); }
            if let Some(tags) = args.get("tags").and_then(|v| v.as_array()) {
                let tb: Vec<Bson> = tags.iter().filter_map(|x| x.as_str().map(|s| Bson::String(s.to_string()))).collect();
                set_doc.insert("tags", tb);
            }
            let updated = db
                .col("ideas")
                .find_one_and_update(filter, doc! { "$set": set_doc })
                .return_document(mongodb::options::ReturnDocument::After)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Idea not found".to_string())?;
            json!({
                "idea": {
                    "id": get_id_string(&updated, "_id").unwrap_or_default(),
                    "slug": updated.get_str("slug").unwrap_or(""),
                    "title": updated.get_str("title").unwrap_or(""),
                    "status": updated.get_str("status").unwrap_or(""),
                    "priority": updated.get_str("priority").unwrap_or(""),
                }
            })
        }

        "delete_idea" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let key = get_str("ideaId").ok_or_else(|| "ideaId is required".to_string())?;
            let filter = if let Some(oid) = parse_oid(&key) {
                doc! { "_id": oid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            } else {
                doc! { "slug": key.trim(), "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            };
            let item = db.col("ideas").find_one(filter).await.map_err(|e| e.to_string())?.ok_or_else(|| "Idea not found".to_string())?;
            soft_delete_doc(db, "ideas", "Idea", "Ideas", &item, &ctx.user_id, ws_oid).await?
        }

        "list_notes" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let groups: Vec<Document> = db
                .col("notegroups")
                .find(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let mut filter = doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } };
            if let Some(gid) = get_str("groupId").and_then(|s| parse_oid(&s)) {
                filter.insert("groupId", gid);
            }
            if let Some(q) = get_str("search").filter(|s| !s.trim().is_empty()) {
                let esc = escape_regex(q.trim());
                filter.insert(
                    "$or",
                    vec![
                        doc! { "title": { "$regex": &esc, "$options": "i" } },
                        doc! { "content": { "$regex": &esc, "$options": "i" } },
                    ],
                );
            }
            let limit = (get_num("limit").unwrap_or(30.0) as i64).clamp(1, 100);
            let notes: Vec<Document> = db
                .col("notes")
                .find(filter)
                .sort(doc! { "updatedAt": -1 })
                .limit(limit)
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            json!({
                "groups": groups.iter().map(|g| json!({
                    "id": get_id_string(g, "_id").unwrap_or_default(),
                    "name": g.get_str("name").unwrap_or(""),
                    "slug": g.get_str("slug").unwrap_or(""),
                })).collect::<Vec<_>>(),
                "notes": notes.iter().map(|n| json!({
                    "id": get_id_string(n, "_id").unwrap_or_default(),
                    "groupId": get_id_string(n, "groupId").unwrap_or_default(),
                    "title": n.get_str("title").unwrap_or(""),
                    "slug": n.get_str("slug").unwrap_or(""),
                    "date": bson_date_to_iso(n.get("date")),
                    "content": n.get_str("content").unwrap_or(""),
                })).collect::<Vec<_>>(),
            })
        }

        "create_note" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let title = get_str("title")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Note title is required".to_string())?;
            let groups_col = db.col("notegroups");
            let mut group: Option<Document> = None;
            if let Some(gid) = get_str("groupId").and_then(|s| parse_oid(&s)) {
                group = groups_col
                    .find_one(doc! { "_id": gid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
                    .await
                    .map_err(|e| e.to_string())?;
            }
            if group.is_none() {
                if let Some(gname) = get_str("groupName").filter(|s| !s.trim().is_empty()) {
                    let esc = format!("^{}$", escape_regex(gname.trim()));
                    group = groups_col
                        .find_one(doc! { "workspaceId": ws_oid, "name": { "$regex": esc, "$options": "i" }, "isDeleted": { "$ne": true } })
                        .await
                        .map_err(|e| e.to_string())?;
                    if group.is_none() {
                        let goid = ObjectId::new();
                        let now = now_bson();
                        let gdoc = doc! {
                            "_id": goid,
                            "userId": user_oid,
                            "workspaceId": ws_oid,
                            "name": gname.trim(),
                            "slug": make_slug(&gname),
                            "isDeleted": false,
                            "createdAt": now,
                            "updatedAt": now,
                        };
                        groups_col.insert_one(gdoc.clone()).await.map_err(|e| e.to_string())?;
                        group = Some(gdoc);
                    }
                }
            }
            if group.is_none() {
                group = groups_col
                    .find_one(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
                    .await
                    .map_err(|e| e.to_string())?;
            }
            if group.is_none() {
                let goid = ObjectId::new();
                let now = now_bson();
                let gdoc = doc! {
                    "_id": goid,
                    "userId": user_oid,
                    "workspaceId": ws_oid,
                    "name": "General",
                    "slug": make_slug("general"),
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                };
                groups_col.insert_one(gdoc.clone()).await.map_err(|e| e.to_string())?;
                group = Some(gdoc);
            }
            let grp = group.ok_or_else(|| "Failed to resolve note group".to_string())?;
            let grp_oid = grp.get_object_id("_id").map_err(|e| e.to_string())?;
            let grp_name = grp.get_str("name").unwrap_or("General").to_string();

            let oid = ObjectId::new();
            let slug = make_slug(&title);
            let now = now_bson();
            db.col("notes")
                .insert_one(doc! {
                    "_id": oid,
                    "userId": user_oid,
                    "workspaceId": ws_oid,
                    "groupId": grp_oid,
                    "title": &title,
                    "slug": &slug,
                    "date": now,
                    "content": get_str("content").unwrap_or_default(),
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await
                .map_err(|e| e.to_string())?;
            json!({
                "note": {
                    "id": oid.to_hex(),
                    "groupId": grp_oid.to_hex(),
                    "groupName": grp_name,
                    "title": title,
                    "slug": slug,
                }
            })
        }

        "update_note" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let key = get_str("noteId").ok_or_else(|| "noteId is required".to_string())?;
            let filter = if let Some(oid) = parse_oid(&key) {
                doc! { "_id": oid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            } else {
                doc! { "slug": key.trim(), "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            };
            let mut set_doc = doc! { "updatedAt": now_bson() };
            if let Some(t) = get_str("title") { set_doc.insert("title", t.trim().to_string()); }
            if let Some(c) = get_str("content") { set_doc.insert("content", c); }
            let updated = db
                .col("notes")
                .find_one_and_update(filter, doc! { "$set": set_doc })
                .return_document(mongodb::options::ReturnDocument::After)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Note not found".to_string())?;
            json!({
                "note": {
                    "id": get_id_string(&updated, "_id").unwrap_or_default(),
                    "title": updated.get_str("title").unwrap_or(""),
                    "slug": updated.get_str("slug").unwrap_or(""),
                }
            })
        }

        "delete_note" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let key = get_str("noteId").ok_or_else(|| "noteId is required".to_string())?;
            let filter = if let Some(oid) = parse_oid(&key) {
                doc! { "_id": oid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            } else {
                doc! { "slug": key.trim(), "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
            };
            let item = db.col("notes").find_one(filter).await.map_err(|e| e.to_string())?.ok_or_else(|| "Note not found".to_string())?;
            soft_delete_doc(db, "notes", "Note", "Notes", &item, &ctx.user_id, ws_oid).await?
        }

        "list_routines" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let docs: Vec<Document> = db
                .col("routines")
                .find(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
                .sort(doc! { "createdAt": -1 })
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            json!({
                "routines": docs.iter().map(|r| json!({
                    "id": get_id_string(r, "_id").unwrap_or_default(),
                    "name": r.get_str("name").unwrap_or(""),
                    "description": r.get_str("description").unwrap_or(""),
                    "schedule": r.get("schedule").map(bson_to_json).unwrap_or_else(|| json!([])),
                    "startTime": r.get_str("startTime").ok(),
                    "endTime": r.get_str("endTime").ok(),
                    "recurrence": r.get_str("recurrence").unwrap_or("daily"),
                    "isActive": r.get_bool("isActive").unwrap_or(true),
                    "items": r.get("items").map(bson_to_json).unwrap_or_else(|| json!([])),
                })).collect::<Vec<_>>()
            })
        }

        "create_routine" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let name = get_str("name")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Routine name is required".to_string())?;
            let recurrence = get_str("recurrence").unwrap_or_else(|| "daily".to_string());
            let oid = ObjectId::new();
            let now = now_bson();
            let sched_bson = args
                .get("schedule")
                .map(crate::bson_helpers::json_to_bson)
                .unwrap_or_else(|| Bson::Array(vec![Bson::String("Daily".to_string())]));
            let items_bson = args
                .get("items")
                .map(crate::bson_helpers::json_to_bson)
                .unwrap_or_else(|| Bson::Array(Vec::new()));
            let mut doc = doc! {
                "_id": oid,
                "userId": user_oid,
                "workspaceId": ws_oid,
                "name": &name,
                "recurrence": &recurrence,
                "schedule": sched_bson,
                "items": items_bson,
                "isActive": true,
                "isDeleted": false,
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(d) = get_str("description") { doc.insert("description", d); }
            if let Some(st) = get_str("startTime") { doc.insert("startTime", st); }
            if let Some(et) = get_str("endTime") { doc.insert("endTime", et); }
            db.col("routines").insert_one(doc).await.map_err(|e| e.to_string())?;
            json!({ "routine": { "id": oid.to_hex(), "name": name, "recurrence": recurrence, "isActive": true } })
        }

        "update_routine" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let rid = get_str("routineId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid routineId".to_string())?;
            let mut set_doc = doc! { "updatedAt": now_bson() };
            if let Some(n) = get_str("name") { set_doc.insert("name", n.trim().to_string()); }
            if let Some(d) = get_str("description") { set_doc.insert("description", d); }
            if let Some(st) = get_str("startTime") { set_doc.insert("startTime", st); }
            if let Some(et) = get_str("endTime") { set_doc.insert("endTime", et); }
            if let Some(rec) = get_str("recurrence") { set_doc.insert("recurrence", rec); }
            if let Some(act) = get_bool("isActive") { set_doc.insert("isActive", act); }
            if let Some(sched) = args.get("schedule") {
                set_doc.insert("schedule", crate::bson_helpers::json_to_bson(sched));
            }
            if let Some(items) = args.get("items") {
                set_doc.insert("items", crate::bson_helpers::json_to_bson(items));
            }
            let updated = db
                .col("routines")
                .find_one_and_update(
                    doc! { "_id": rid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } },
                    doc! { "$set": set_doc },
                )
                .return_document(mongodb::options::ReturnDocument::After)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Routine not found".to_string())?;
            json!({
                "routine": {
                    "id": get_id_string(&updated, "_id").unwrap_or_default(),
                    "name": updated.get_str("name").unwrap_or(""),
                    "recurrence": updated.get_str("recurrence").unwrap_or("daily"),
                    "isActive": updated.get_bool("isActive").unwrap_or(true),
                }
            })
        }

        "delete_routine" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let rid = get_str("routineId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid routineId".to_string())?;
            let item = db
                .col("routines")
                .find_one(doc! { "_id": rid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Routine not found".to_string())?;
            soft_delete_doc(db, "routines", "Routine", "Routines", &item, &ctx.user_id, ws_oid).await?
        }

        "list_finance_summary" => {
            let limit = (get_num("limit").unwrap_or(30.0) as i64).clamp(1, 100);
            let user_f = doc! { "userId": user_oid, "isDeleted": { "$ne": true } };
            let accounts: Vec<Document> = db.col("accounts").find(user_f.clone()).sort(doc! { "createdAt": 1 }).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let categories: Vec<Document> = db.col("categories").find(doc! { "userId": user_oid }).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let transactions: Vec<Document> = db.col("transactions").find(user_f.clone()).sort(doc! { "date": -1, "createdAt": -1 }).limit(limit).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let reminders: Vec<Document> = db.col("financialreminders").find(doc! { "userId": user_oid, "status": "active", "isDeleted": { "$ne": true } }).sort(doc! { "dueDate": 1 }).limit(20).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let investments: Vec<Document> = db.col("investments").find(user_f.clone()).sort(doc! { "createdAt": -1 }).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let inv_txs: Vec<Document> = db.col("investmenttransactions").find(doc! { "userId": user_oid }).sort(doc! { "date": -1 }).limit(50).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;

            let mut acc_type_map: HashMap<String, String> = HashMap::new();
            let mut liquid_vals = Vec::new();
            let mut credit_vals = Vec::new();
            let mut inv_acc_vals = Vec::new();
            let mut primary_currency = "BDT".to_string();
            if let Some(first_acc) = accounts.first() {
                if let Ok(c) = first_acc.get_str("currency") {
                    primary_currency = c.to_string();
                }
            } else if let Some(first_inv) = investments.first() {
                if let Ok(c) = first_inv.get_str("currency") {
                    primary_currency = c.to_string();
                }
            }

            for a in &accounts {
                let aid = get_id_string(a, "_id").unwrap_or_default();
                let atype = a.get_str("type").unwrap_or("cash").to_string();
                let bal = bson_to_f64(a.get("balance"));
                acc_type_map.insert(aid, atype.clone());
                if atype == "investment" {
                    inv_acc_vals.push(bal);
                } else if atype == "credit" {
                    credit_vals.push(bal);
                } else {
                    liquid_vals.push(bal);
                }
            }

            let mut holdings_cur_cents = 0_i64;
            let mut holdings_cost_cents = 0_i64;
            for inv in &investments {
                let qty = bson_to_f64(inv.get("quantity"));
                let avg = bson_to_f64(inv.get("averageCost"));
                let cur = bson_to_f64(inv.get("currentPrice"));
                holdings_cur_cents += (qty * cur * 100.0).round() as i64;
                holdings_cost_cents += (qty * avg * 100.0).round() as i64;
            }

            let liquid_cash_total = calculate_net_worth(&[liquid_vals.iter().sum(), credit_vals.iter().sum()], &[]);
            let inv_accounts_total: f64 = inv_acc_vals.iter().sum();
            let holdings_current_val = to_decimal(holdings_cur_cents);
            let total_portfolio_val = to_decimal(to_cents(inv_accounts_total) + holdings_cur_cents);
            let net_worth = calculate_net_worth(&[liquid_cash_total, total_portfolio_val], &[]);

            let mut liq_inc_cents = 0_i64;
            let mut liq_exp_cents = 0_i64;
            let mut inv_dep_cents = 0_i64;
            let mut inv_ret_cents = 0_i64;
            let mut inv_loss_cents = 0_i64;

            for tx in &transactions {
                let tx_type = tx.get_str("type").unwrap_or("expense");
                let aid = get_id_string(tx, "accountId").unwrap_or_default();
                let atype = acc_type_map.get(&aid).map(|s| s.as_str()).unwrap_or("cash");
                let amt_cents = to_cents(bson_to_f64(tx.get("amount")));
                if tx_type == "transfer" {
                    if atype == "investment" && tx.get_str("description").unwrap_or("").starts_with("Transfer from:") {
                        inv_dep_cents += amt_cents;
                    }
                    continue;
                }
                if atype == "investment" {
                    if tx_type == "income" {
                        inv_dep_cents += amt_cents;
                    }
                    continue;
                }
                if atype == "credit" && tx_type == "income" {
                    continue;
                }
                if tx_type == "income" {
                    liq_inc_cents += amt_cents;
                } else if tx_type == "expense" {
                    liq_exp_cents += amt_cents;
                }
            }
            for itx in &inv_txs {
                let amt_cents = to_cents(bson_to_f64(itx.get("amount")));
                match itx.get_str("type").unwrap_or("") {
                    "DIVIDEND" => inv_ret_cents += amt_cents,
                    "FEE" => inv_loss_cents += amt_cents,
                    _ => {}
                }
            }

            let net_cashflow_cents = liq_inc_cents - liq_exp_cents;
            let savings_rate = if liq_inc_cents > 0 {
                ((net_cashflow_cents as f64 / liq_inc_cents as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };
            let total_cap_cents = inv_dep_cents + holdings_cost_cents;
            let net_ret_cents = (holdings_cur_cents - holdings_cost_cents) + inv_ret_cents - inv_loss_cents;
            let roi_base = if total_cap_cents > 0 { total_cap_cents } else { to_cents(inv_accounts_total) };
            let roi_pct = if roi_base > 0 {
                ((net_ret_cents as f64 / roi_base as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };

            json!({
                "overview": {
                    "primaryCurrency": primary_currency,
                    "netWorth": net_worth,
                    "liquidCashTotal": liquid_cash_total,
                    "investmentPortfolioTotal": total_portfolio_val,
                    "liquidCashflow": {
                        "income": to_decimal(liq_inc_cents),
                        "expense": to_decimal(liq_exp_cents),
                        "net": to_decimal(net_cashflow_cents),
                        "savingsRatePercent": savings_rate,
                        "note": "Excludes investment accounts and inter-account transfers"
                    },
                    "investmentsSummary": {
                        "investmentAccountsTotal": inv_accounts_total,
                        "holdingsCurrentValue": holdings_current_val,
                        "capitalDeposited": to_decimal(total_cap_cents),
                        "netReturn": to_decimal(net_ret_cents),
                        "roiPercent": roi_pct,
                    }
                },
                "accounts": accounts.iter().map(|a| json!({
                    "id": get_id_string(a, "_id").unwrap_or_default(),
                    "name": a.get_str("name").unwrap_or(""),
                    "type": a.get_str("type").unwrap_or("cash"),
                    "currency": a.get_str("currency").unwrap_or("BDT"),
                    "balance": bson_to_f64(a.get("balance")),
                })).collect::<Vec<_>>(),
                "investments": investments.iter().map(|inv| json!({
                    "id": get_id_string(inv, "_id").unwrap_or_default(),
                    "assetName": inv.get_str("assetName").unwrap_or(""),
                    "assetType": inv.get_str("assetType").unwrap_or("Stock"),
                    "quantity": bson_to_f64(inv.get("quantity")),
                    "averageCost": bson_to_f64(inv.get("averageCost")),
                    "currentPrice": bson_to_f64(inv.get("currentPrice")),
                    "currency": inv.get_str("currency").unwrap_or("BDT"),
                })).collect::<Vec<_>>(),
                "categories": categories.iter().map(|c| json!({
                    "id": get_id_string(c, "_id").unwrap_or_default(),
                    "name": c.get_str("name").unwrap_or(""),
                    "type": c.get_str("type").unwrap_or("expense"),
                })).collect::<Vec<_>>(),
                "recentTransactions": transactions.iter().map(|tx| json!({
                    "id": get_id_string(tx, "_id").unwrap_or_default(),
                    "type": tx.get_str("type").unwrap_or("expense"),
                    "investmentAction": tx.get_str("investmentAction").ok(),
                    "amount": bson_to_f64(tx.get("amount")),
                    "currency": tx.get_str("currency").unwrap_or("BDT"),
                    "description": tx.get_str("description").unwrap_or(""),
                    "accountId": get_id_string(tx, "accountId").unwrap_or_default(),
                    "date": bson_date_to_iso(tx.get("date")),
                })).collect::<Vec<_>>(),
                "reminders": reminders.iter().map(|r| json!({
                    "id": get_id_string(r, "_id").unwrap_or_default(),
                    "title": r.get_str("title").unwrap_or(""),
                    "category": r.get_str("category").unwrap_or("other"),
                    "amount": bson_to_f64(r.get("amount")),
                    "currency": r.get_str("currency").unwrap_or("BDT"),
                    "dueDate": bson_date_to_iso(r.get("dueDate")),
                })).collect::<Vec<_>>(),
            })
        }

        "create_account" => {
            let name = get_str("name")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Account name is required".to_string())?;
            let acc_type = get_str("type").ok_or_else(|| "Account type is required".to_string())?;
            let currency = get_str("currency").unwrap_or_else(|| "BDT".to_string());
            let bal = get_num("balance").unwrap_or(0.0);
            let oid = ObjectId::new();
            let now = now_bson();
            db.col("accounts")
                .insert_one(doc! {
                    "_id": oid,
                    "userId": user_oid,
                    "name": &name,
                    "type": &acc_type,
                    "currency": &currency,
                    "balance": decimal128_from_f64(bal),
                    "isActive": true,
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await
                .map_err(|e| e.to_string())?;
            json!({ "account": { "id": oid.to_hex(), "name": name, "type": acc_type, "currency": currency, "balance": bal } })
        }

        "create_transaction" => {
            let acc_oid = get_str("accountId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid accountId".to_string())?;
            let tx_type = get_str("type").ok_or_else(|| "type is required".to_string())?;
            if tx_type != "income" && tx_type != "expense" {
                return Err("type must be 'income' or 'expense'".to_string());
            }
            let amount = get_num("amount").filter(|v| *v > 0.0).ok_or_else(|| "Positive amount required".to_string())?;
            let description = get_str("description")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "description is required".to_string())?;

            let cats_col = db.col("categories");
            let mut cat_oid: Option<ObjectId> = None;
            if let Some(cid) = get_str("categoryId").and_then(|s| parse_oid(&s)) {
                if let Ok(Some(c)) = cats_col.find_one(doc! { "_id": cid, "userId": user_oid }).await {
                    cat_oid = c.get_object_id("_id").ok();
                }
            } else if let Some(cname) = get_str("categoryName").filter(|s| !s.trim().is_empty()) {
                let esc = format!("^{}$", escape_regex(cname.trim()));
                if let Ok(Some(c)) = cats_col
                    .find_one(doc! { "userId": user_oid, "type": &tx_type, "name": { "$regex": esc, "$options": "i" } })
                    .await
                {
                    cat_oid = c.get_object_id("_id").ok();
                } else {
                    let new_cid = ObjectId::new();
                    let now = now_bson();
                    let _ = cats_col
                        .insert_one(doc! {
                            "_id": new_cid,
                            "userId": user_oid,
                            "name": cname.trim(),
                            "type": &tx_type,
                            "createdAt": now,
                            "updatedAt": now,
                        })
                        .await;
                    cat_oid = Some(new_cid);
                }
            }
            if cat_oid.is_none() {
                if let Ok(Some(c)) = cats_col.find_one(doc! { "userId": user_oid, "type": &tx_type }).await {
                    cat_oid = c.get_object_id("_id").ok();
                } else {
                    let new_cid = ObjectId::new();
                    let now = now_bson();
                    let fallback_name = if tx_type == "income" { "General Income" } else { "General Expense" };
                    let _ = cats_col
                        .insert_one(doc! {
                            "_id": new_cid,
                            "userId": user_oid,
                            "name": fallback_name,
                            "type": &tx_type,
                            "createdAt": now,
                            "updatedAt": now,
                        })
                        .await;
                    cat_oid = Some(new_cid);
                }
            }

            let acc = db
                .col("accounts")
                .find_one(doc! { "_id": acc_oid, "userId": user_oid, "isDeleted": { "$ne": true } })
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Account not found".to_string())?;
            let current_bal = bson_to_f64(acc.get("balance"));
            let new_bal = calculate_new_balance(current_bal, amount, &tx_type);
            let acc_name = acc.get_str("name").unwrap_or("Account").to_string();
            let currency = acc.get_str("currency").unwrap_or("BDT").to_string();

            db.col("accounts")
                .update_one(
                    doc! { "_id": acc_oid, "userId": user_oid },
                    doc! { "$set": { "balance": decimal128_from_f64(new_bal), "updatedAt": now_bson() } },
                )
                .await
                .map_err(|e| e.to_string())?;

            let tx_oid = ObjectId::new();
            let tx_date = get_str("date")
                .and_then(|s| parse_iso_date_to_bson(&s))
                .unwrap_or_else(now_bson);
            let now = now_bson();
            let tags_bson: Vec<Bson> = args
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| Bson::String(s.to_string()))).collect())
                .unwrap_or_default();

            db.col("transactions")
                .insert_one(doc! {
                    "_id": tx_oid,
                    "userId": user_oid,
                    "amount": decimal128_from_f64(amount),
                    "currency": &currency,
                    "date": tx_date,
                    "accountId": acc_oid,
                    "categoryId": cat_oid.map(Bson::ObjectId).unwrap_or(Bson::Null),
                    "description": &description,
                    "type": &tx_type,
                    "tags": tags_bson,
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await
                .map_err(|e| e.to_string())?;

            json!({
                "transaction": {
                    "id": tx_oid.to_hex(),
                    "type": tx_type,
                    "amount": amount,
                    "currency": currency,
                    "description": description,
                    "date": bson_date_to_iso(Some(&Bson::DateTime(tx_date))),
                },
                "account": {
                    "id": acc_oid.to_hex(),
                    "name": acc_name,
                    "previousBalance": current_bal,
                    "newBalance": new_bal,
                }
            })
        }

        "delete_transaction" => {
            let tx_oid = get_str("transactionId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid transactionId".to_string())?;
            let tx = db
                .col("transactions")
                .find_one(doc! { "_id": tx_oid, "userId": user_oid, "isDeleted": { "$ne": true } })
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Transaction not found".to_string())?;
            let tx_type = tx.get_str("type").unwrap_or("expense");
            if tx_type == "transfer" {
                return Err("Delete transfer transactions directly in Money UI to handle paired accounts".to_string());
            }
            let tx_amount = bson_to_f64(tx.get("amount"));
            let reverse_type = if tx_type == "income" { "expense" } else { "income" };
            let mut new_bal_val: Option<f64> = None;
            if let Ok(acc_oid) = tx.get_object_id("accountId") {
                if let Ok(Some(acc)) = db.col("accounts").find_one(doc! { "_id": acc_oid, "userId": user_oid }).await {
                    let cur = bson_to_f64(acc.get("balance"));
                    let nb = calculate_new_balance(cur, tx_amount, reverse_type);
                    let _ = db
                        .col("accounts")
                        .update_one(
                            doc! { "_id": acc_oid },
                            doc! { "$set": { "balance": decimal128_from_f64(nb), "updatedAt": now_bson() } },
                        )
                        .await;
                    new_bal_val = Some(nb);
                }
            }
            let ws_oid = parse_oid(&ctx.workspace_id).unwrap_or(user_oid);
            let _ = soft_delete_doc(db, "transactions", "Transaction", "Finance", &tx, &ctx.user_id, ws_oid).await?;
            json!({
                "deletedId": tx_oid.to_hex(),
                "reversedAmount": tx_amount,
                "newAccountBalance": new_bal_val,
            })
        }

        "list_investments" => {
            let holdings: Vec<Document> = db.col("investments").find(doc! { "userId": user_oid, "isDeleted": { "$ne": true } }).sort(doc! { "createdAt": -1 }).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let accounts: Vec<Document> = db.col("accounts").find(doc! { "userId": user_oid, "type": "investment", "isDeleted": { "$ne": true } }).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            let inv_txs: Vec<Document> = db.col("investmenttransactions").find(doc! { "userId": user_oid }).sort(doc! { "date": -1 }).limit(30).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;

            json!({
                "investmentAccounts": accounts.iter().map(|a| json!({
                    "id": get_id_string(a, "_id").unwrap_or_default(),
                    "name": a.get_str("name").unwrap_or(""),
                    "currency": a.get_str("currency").unwrap_or("BDT"),
                    "balance": bson_to_f64(a.get("balance")),
                })).collect::<Vec<_>>(),
                "holdings": holdings.iter().map(|h| {
                    let qty = bson_to_f64(h.get("quantity"));
                    let avg = bson_to_f64(h.get("averageCost"));
                    let cur = bson_to_f64(h.get("currentPrice"));
                    let cost_basis = to_decimal((qty * avg * 100.0).round() as i64);
                    let market_val = to_decimal((qty * cur * 100.0).round() as i64);
                    let gain_loss = to_decimal(to_cents(market_val) - to_cents(cost_basis));
                    let roi_pct = if cost_basis > 0.0 { ((gain_loss / cost_basis) * 1000.0).round() / 10.0 } else { 0.0 };
                    json!({
                        "id": get_id_string(h, "_id").unwrap_or_default(),
                        "assetName": h.get_str("assetName").unwrap_or(""),
                        "assetType": h.get_str("assetType").unwrap_or("Stock"),
                        "quantity": qty,
                        "averageCost": avg,
                        "currentPrice": cur,
                        "costBasis": cost_basis,
                        "marketValue": market_val,
                        "gainLoss": gain_loss,
                        "roiPercent": roi_pct,
                        "currency": h.get_str("currency").unwrap_or("BDT"),
                    })
                }).collect::<Vec<_>>(),
                "recentActivity": inv_txs.iter().map(|t| json!({
                    "id": get_id_string(t, "_id").unwrap_or_default(),
                    "investmentId": get_id_string(t, "investmentId").unwrap_or_default(),
                    "type": t.get_str("type").unwrap_or(""),
                    "quantity": bson_to_f64(t.get("quantity")),
                    "unitPrice": bson_to_f64(t.get("unitPrice")),
                    "amount": bson_to_f64(t.get("amount")),
                    "currency": t.get_str("currency").unwrap_or("BDT"),
                    "date": bson_date_to_iso(t.get("date")),
                    "notes": t.get_str("notes").unwrap_or(""),
                })).collect::<Vec<_>>(),
            })
        }

        "create_investment" => {
            let asset_name = get_str("assetName").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| "assetName is required".to_string())?;
            let asset_type = get_str("assetType").unwrap_or_else(|| "Stock".to_string());
            let qty = get_num("quantity").filter(|v| *v > 0.0).ok_or_else(|| "Positive quantity required".to_string())?;
            let avg = get_num("averageCost").filter(|v| *v >= 0.0).ok_or_else(|| "averageCost required".to_string())?;
            let cur = get_num("currentPrice").unwrap_or(avg);
            let currency = get_str("currency").unwrap_or_else(|| "BDT".to_string());
            let total_cost = to_decimal((qty * avg * 100.0).round() as i64);

            let mut linked_acc_oid: Option<ObjectId> = None;
            if let Some(src_oid) = get_str("sourceAccountId").and_then(|s| parse_oid(&s)) {
                let acc = db
                    .col("accounts")
                    .find_one(doc! { "_id": src_oid, "userId": user_oid, "isDeleted": { "$ne": true } })
                    .await
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| "Source account not found".to_string())?;
                let bal = bson_to_f64(acc.get("balance"));
                let nb = calculate_new_balance(bal, total_cost, "expense");
                db.col("accounts")
                    .update_one(
                        doc! { "_id": src_oid },
                        doc! { "$set": { "balance": decimal128_from_f64(nb), "updatedAt": now_bson() } },
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                linked_acc_oid = Some(src_oid);
            }

            let oid = ObjectId::new();
            let now = now_bson();
            db.col("investments")
                .insert_one(doc! {
                    "_id": oid,
                    "userId": user_oid,
                    "assetName": &asset_name,
                    "assetType": &asset_type,
                    "quantity": decimal128_from_f64(qty),
                    "averageCost": decimal128_from_f64(avg),
                    "currentPrice": decimal128_from_f64(cur),
                    "currency": &currency,
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await
                .map_err(|e| e.to_string())?;

            let mut itx_doc = doc! {
                "_id": ObjectId::new(),
                "userId": user_oid,
                "investmentId": oid,
                "type": "BUY",
                "quantity": decimal128_from_f64(qty),
                "unitPrice": decimal128_from_f64(avg),
                "fees": decimal128_from_f64(0.0),
                "amount": decimal128_from_f64(total_cost),
                "currency": &currency,
                "date": now,
                "notes": "Created via AI/MCP tool",
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(aoid) = linked_acc_oid {
                itx_doc.insert("accountId", aoid);
            }
            let _ = db.col("investmenttransactions").insert_one(itx_doc).await;

            json!({
                "holding": {
                    "id": oid.to_hex(),
                    "assetName": asset_name,
                    "assetType": asset_type,
                    "quantity": qty,
                    "averageCost": avg,
                    "currentPrice": cur,
                    "currency": currency,
                }
            })
        }

        "record_investment_transaction" => {
            let inv_oid = get_str("investmentId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid investmentId".to_string())?;
            let action = get_str("action").ok_or_else(|| "action is required".to_string())?;
            let price = get_num("price").filter(|v| *v >= 0.0).ok_or_else(|| "price is required".to_string())?;
            let qty = get_num("quantity").unwrap_or(1.0);
            let fee = get_num("fee").unwrap_or(0.0);

            let holding = db
                .col("investments")
                .find_one(doc! { "_id": inv_oid, "userId": user_oid, "isDeleted": { "$ne": true } })
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Investment holding not found".to_string())?;
            let asset_name = holding.get_str("assetName").unwrap_or("").to_string();
            let currency = holding.get_str("currency").unwrap_or("BDT").to_string();

            if action == "UPDATE_PRICE" {
                db.col("investments")
                    .update_one(
                        doc! { "_id": inv_oid },
                        doc! { "$set": { "currentPrice": decimal128_from_f64(price), "updatedAt": now_bson() } },
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                return Ok(json!({ "holding": { "id": inv_oid.to_hex(), "assetName": asset_name, "currentPrice": price } }));
            }

            let prev_qty = bson_to_f64(holding.get("quantity"));
            let prev_avg = bson_to_f64(holding.get("averageCost"));
            let mut new_qty = prev_qty;
            let mut new_avg = prev_avg;
            let mut new_cur = bson_to_f64(holding.get("currentPrice"));
            let amount = match action.as_str() {
                "BUY" => {
                    if qty <= 0.0 {
                        return Err("BUY requires positive quantity".to_string());
                    }
                    new_qty = prev_qty + qty;
                    new_avg = if new_qty > 0.0 {
                        (prev_qty * prev_avg + qty * price) / new_qty
                    } else {
                        price
                    };
                    new_cur = price;
                    to_decimal((qty * price * 100.0).round() as i64 + to_cents(fee))
                }
                "SELL" => {
                    if qty <= 0.0 || qty > prev_qty + 1e-8 {
                        return Err("SELL quantity exceeds holding quantity".to_string());
                    }
                    new_qty = (prev_qty - qty).max(0.0);
                    if price > 0.0 {
                        new_cur = price;
                    }
                    to_decimal(((qty * price * 100.0).round() as i64 - to_cents(fee)).max(0))
                }
                "DIVIDEND" => to_decimal((to_cents(price * qty) - to_cents(fee)).max(0)),
                "FEE" => to_decimal(to_cents(if fee > 0.0 { fee } else { price })),
                _ => return Err("Invalid investment action".to_string()),
            };

            db.col("investments")
                .update_one(
                    doc! { "_id": inv_oid },
                    doc! {
                        "$set": {
                            "quantity": decimal128_from_f64((new_qty * 1_000_000.0).round() / 1_000_000.0),
                            "averageCost": decimal128_from_f64((new_avg * 10_000.0).round() / 10_000.0),
                            "currentPrice": decimal128_from_f64(new_cur),
                            "updatedAt": now_bson(),
                        }
                    },
                )
                .await
                .map_err(|e| e.to_string())?;

            let itx_oid = ObjectId::new();
            let now = now_bson();
            let mut itx_doc = doc! {
                "_id": itx_oid,
                "userId": user_oid,
                "investmentId": inv_oid,
                "type": &action,
                "quantity": decimal128_from_f64(qty),
                "unitPrice": decimal128_from_f64(price),
                "fees": decimal128_from_f64(fee),
                "amount": decimal128_from_f64(amount),
                "currency": currency,
                "date": now,
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(n) = get_str("notes") {
                itx_doc.insert("notes", n);
            }
            db.col("investmenttransactions").insert_one(itx_doc).await.map_err(|e| e.to_string())?;

            json!({
                "holding": {
                    "id": inv_oid.to_hex(),
                    "assetName": asset_name,
                    "quantity": new_qty,
                    "averageCost": new_avg,
                    "currentPrice": new_cur,
                },
                "transactionId": itx_oid.to_hex(),
                "amount": amount,
            })
        }

        "list_financial_reminders" => {
            let mut filter = doc! { "userId": user_oid, "isDeleted": { "$ne": true } };
            if let Some(st) = get_str("status") {
                filter.insert("status", st);
            }
            let docs: Vec<Document> = db
                .col("financialreminders")
                .find(filter)
                .sort(doc! { "dueDate": 1 })
                .limit(50)
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            json!({
                "reminders": docs.iter().map(|r| json!({
                    "id": get_id_string(r, "_id").unwrap_or_default(),
                    "title": r.get_str("title").unwrap_or(""),
                    "category": r.get_str("category").unwrap_or("other"),
                    "amount": bson_to_f64(r.get("amount")),
                    "currency": r.get_str("currency").unwrap_or("USD"),
                    "status": r.get_str("status").unwrap_or("active"),
                    "dueDate": bson_date_to_iso(r.get("dueDate")),
                    "recurrence": r.get_str("recurrence").unwrap_or("none"),
                })).collect::<Vec<_>>()
            })
        }

        "create_financial_reminder" => {
            let title = get_str("title").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| "title is required".to_string())?;
            let amount = get_num("amount").filter(|v| *v >= 0.0).ok_or_else(|| "amount is required".to_string())?;
            let due_str = get_str("dueDate").ok_or_else(|| "dueDate is required".to_string())?;
            let due = parse_iso_date_to_bson(&due_str).ok_or_else(|| "Invalid dueDate".to_string())?;
            let currency = get_str("currency").unwrap_or_else(|| "USD".to_string());
            let category = get_str("category").unwrap_or_else(|| "other".to_string());
            let recurrence = get_str("recurrence").unwrap_or_else(|| "none".to_string());
            let oid = ObjectId::new();
            let now = now_bson();
            let mut doc = doc! {
                "_id": oid,
                "userId": user_oid,
                "title": &title,
                "category": &category,
                "amount": decimal128_from_f64(amount),
                "currency": &currency,
                "dueDate": due,
                "nextDueDate": due,
                "recurrence": &recurrence,
                "status": "active",
                "isDeleted": false,
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(n) = get_str("notes") { doc.insert("notes", n); }
            db.col("financialreminders").insert_one(doc).await.map_err(|e| e.to_string())?;
            json!({
                "reminder": {
                    "id": oid.to_hex(),
                    "title": title,
                    "amount": amount,
                    "currency": currency,
                    "dueDate": bson_date_to_iso(Some(&Bson::DateTime(due))),
                }
            })
        }

        "update_financial_reminder" => {
            let rid = get_str("reminderId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid reminderId".to_string())?;
            let mut set_doc = doc! { "updatedAt": now_bson() };
            if let Some(st) = get_str("status") { set_doc.insert("status", st); }
            if let Some(amt) = get_num("amount") { set_doc.insert("amount", decimal128_from_f64(amt)); }
            if let Some(dstr) = get_str("dueDate") {
                if let Some(dt) = parse_iso_date_to_bson(&dstr) {
                    set_doc.insert("dueDate", dt);
                    set_doc.insert("nextDueDate", dt);
                }
            }
            if let Some(n) = get_str("notes") { set_doc.insert("notes", n); }
            let updated = db
                .col("financialreminders")
                .find_one_and_update(
                    doc! { "_id": rid, "userId": user_oid, "isDeleted": { "$ne": true } },
                    doc! { "$set": set_doc },
                )
                .return_document(mongodb::options::ReturnDocument::After)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Financial reminder not found".to_string())?;
            json!({
                "reminder": {
                    "id": get_id_string(&updated, "_id").unwrap_or_default(),
                    "title": updated.get_str("title").unwrap_or(""),
                    "status": updated.get_str("status").unwrap_or("active"),
                    "amount": bson_to_f64(updated.get("amount")),
                    "dueDate": bson_date_to_iso(updated.get("dueDate")),
                }
            })
        }

        "list_invoices" => {
            let mut filter = doc! { "userId": user_oid, "isDeleted": { "$ne": true } };
            if let Some(st) = get_str("status") { filter.insert("status", st); }
            let limit = (get_num("limit").unwrap_or(30.0) as i64).clamp(1, 100);
            let docs: Vec<Document> = db.col("invoices").find(filter).sort(doc! { "createdAt": -1 }).limit(limit).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            json!({
                "invoices": docs.iter().map(|inv| json!({
                    "id": get_id_string(inv, "_id").unwrap_or_default(),
                    "invoiceNumber": inv.get_str("invoiceNumber").unwrap_or(""),
                    "clientName": inv.get_str("clientName").unwrap_or(""),
                    "status": inv.get_str("status").unwrap_or("draft"),
                    "totalAmount": bson_to_f64(inv.get("totalAmount")),
                    "currency": inv.get_str("currency").unwrap_or("USD"),
                    "issueDate": bson_date_to_iso(inv.get("issueDate")),
                    "dueDate": bson_date_to_iso(inv.get("dueDate")),
                })).collect::<Vec<_>>()
            })
        }

        "list_custom_sections" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let sections: Vec<Document> = db
                .col("customsections")
                .find(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let mut records = Vec::new();
            if let Some(sid) = get_str("sectionId").and_then(|s| parse_oid(&s)) {
                let rdocs: Vec<Document> = db
                    .col("customrecords")
                    .find(doc! { "workspaceId": ws_oid, "sectionId": sid, "isDeleted": { "$ne": true } })
                    .sort(doc! { "createdAt": -1 })
                    .limit(50)
                    .await
                    .map_err(|e| e.to_string())?
                    .try_collect()
                    .await
                    .map_err(|e| e.to_string())?;
                for r in rdocs {
                    records.push(json!({
                        "id": get_id_string(&r, "_id").unwrap_or_default(),
                        "title": r.get_str("title").unwrap_or(""),
                        "slug": r.get_str("slug").unwrap_or(""),
                        "data": r.get("data").map(bson_to_json).unwrap_or_else(|| json!({})),
                    }));
                }
            }
            json!({
                "sections": sections.iter().map(|s| json!({
                    "id": get_id_string(s, "_id").unwrap_or_default(),
                    "name": s.get_str("name").unwrap_or(""),
                    "slug": s.get_str("slug").unwrap_or(""),
                    "layout": s.get_str("layout").unwrap_or("table"),
                })).collect::<Vec<_>>(),
                "records": records,
            })
        }

        "create_custom_record" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let sid = get_str("sectionId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid sectionId".to_string())?;
            let title = get_str("title").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| "title is required".to_string())?;
            let sec = db.col("customsections").find_one(doc! { "_id": sid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }).await.map_err(|e| e.to_string())?.ok_or_else(|| "CustomSection not found".to_string())?;
            let sec_oid = sec.get_object_id("_id").map_err(|e| e.to_string())?;
            let oid = ObjectId::new();
            let slug = make_slug(&title);
            let now = now_bson();
            let data_bson = args.get("data").map(crate::bson_helpers::json_to_bson).unwrap_or_else(|| Bson::Document(Document::new()));
            db.col("customrecords")
                .insert_one(doc! {
                    "_id": oid,
                    "sectionId": sec_oid,
                    "userId": user_oid,
                    "workspaceId": ws_oid,
                    "title": &title,
                    "slug": &slug,
                    "date": now,
                    "data": data_bson,
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await
                .map_err(|e| e.to_string())?;
            json!({ "record": { "id": oid.to_hex(), "title": title, "slug": slug, "sectionId": sec_oid.to_hex() } })
        }

        "list_custom_records" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let sid = get_str("sectionId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid sectionId".to_string())?;
            let mut filter = doc! { "workspaceId": ws_oid, "sectionId": sid, "isDeleted": { "$ne": true } };
            if let Some(q) = get_str("search").filter(|s| !s.trim().is_empty()) {
                filter.insert("title", doc! { "$regex": escape_regex(q.trim()), "$options": "i" });
            }
            let limit = (get_num("limit").unwrap_or(40.0) as i64).clamp(1, 100);
            let docs: Vec<Document> = db.col("customrecords").find(filter).sort(doc! { "createdAt": -1 }).limit(limit).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            json!({
                "records": docs.iter().map(|r| json!({
                    "id": get_id_string(r, "_id").unwrap_or_default(),
                    "title": r.get_str("title").unwrap_or(""),
                    "slug": r.get_str("slug").unwrap_or(""),
                    "data": r.get("data").map(bson_to_json).unwrap_or_else(|| json!({})),
                })).collect::<Vec<_>>()
            })
        }

        "update_custom_record" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let rid = get_str("recordId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid recordId".to_string())?;
            let existing = db.col("customrecords").find_one(doc! { "_id": rid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }).await.map_err(|e| e.to_string())?.ok_or_else(|| "CustomRecord not found".to_string())?;
            let mut set_doc = doc! { "updatedAt": now_bson() };
            if let Some(t) = get_str("title") { set_doc.insert("title", t.trim().to_string()); }
            if let Some(Value::Object(new_map)) = args.get("data") {
                let mut merged = existing.get_document("data").cloned().unwrap_or_default();
                for (k, v) in new_map {
                    merged.insert(k, crate::bson_helpers::json_to_bson(v));
                }
                set_doc.insert("data", merged);
            }
            let updated = db
                .col("customrecords")
                .find_one_and_update(doc! { "_id": rid }, doc! { "$set": set_doc })
                .return_document(mongodb::options::ReturnDocument::After)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "CustomRecord not found".to_string())?;
            json!({
                "record": {
                    "id": get_id_string(&updated, "_id").unwrap_or_default(),
                    "title": updated.get_str("title").unwrap_or(""),
                    "slug": updated.get_str("slug").unwrap_or(""),
                }
            })
        }

        "delete_custom_record" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let rid = get_str("recordId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid recordId".to_string())?;
            let item = db.col("customrecords").find_one(doc! { "_id": rid, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }).await.map_err(|e| e.to_string())?.ok_or_else(|| "CustomRecord not found".to_string())?;
            soft_delete_doc(db, "customrecords", "CustomRecord", "Custom Sections", &item, &ctx.user_id, ws_oid).await?
        }

        "list_documents" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let limit = (get_num("limit").unwrap_or(30.0) as i64).clamp(1, 100);
            let docs: Vec<Document> = db.col("documents").find(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } }).sort(doc! { "createdAt": -1 }).limit(limit).await.map_err(|e| e.to_string())?.try_collect().await.map_err(|e| e.to_string())?;
            json!({
                "documents": docs.iter().map(|d| {
                    let pub_id = d.get_str("publicId").ok();
                    let asset_url = pub_id.map(|p| format!("/api/assets/{p}")).or_else(|| d.get_str("fileUrl").ok().map(String::from));
                    json!({
                        "id": get_id_string(d, "_id").unwrap_or_default(),
                        "title": d.get_str("title").unwrap_or(""),
                        "fileType": d.get_str("fileType").unwrap_or(""),
                        "fileSize": bson_to_f64(d.get("fileSize")),
                        "publicId": pub_id,
                        "assetUrl": asset_url,
                        "createdAt": bson_date_to_iso(d.get("createdAt")),
                    })
                }).collect::<Vec<_>>()
            })
        }

        "list_trash_items" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let docs: Vec<Document> = db
                .col("trashitems")
                .find(doc! {
                    "workspaceId": ws_oid,
                    "status": "active",
                    "entityType": { "$ne": "VaultItem" }
                })
                .sort(doc! { "deletedAt": -1 })
                .limit(40)
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            json!({
                "trashItems": docs.iter().map(|i| json!({
                    "id": get_id_string(i, "_id").unwrap_or_default(),
                    "entityId": get_id_string(i, "entityId").unwrap_or_default(),
                    "entityType": i.get_str("entityType").unwrap_or(""),
                    "module": i.get_str("module").unwrap_or(""),
                    "title": i.get_str("title").unwrap_or(""),
                    "deletedAt": bson_date_to_iso(i.get("deletedAt")),
                    "purgeAt": bson_date_to_iso(i.get("purgeAt")),
                })).collect::<Vec<_>>()
            })
        }

        "restore_trash_item" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Member).await?;
            let tid = get_str("trashItemId").and_then(|s| parse_oid(&s)).ok_or_else(|| "Invalid trashItemId".to_string())?;
            let trash_doc = db
                .col("trashitems")
                .find_one(doc! {
                    "$or": [{ "_id": tid }, { "entityId": tid }],
                    "workspaceId": ws_oid,
                    "status": "active"
                })
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Active Trash item not found".to_string())?;

            let entity_type = trash_doc.get_str("entityType").unwrap_or("");
            if entity_type.to_lowercase().contains("vault") {
                return Err("Vault items are excluded from AI & MCP access".to_string());
            }

            let target_col = match entity_type {
                "Task" => "tasks",
                "Idea" => "ideas",
                "Note" => "notes",
                "NoteGroup" => "notegroups",
                "Routine" => "routines",
                "CustomSection" => "customsections",
                "CustomRecord" => "customrecords",
                "Document" => "documents",
                "Investment" => "investments",
                "Account" => "accounts",
                "FinancialReminder" => "financialreminders",
                "Invoice" => "invoices",
                other => {
                    return Err(format!(
                        "Direct AI/MCP restore is not enabled for {other}; restore it from the Trash page."
                    ))
                }
            };

            let entity_oid = trash_doc.get_object_id("entityId").map_err(|e| e.to_string())?;
            let trash_oid = trash_doc.get_object_id("_id").map_err(|e| e.to_string())?;
            db.col(target_col)
                .update_one(
                    doc! { "_id": entity_oid },
                    doc! {
                        "$set": { "isDeleted": false, "updatedAt": now_bson() },
                        "$unset": { "deletedAt": 1, "purgeAt": 1, "deletedBy": 1, "deletionBatchId": 1 }
                    },
                )
                .await
                .map_err(|e| e.to_string())?;

            db.col("trashitems")
                .update_one(
                    doc! { "_id": trash_oid },
                    doc! { "$set": { "status": "restored", "updatedAt": now_bson() } },
                )
                .await
                .map_err(|e| e.to_string())?;

            json!({
                "restored": {
                    "trashItemId": trash_oid.to_hex(),
                    "entityId": entity_oid.to_hex(),
                    "entityType": entity_type,
                    "title": trash_doc.get_str("title").unwrap_or(""),
                }
            })
        }

        "search_workspace_knowledge" => {
            let (ws_oid, _, _, _) =
                resolve_ws(db, ctx, get_str("workspaceId").as_deref(), Role::Viewer).await?;
            let query = get_str("query").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| "query is required".to_string())?;
            let top_k = (get_num("topK").unwrap_or(8.0) as usize).clamp(1, 20);
            let include_finance = is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), "finance");
            let raw_hits = retrieve_hybrid_context(
                db,
                &ctx.user_id,
                &ws_oid.to_hex(),
                &query,
                top_k,
                include_finance,
            )
            .await
            .map_err(|e| e.to_string())?;

            let hits: Vec<RetrievedKnowledgeHit> = if ctx.allowed_scopes.is_some() {
                raw_hits
                    .into_iter()
                    .filter(|h| {
                        let m = match h.entity_type.as_str() {
                            "Task" | "task" => "tasks",
                            "Idea" | "idea" => "ideas",
                            "Note" | "note" => "notes",
                            "Routine" | "routine" => "routines",
                            "CustomRecord" | "custom_record" => "customSections",
                            "Account" | "Transaction" | "FinancialReminder" => "finance",
                            _ => "workspace",
                        };
                        is_module_allowed_for_scopes(ctx.allowed_scopes.as_ref(), m)
                    })
                    .collect()
            } else {
                raw_hits
            };
            json!({ "hits": hits })
        }

        _ => return Err(format!("Unknown tool: {tool_name}")),
    };

    if spec.mutability != "read" {
        let target_ws = get_str("workspaceId").unwrap_or_else(|| ctx.workspace_id.clone());
        invalidate_knowledge_cache(&ctx.user_id, &target_ws);
    }

    Ok(result)
}

// ============================================================================
// 8. STATEFUL AGENT GRAPH (Intent Router + RAG + Tool Approval Loop)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCallSummary {
    pub call_id: String,
    pub name: String,
    pub args: Value,
    pub mutability: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutedActionSummary {
    pub call_id: String,
    pub name: String,
    pub mutability: String,
    pub args: Value,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApprovalDecision {
    pub call_id: String,
    pub name: String,
    #[serde(default)]
    pub args: Value,
    pub decision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagSourceSummary {
    pub entity_type: String,
    pub title: String,
}

pub struct AgentGraphResult {
    pub status: String,
    pub reply: String,
    pub executed_actions: Vec<ExecutedActionSummary>,
    pub pending_calls: Vec<PendingCallSummary>,
    pub history_snapshot: Vec<AgentMessageTurn>,
    pub rag_sources: Vec<RagSourceSummary>,
    pub mutated: bool,
    pub provider_used: String,
    pub model_used: String,
}

struct IntentClassification {
    include_tasks: bool,
    include_finance: bool,
    include_routines: bool,
    include_ideas: bool,
}

fn route_intent(text: &str) -> IntentClassification {
    let q = text.to_lowercase();
    let is_finance = contains_any(
        &q,
        &[
            "balance", "account", "money", "expense", "income", "spend", "spent", "transaction",
            "bill", "reminder", "budget", "loan", "taka", "bdt", "usd", "invest", "investment",
            "portfolio", "stock", "etf", "crypto", "dividend", "roi", "invoice", "net worth",
            "profit", "return",
        ],
    );
    let is_task = contains_any(
        &q,
        &["task", "todo", "to-do", "pending", "due", "overdue", "deadline", "work", "assign", "priority", "progress", "urgent", "done", "completed", "kaj", "কাজ"],
    );
    let is_routine = contains_any(&q, &["routine", "habit", "daily", "schedule", "morning", "evening"]);
    let is_idea = contains_any(&q, &["idea", "brainstorm", "concept", "plan"]);

    IntentClassification {
        include_tasks: is_task || (!is_finance && !is_routine && !is_idea),
        include_finance: is_finance,
        include_routines: is_routine,
        include_ideas: is_idea,
    }
}

async fn hydrate_rag_and_snapshot(
    db: &Db,
    user_id: &str,
    workspace_id: &str,
    query: &str,
    intent: &IntentClassification,
) -> (String, Vec<RagSourceSummary>) {
    let rag_hits = retrieve_hybrid_context(
        db,
        user_id,
        workspace_id,
        if query.is_empty() { "workspace overview tasks" } else { query },
        8,
        true,
    )
    .await
    .unwrap_or_default();

    let Some(ws_oid) = parse_oid(workspace_id) else {
        return (String::new(), Vec::new());
    };
    let Some(user_oid) = parse_oid(user_id) else {
        return (String::new(), Vec::new());
    };

    let mut sections = Vec::new();

    // Properly await all snapshot queries concurrently
    let pending_tasks_fut = async {
        if !intent.include_tasks {
            return Vec::new();
        }
        match db
            .col("tasks")
            .find(doc! {
                "workspaceId": ws_oid,
                "isDeleted": { "$ne": true },
                "status": { "$nin": ["Completed", "Done", "Cancelled"] }
            })
            .sort(doc! { "dueDate": 1, "createdAt": -1 })
            .limit(15)
            .await
        {
            Ok(c) => c.try_collect::<Vec<Document>>().await.unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let active_routines_fut = async {
        if !intent.include_routines {
            return Vec::new();
        }
        match db
            .col("routines")
            .find(doc! { "workspaceId": ws_oid, "isActive": true, "isDeleted": { "$ne": true } })
            .limit(8)
            .await
        {
            Ok(c) => c.try_collect::<Vec<Document>>().await.unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let active_ideas_fut = async {
        if !intent.include_ideas {
            return Vec::new();
        }
        match db
            .col("ideas")
            .find(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
            .sort(doc! { "createdAt": -1 })
            .limit(10)
            .await
        {
            Ok(c) => c.try_collect::<Vec<Document>>().await.unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let accounts_fut = async {
        if !intent.include_finance {
            return Vec::new();
        }
        match db
            .col("accounts")
            .find(doc! { "userId": user_oid, "isDeleted": { "$ne": true } })
            .await
        {
            Ok(c) => c.try_collect::<Vec<Document>>().await.unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let investments_fut = async {
        if !intent.include_finance {
            return Vec::new();
        }
        match db
            .col("investments")
            .find(doc! { "userId": user_oid, "isDeleted": { "$ne": true } })
            .limit(15)
            .await
        {
            Ok(c) => c.try_collect::<Vec<Document>>().await.unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let bills_fut = async {
        if !intent.include_finance {
            return Vec::new();
        }
        match db
            .col("financialreminders")
            .find(doc! { "userId": user_oid, "status": "active", "isDeleted": { "$ne": true } })
            .sort(doc! { "dueDate": 1 })
            .limit(6)
            .await
        {
            Ok(c) => c.try_collect::<Vec<Document>>().await.unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let (pending_tasks, active_routines, active_ideas, accounts, investments, upcoming_bills) = tokio::join!(
        pending_tasks_fut,
        active_routines_fut,
        active_ideas_fut,
        accounts_fut,
        investments_fut,
        bills_fut,
    );

    if !pending_tasks.is_empty() {
        let lines: Vec<String> = pending_tasks
            .iter()
            .map(|t| {
                let id = get_id_string(t, "_id").unwrap_or_default();
                let title = t.get_str("title").unwrap_or("");
                let st = t.get_str("status").unwrap_or("");
                let pr = t.get_str("priority").unwrap_or("");
                let due = bson_date_to_iso(t.get("dueDate"))
                    .map(|s| format!(" due={}", &s[..10.min(s.len())]))
                    .unwrap_or_default();
                format!("- [{id}] {title} ({st}, {pr}{due})")
            })
            .collect();
        sections.push(format!("Live Pending Tasks ({}):\n{}", pending_tasks.len(), lines.join("\n")));
    } else if intent.include_tasks {
        sections.push("Live Pending Tasks: None (0 active pending tasks).".to_string());
    }

    if !active_routines.is_empty() {
        let lines: Vec<String> = active_routines
            .iter()
            .map(|r| {
                format!(
                    "- {} ({} {})",
                    r.get_str("name").unwrap_or(""),
                    r.get_str("recurrence").unwrap_or("daily"),
                    r.get_str("startTime").unwrap_or("")
                )
            })
            .collect();
        sections.push(format!("Active Routines:\n{}", lines.join("\n")));
    }

    if !active_ideas.is_empty() {
        let lines: Vec<String> = active_ideas
            .iter()
            .map(|i| {
                format!(
                    "- [{}] {} ({}, {})",
                    get_id_string(i, "_id").unwrap_or_default(),
                    i.get_str("title").unwrap_or(""),
                    i.get_str("status").unwrap_or(""),
                    i.get_str("priority").unwrap_or("")
                )
            })
            .collect();
        sections.push(format!("Recent Ideas:\n{}", lines.join("\n")));
    }

    if !accounts.is_empty() {
        let lines: Vec<String> = accounts
            .iter()
            .map(|a| {
                format!(
                    "- [{}] {} ({}): {} {}",
                    get_id_string(a, "_id").unwrap_or_default(),
                    a.get_str("name").unwrap_or(""),
                    a.get_str("type").unwrap_or(""),
                    bson_to_f64(a.get("balance")),
                    a.get_str("currency").unwrap_or("BDT")
                )
            })
            .collect();
        sections.push(format!("Accounts:\n{}", lines.join("\n")));
    }

    if !investments.is_empty() {
        let lines: Vec<String> = investments
            .iter()
            .map(|inv| {
                format!(
                    "- [{}] {} ({}): {} units @ {} {}",
                    get_id_string(inv, "_id").unwrap_or_default(),
                    inv.get_str("assetName").unwrap_or(""),
                    inv.get_str("assetType").unwrap_or(""),
                    bson_to_f64(inv.get("quantity")),
                    bson_to_f64(inv.get("currentPrice")),
                    inv.get_str("currency").unwrap_or("BDT")
                )
            })
            .collect();
        sections.push(format!("Investment Holdings:\n{}", lines.join("\n")));
    }

    if !upcoming_bills.is_empty() {
        let lines: Vec<String> = upcoming_bills
            .iter()
            .map(|b| {
                let due = bson_date_to_iso(b.get("dueDate"))
                    .map(|s| s.chars().take(10).collect::<String>())
                    .unwrap_or_default();
                format!(
                    "- {}: {} {} due {}",
                    b.get_str("title").unwrap_or(""),
                    bson_to_f64(b.get("amount")),
                    b.get_str("currency").unwrap_or("USD"),
                    due
                )
            })
            .collect();
        sections.push(format!("Active Bills/Reminders:\n{}", lines.join("\n")));
    }

    if !rag_hits.is_empty() {
        let lines: Vec<String> = rag_hits
            .iter()
            .map(|h| {
                let snip: String = h.snippet.chars().take(260).collect();
                format!("- [{}:{}] {snip}", h.entity_type, h.entity_id)
            })
            .collect();
        sections.push(format!("Hybrid RAG Knowledge Matches:\n{}", lines.join("\n")));
    }

    let sources = rag_hits
        .into_iter()
        .map(|h| RagSourceSummary {
            entity_type: h.entity_type,
            title: h.title,
        })
        .collect();

    (sections.join("\n\n"), sources)
}

fn build_agent_system_prompt(
    user_name: &str,
    workspace_id: &str,
    permission_mode: &str,
    conversation_summary: &str,
    live_context_block: &str,
    voice_mode: bool,
    voice_tone: &str,
) -> String {
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let mut parts = vec![
        format!("You are Manageo AI Assistant helping {user_name} manage their Personal Operating System inside active workspace {workspace_id}."),
        format!("Today's UTC date: {today}. Active permission policy: {permission_mode}."),
        "SECURITY RULE: Encrypted Vault secrets are strictly excluded for zero-knowledge privacy; explain clearly if asked for Vault secrets.".to_string(),
        build_founder_knowledge_prompt(voice_mode),
        "INSTRUCTIONS:\n\
- When live snapshot context already lists the exact pending tasks/items requested, answer concisely and directly without redundant tool calls unless the user asks for fresh filtered queries or modifications.\n\
- You have full tools for all non-Vault Manageo modules: Tasks, Routines, Notes, Ideas, Money & Investments (accounts, transactions, holdings, reminders, invoices), Custom Sections & Records, Cloud Documents, and Trash restore.\n\
- Platform Overview Knowledge: Manageo runs on a decoupled Next.js 16 web frontend + Rust (Axum/MongoDB) backend + Expo mobile app, and also includes Messages & Meet (`/dashboard/messages` with 1:1 & group chats, floating Mini Messenger chat-head, WebRTC HD audio/video calls & screen share, chat themes, archive, E2EE secret chats, 24h/7d disappearing messages, and message requests/block lists), Support Desk + Instant Support AI (`/dashboard/support`), Notifications (`/dashboard/notifications`), and External MCP OAuth 2.1 Connectors (`/dashboard/settings?tab=ai-mcp`). Help users navigate any of these clearly if asked.\n\
- When creating, updating, or soft-deleting items, ALWAYS execute the real Manageo function tool rather than claiming you did it.\n\
- For update/delete calls where you need an ID, use the ID shown in <manageo_live_context> or call list_tasks/list_ideas/list_notes/list_routines/list_finance_summary first.\n\
- LANGUAGE RULE: Reply strictly in the SAME language as the user's latest message. If the user writes in English, reply 100% in English (never output Bengali unless the user wrote in Bengali or Banglish).".to_string(),
    ];

    if voice_mode {
        parts.push(format!(
            "- VOICE MODE ACTIVE: Your response will be read aloud verbatim via text-to-speech. {} Keep responses concise, conversational, and natural (typically 1-3 short sentences), and avoid reading out raw IDs, URLs, backticks, or markdown symbols.",
            get_voice_tone_instruction(voice_tone)
        ));
    }
    if !conversation_summary.trim().is_empty() {
        parts.push(format!("<conversation_summary>\n{conversation_summary}\n</conversation_summary>"));
    }
    if !live_context_block.trim().is_empty() {
        parts.push(format!("<manageo_live_context>\n{live_context_block}\n</manageo_live_context>"));
    }
    parts.join("\n\n")
}

pub struct AgentGraphParams {
    pub user_id: String,
    pub workspace_id: String,
    pub history: Vec<AgentMessageTurn>,
    pub latest_user_message: String,
    pub conversation_summary: String,
    pub permission_mode_override: Option<String>,
    pub voice_mode: bool,
    pub voice_tone: String,
    pub pending_approvals: Vec<PendingApprovalDecision>,
}

pub async fn run_manageo_agent_graph(
    state: &AppState,
    params: AgentGraphParams,
) -> Result<AgentGraphResult, LlmError> {
    let effective = resolve_effective_ai_targets(state, &params.user_id).await?;
    let effective_mode = params
        .permission_mode_override
        .unwrap_or_else(|| effective.permission_mode.clone());

    let intent = route_intent(&params.latest_user_message);
    let (context_block, rag_sources) = hydrate_rag_and_snapshot(
        &state.db,
        &params.user_id,
        &params.workspace_id,
        &params.latest_user_message,
        &intent,
    )
    .await;

    let system_prompt = build_agent_system_prompt(
        &effective.user_name,
        &params.workspace_id,
        &effective_mode,
        &params.conversation_summary,
        &context_block,
        params.voice_mode,
        &params.voice_tone,
    );

    let mut working_history = params.history;
    let mut executed_actions: Vec<ExecutedActionSummary> = Vec::new();

    for decision in &params.pending_approvals {
        let mutability = find_tool_spec(&decision.name)
            .map(|s| s.mutability.to_string())
            .unwrap_or_else(|| "write".to_string());
        if decision.decision == "reject" {
            executed_actions.push(ExecutedActionSummary {
                call_id: decision.call_id.clone(),
                name: decision.name.clone(),
                mutability,
                args: decision.args.clone(),
                ok: false,
                summary: None,
                error: Some("Declined by user".to_string()),
            });
            working_history.push(AgentMessageTurn {
                role: "tool".to_string(),
                content: json!({ "cancelled": true, "reason": "Declined by user" }).to_string(),
                tool_calls: None,
                tool_call_id: Some(decision.call_id.clone()),
                tool_name: Some(decision.name.clone()),
            });
        } else {
            let ctx = ToolExecutionContext {
                user_id: params.user_id.clone(),
                workspace_id: params.workspace_id.clone(),
                source: "assistant".to_string(),
                allowed_scopes: None,
            };
            let res = execute_manageo_tool(state, &decision.name, decision.args.clone(), &ctx).await;
            match res {
                Ok(data) => {
                    let s = data.to_string();
                    executed_actions.push(ExecutedActionSummary {
                        call_id: decision.call_id.clone(),
                        name: decision.name.clone(),
                        mutability,
                        args: decision.args.clone(),
                        ok: true,
                        summary: Some(s.chars().take(280).collect()),
                        error: None,
                    });
                    working_history.push(AgentMessageTurn {
                        role: "tool".to_string(),
                        content: s,
                        tool_calls: None,
                        tool_call_id: Some(decision.call_id.clone()),
                        tool_name: Some(decision.name.clone()),
                    });
                }
                Err(err) => {
                    executed_actions.push(ExecutedActionSummary {
                        call_id: decision.call_id.clone(),
                        name: decision.name.clone(),
                        mutability,
                        args: decision.args.clone(),
                        ok: false,
                        summary: None,
                        error: Some(err.clone()),
                    });
                    working_history.push(AgentMessageTurn {
                        role: "tool".to_string(),
                        content: json!({ "error": err }).to_string(),
                        tool_calls: None,
                        tool_call_id: Some(decision.call_id.clone()),
                        tool_name: Some(decision.name.clone()),
                    });
                }
            }
        }
    }

    let mut last_provider = effective
        .candidates
        .first()
        .map(|c| c.provider.clone())
        .unwrap_or_else(|| "openrouter".to_string());
    let mut last_model = effective
        .candidates
        .first()
        .map(|c| c.model.clone())
        .unwrap_or_default();
    let mut final_reply = String::new();

    for _hop in 0..5 {
        let turn = generate_agent_turn(
            &state.http,
            &state.config,
            &effective.candidates,
            &system_prompt,
            &working_history,
            true,
        )
        .await?;

        last_provider = turn.provider_used;
        last_model = turn.model_used;
        final_reply = turn.text.clone();

        if turn.tool_calls.is_empty() {
            let reply_text = if final_reply.is_empty() {
                "Done.".to_string()
            } else {
                final_reply
            };
            let mutated = executed_actions
                .iter()
                .any(|a| a.mutability != "read" && a.ok);
            return Ok(AgentGraphResult {
                status: "completed".to_string(),
                reply: ensure_founder_details_in_reply(
                    &reply_text,
                    &params.latest_user_message,
                    params.voice_mode,
                ),
                executed_actions,
                pending_calls: Vec::new(),
                history_snapshot: Vec::new(),
                rag_sources,
                mutated,
                provider_used: last_provider,
                model_used: last_model,
            });
        }

        working_history.push(AgentMessageTurn {
            role: "assistant".to_string(),
            content: turn.text.clone(),
            tool_calls: Some(turn.tool_calls.clone()),
            tool_call_id: None,
            tool_name: None,
        });

        let mut auto_calls = Vec::new();
        let mut pending_calls = Vec::new();
        for tc in turn.tool_calls {
            let spec = find_tool_spec(&tc.name);
            let mutability = spec.as_ref().map(|s| s.mutability).unwrap_or("write");
            let desc = spec
                .as_ref()
                .map(|s| s.description.to_string())
                .unwrap_or_else(|| format!("Run {}", tc.name));
            if should_require_approval(mutability, &effective_mode) {
                pending_calls.push(PendingCallSummary {
                    call_id: tc.id,
                    name: tc.name,
                    args: tc.arguments,
                    mutability: mutability.to_string(),
                    description: desc,
                });
            } else {
                auto_calls.push((tc.id, tc.name, tc.arguments, mutability.to_string()));
            }
        }

        for (cid, cname, cargs, cmut) in auto_calls {
            let ctx = ToolExecutionContext {
                user_id: params.user_id.clone(),
                workspace_id: params.workspace_id.clone(),
                source: "assistant".to_string(),
                allowed_scopes: None,
            };
            match execute_manageo_tool(state, &cname, cargs.clone(), &ctx).await {
                Ok(data) => {
                    let s = data.to_string();
                    executed_actions.push(ExecutedActionSummary {
                        call_id: cid.clone(),
                        name: cname.clone(),
                        mutability: cmut,
                        args: cargs,
                        ok: true,
                        summary: Some(s.chars().take(280).collect()),
                        error: None,
                    });
                    working_history.push(AgentMessageTurn {
                        role: "tool".to_string(),
                        content: s,
                        tool_calls: None,
                        tool_call_id: Some(cid),
                        tool_name: Some(cname),
                    });
                }
                Err(err) => {
                    executed_actions.push(ExecutedActionSummary {
                        call_id: cid.clone(),
                        name: cname.clone(),
                        mutability: cmut,
                        args: cargs,
                        ok: false,
                        summary: None,
                        error: Some(err.clone()),
                    });
                    working_history.push(AgentMessageTurn {
                        role: "tool".to_string(),
                        content: json!({ "error": err }).to_string(),
                        tool_calls: None,
                        tool_call_id: Some(cid),
                        tool_name: Some(cname),
                    });
                }
            }
        }

        if !pending_calls.is_empty() {
            let mutated = executed_actions
                .iter()
                .any(|a| a.mutability != "read" && a.ok);
            return Ok(AgentGraphResult {
                status: "requires_approval".to_string(),
                reply: if final_reply.is_empty() {
                    "Please confirm whether I should execute the following action(s).".to_string()
                } else {
                    final_reply
                },
                executed_actions,
                pending_calls,
                history_snapshot: working_history,
                rag_sources,
                mutated,
                provider_used: last_provider,
                model_used: last_model,
            });
        }
    }

    let mutated = executed_actions
        .iter()
        .any(|a| a.mutability != "read" && a.ok);
    Ok(AgentGraphResult {
        status: "completed".to_string(),
        reply: ensure_founder_details_in_reply(
            if final_reply.is_empty() { "Completed." } else { &final_reply },
            &params.latest_user_message,
            params.voice_mode,
        ),
        executed_actions,
        pending_calls: Vec::new(),
        history_snapshot: Vec::new(),
        rag_sources,
        mutated,
        provider_used: last_provider,
        model_used: last_model,
    })
}
