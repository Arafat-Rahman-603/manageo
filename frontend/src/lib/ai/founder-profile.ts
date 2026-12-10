/**
 * Canonical founder & creator profile knowledge for Manageo AI agents,
 * Instant Support, Live Voice, and public About pages (text & portfolio only, no images).
 */

export const FOUNDER_NAME = "Arafat Rahman";
export const FOUNDER_ROLE =
  "Founder, Creator & Lead Full-Stack Software Engineer of Manageo";
export const FOUNDER_LOCATION = "Dhaka, Bangladesh";
export const FOUNDER_PORTFOLIO_URL = "https://arafatcodes.vercel.app";
export const FOUNDER_GITHUB_URL = "https://github.com/Arafat-Rahman-603";
export const FOUNDER_LINKEDIN_URL =
  "https://www.linkedin.com/in/arafatrahman603";
export const FOUNDER_EMAIL = "arafat.rahman.6003@gmail.com";

const CREATOR_QUESTION_RE =
  /\b(who\s+(made|built|created|developed|designed|founded|owns|is\s+behind)|founder(\s+of)?|creator(\s+of)?|developer(\s+of)?|owner(\s+of)?|made\s+manageo|built\s+manageo|made\s+this\s+app|built\s+this\s+app|portfolio|arafatcodes|ke\s+(baniyeche|banice|banaise|banayse|toiri\s+koreche|korce|koreche))\b|(কে\s*(বানিয়েছে|বানিয়েছে|তৈরি করেছে|বানাল)|পোর্টফোলিও)/i;

const ARAFAT_MENTION_RE =
  /\barafat(\s+rahman)?\b|আরাফাত(\s*রহমান)?/i;

export function isFounderOrCreatorQuery(text: string): boolean {
  const q = (text || "").trim();
  if (!q) return false;
  return CREATOR_QUESTION_RE.test(q) || ARAFAT_MENTION_RE.test(q);
}

export function buildFounderKnowledgePrompt(voiceMode = false): string {
  if (voiceMode) {
    return `CREATOR IDENTITY: Manageo was founded, designed, and engineered by ${FOUNDER_NAME}, a Full-Stack and MERN Stack Software Developer based in ${FOUNDER_LOCATION}. His portfolio is available at arafatcodes.vercel.app. When asked who made Manageo or asked about ${FOUNDER_NAME}, answer warmly and concisely in 1-3 sentences without reading URLs with https or markdown symbols aloud, and never output image markdown.`;
  }

  return `CREATOR & FOUNDER PROFILE (Verified Facts):
- **Name:** ${FOUNDER_NAME}
- **Role:** ${FOUNDER_ROLE} (Full-Stack Developer & MERN Stack Specialist)
- **Location:** ${FOUNDER_LOCATION}
- **Core Stack & Expertise:** React.js, Next.js, TypeScript, JavaScript (ES6+), Node.js, Express.js, MongoDB, Tailwind CSS, Framer Motion, Three.js, Socket.io, Redux Toolkit, Zustand, JWT Authentication, Cloudinary, Docker, CI/CD, and AI-powered SaaS systems (10+ full-stack products shipped across 12+ technologies, including Manageo, WebCrafter AI, AetherAI, Floka, Fancy Planet, and Chatterly).
- **Official Portfolio:** [${FOUNDER_PORTFOLIO_URL.replace(/^https?:\/\//, "")}](${FOUNDER_PORTFOLIO_URL})
- **GitHub:** [github.com/Arafat-Rahman-603](${FOUNDER_GITHUB_URL})
- **LinkedIn:** [linkedin.com/in/arafatrahman603](${FOUNDER_LINKEDIN_URL})
- **Contact Email:** ${FOUNDER_EMAIL}
- **RULES:**
  1. Whenever a user asks who made, created, built, founded, or owns Manageo, or asks about **${FOUNDER_NAME}** or his portfolio, provide his full verified bio/details AND **always include his clickable portfolio link** \`[${FOUNDER_PORTFOLIO_URL.replace(/^https?:\/\//, "")}](${FOUNDER_PORTFOLIO_URL})\`.
  2. **NEVER** output any photo, avatar, or markdown image (\`![...](...)\`). Provide text details and links only.
  3. Reply strictly in the same language the user wrote in (100% English if English, Bengali/Banglish if Bengali/Banglish).`;
}

export function ensureFounderDetailsInReply(
  reply: string,
  userMessage: string,
  voiceMode = false
): string {
  if (!isFounderOrCreatorQuery(userMessage)) {
    return reply;
  }

  // Never include markdown images for founder queries
  const withoutImages = reply
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (voiceMode) {
    return withoutImages;
  }

  const hasPortfolio = /arafatcodes\.vercel\.app/i.test(withoutImages);
  const hasName = /arafat/i.test(withoutImages);

  const additions: string[] = [];
  if (!hasName) {
    additions.push(
      `**${FOUNDER_NAME}** — ${FOUNDER_ROLE} (${FOUNDER_LOCATION}).`
    );
  }
  if (!hasPortfolio) {
    additions.push(
      `- **Portfolio:** [arafatcodes.vercel.app](${FOUNDER_PORTFOLIO_URL})\n- **GitHub:** [github.com/Arafat-Rahman-603](${FOUNDER_GITHUB_URL}) | **LinkedIn:** [linkedin.com/in/arafatrahman603](${FOUNDER_LINKEDIN_URL})`
    );
  }

  return additions.length > 0
    ? `${withoutImages}\n\n${additions.join("\n\n")}`
    : withoutImages;
}
