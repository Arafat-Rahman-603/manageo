"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock, Search, X } from "lucide-react";

export interface EmojiEntry {
  emoji: string;
  keywords: string;
}

export interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  items: EmojiEntry[];
}

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: "smileys",
    label: "Smileys",
    icon: "😀",
    items: [
      { emoji: "😀", keywords: "grin smile happy hasi" },
      { emoji: "😃", keywords: "smile happy joy" },
      { emoji: "😄", keywords: "laugh happy grin" },
      { emoji: "😁", keywords: "grin teeth happy" },
      { emoji: "😆", keywords: "laugh haha lol" },
      { emoji: "😅", keywords: "sweat nervous haha" },
      { emoji: "🤣", keywords: "rofl lol haha funny" },
      { emoji: "😂", keywords: "joy tears laugh lol haha" },
      { emoji: "🙂", keywords: "smile slight ok" },
      { emoji: "😉", keywords: "wink" },
      { emoji: "😊", keywords: "blush warm smile" },
      { emoji: "😇", keywords: "angel innocent" },
      { emoji: "🥰", keywords: "love hearts adore" },
      { emoji: "😍", keywords: "heart eyes love" },
      { emoji: "🤩", keywords: "star struck wow amazing" },
      { emoji: "😘", keywords: "kiss love" },
      { emoji: "😋", keywords: "yum tasty food" },
      { emoji: "😛", keywords: "tongue playful" },
      { emoji: "😜", keywords: "wink tongue crazy" },
      { emoji: "🤪", keywords: "zany crazy fun" },
      { emoji: "🤗", keywords: "hug warm" },
      { emoji: "🤭", keywords: "giggle oops" },
      { emoji: "🤫", keywords: "shh quiet secret" },
      { emoji: "🤔", keywords: "think hmm idea" },
      { emoji: "🤐", keywords: "zipper mouth secret" },
      { emoji: "🤨", keywords: "raised eyebrow sus" },
      { emoji: "😐", keywords: "neutral meh" },
      { emoji: "😑", keywords: "expressionless" },
      { emoji: "😶", keywords: "speechless" },
      { emoji: "😏", keywords: "smirk" },
      { emoji: "😒", keywords: "unamused annoyed" },
      { emoji: "🙄", keywords: "eyeroll whatever" },
      { emoji: "😬", keywords: "grimace awkward" },
      { emoji: "😌", keywords: "relieved calm" },
      { emoji: "😔", keywords: "pensive sad" },
      { emoji: "😴", keywords: "sleep tired zzz" },
      { emoji: "😷", keywords: "mask sick" },
      { emoji: "🤒", keywords: "fever sick" },
      { emoji: "🤕", keywords: "hurt bandage" },
      { emoji: "🤧", keywords: "sneeze" },
      { emoji: "🥵", keywords: "hot heat" },
      { emoji: "🥶", keywords: "cold freeze" },
      { emoji: "😵", keywords: "dizzy" },
      { emoji: "🤯", keywords: "mind blown shocked wow" },
      { emoji: "🥳", keywords: "party celebrate birthday" },
      { emoji: "💀", keywords: "skull dead dying funny" },
      { emoji: "😎", keywords: "cool sunglasses boss" },
      { emoji: "🤓", keywords: "nerd smart geek" },
      { emoji: "🧐", keywords: "monocle inspect" },
      { emoji: "😕", keywords: "confused" },
      { emoji: "😟", keywords: "worried" },
      { emoji: "😮", keywords: "surprised oh" },
      { emoji: "😲", keywords: "astonished shock" },
      { emoji: "😳", keywords: "flushed shy" },
      { emoji: "🥺", keywords: "pleading please cute" },
      { emoji: "😢", keywords: "cry sad tear" },
      { emoji: "😭", keywords: "sob cry hard sad" },
      { emoji: "😱", keywords: "scream shock omg" },
      { emoji: "😤", keywords: "triumph huff angry" },
      { emoji: "😡", keywords: "angry mad rage rag" },
      { emoji: "🤬", keywords: "swear furious" },
      { emoji: "🥱", keywords: "yawn sleepy" },
    ],
  },
  {
    id: "gestures",
    label: "Hands",
    icon: "👍",
    items: [
      { emoji: "👍", keywords: "thumbs up ok good like yes" },
      { emoji: "👎", keywords: "thumbs down bad no" },
      { emoji: "👌", keywords: "ok perfect nice" },
      { emoji: "🤌", keywords: "pinch chef kiss" },
      { emoji: "✌️", keywords: "peace victory two" },
      { emoji: "🤞", keywords: "crossed fingers luck" },
      { emoji: "🤟", keywords: "love you rock" },
      { emoji: "🤘", keywords: "rock on metal" },
      { emoji: "🤙", keywords: "call me shaka" },
      { emoji: "👋", keywords: "wave hi hello salam bye" },
      { emoji: "🤚", keywords: "stop hand" },
      { emoji: "🖐️", keywords: "high five hand" },
      { emoji: "👏", keywords: "clap applause congrats" },
      { emoji: "🙌", keywords: "praise hooray celebrate" },
      { emoji: "🫶", keywords: "heart hands love" },
      { emoji: "🤝", keywords: "handshake deal agree" },
      { emoji: "🙏", keywords: "pray please thanks namaste dua" },
      { emoji: "💪", keywords: "muscle strong power gym" },
      { emoji: "🫡", keywords: "salute sir respect" },
      { emoji: "✍️", keywords: "write note sign" },
      { emoji: "👀", keywords: "eyes look watch" },
      { emoji: "🧠", keywords: "brain smart idea" },
    ],
  },
  {
    id: "hearts",
    label: "Love",
    icon: "❤️",
    items: [
      { emoji: "❤️", keywords: "red heart love bhalobasha" },
      { emoji: "🧡", keywords: "orange heart" },
      { emoji: "💛", keywords: "yellow heart gold" },
      { emoji: "💚", keywords: "green heart" },
      { emoji: "💙", keywords: "blue heart" },
      { emoji: "💜", keywords: "purple heart" },
      { emoji: "🖤", keywords: "black heart" },
      { emoji: "🤍", keywords: "white heart pure" },
      { emoji: "🩷", keywords: "pink heart cute" },
      { emoji: "💔", keywords: "broken heart sad" },
      { emoji: "💖", keywords: "sparkle heart love" },
      { emoji: "💗", keywords: "growing heart" },
      { emoji: "💓", keywords: "beating heart" },
      { emoji: "💞", keywords: "revolving hearts" },
      { emoji: "💕", keywords: "two hearts" },
      { emoji: "💯", keywords: "100 percent perfect score" },
      { emoji: "💢", keywords: "anger" },
      { emoji: "💥", keywords: "boom crash" },
      { emoji: "💫", keywords: "dizzy star" },
      { emoji: "🔥", keywords: "fire lit hot awesome agun" },
      { emoji: "⚡", keywords: "lightning fast zap" },
      { emoji: "✨", keywords: "shine magic stars" },
    ],
  },
  {
    id: "celebrate",
    label: "Celebrate",
    icon: "🎉",
    items: [
      { emoji: "🎉", keywords: "party confetti celebrate congrats" },
      { emoji: "🎊", keywords: "confetti ball" },
      { emoji: "🎈", keywords: "balloon birthday" },
      { emoji: "🎁", keywords: "gift present box" },
      { emoji: "🎂", keywords: "cake birthday" },
      { emoji: "🏆", keywords: "trophy win champion" },
      { emoji: "🥇", keywords: "gold medal first win" },
      { emoji: "🚀", keywords: "rocket launch ship deploy" },
      { emoji: "🌟", keywords: "glowing star favorite" },
      { emoji: "🌈", keywords: "rainbow colors" },
      { emoji: "☀️", keywords: "sun morning good" },
      { emoji: "🌙", keywords: "moon night eid goodnight" },
      { emoji: "🌸", keywords: "flower blossom" },
      { emoji: "🌹", keywords: "rose flower love" },
    ],
  },
  {
    id: "work",
    label: "Work",
    icon: "💻",
    items: [
      { emoji: "💻", keywords: "laptop code dev work" },
      { emoji: "📱", keywords: "phone mobile call" },
      { emoji: "📞", keywords: "telephone call ring" },
      { emoji: "🎥", keywords: "video camera meet" },
      { emoji: "📌", keywords: "pin important" },
      { emoji: "📎", keywords: "paperclip attach" },
      { emoji: "📝", keywords: "memo note write" },
      { emoji: "📅", keywords: "calendar date schedule" },
      { emoji: "⏰", keywords: "alarm reminder clock time" },
      { emoji: "💰", keywords: "money cash bag taka" },
      { emoji: "📈", keywords: "chart growth profit" },
      { emoji: "🔒", keywords: "lock secure privacy e2ee" },
      { emoji: "🔑", keywords: "key password unlock" },
      { emoji: "🛠️", keywords: "tools fix build" },
    ],
  },
  {
    id: "food",
    label: "Food",
    icon: "☕",
    items: [
      { emoji: "☕", keywords: "coffee tea cha" },
      { emoji: "🍵", keywords: "green tea cha" },
      { emoji: "🍕", keywords: "pizza food" },
      { emoji: "🍔", keywords: "burger food" },
      { emoji: "🍟", keywords: "fries snack" },
      { emoji: "🍗", keywords: "chicken food" },
      { emoji: "🍛", keywords: "curry rice biryani" },
      { emoji: "🍜", keywords: "noodles ramen" },
      { emoji: "🍰", keywords: "cake dessert sweet" },
      { emoji: "🍫", keywords: "chocolate sweet" },
      { emoji: "🥤", keywords: "drink juice" },
      { emoji: "💧", keywords: "water drop" },
    ],
  },
  {
    id: "symbols",
    label: "Symbols",
    icon: "✅",
    items: [
      { emoji: "✅", keywords: "check done ok yes" },
      { emoji: "❌", keywords: "cross no wrong cancel" },
      { emoji: "⚠️", keywords: "warning alert" },
      { emoji: "❓", keywords: "question ask" },
      { emoji: "❗", keywords: "exclamation urgent" },
      { emoji: "🔔", keywords: "bell notification alert" },
      { emoji: "🔕", keywords: "mute silent bell" },
      { emoji: "💬", keywords: "chat bubble message" },
      { emoji: "🎵", keywords: "music note ringtone" },
      { emoji: "🟢", keywords: "green online dot" },
      { emoji: "🔴", keywords: "red dot live" },
      { emoji: "➡️", keywords: "arrow right next" },
    ],
  },
];

export const ALL_EMOJI_ENTRIES: EmojiEntry[] = EMOJI_CATEGORIES.flatMap((c) => c.items);

export function searchEmojiCatalog(query: string): EmojiEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return ALL_EMOJI_ENTRIES;
  const tokens = q.split(/\s+/).filter(Boolean);
  return ALL_EMOJI_ENTRIES.filter((item) => {
    if (item.emoji === q) return true;
    const kw = item.keywords.toLowerCase();
    return tokens.every((t) => kw.includes(t));
  });
}

const RECENT_EMOJIS_KEY = "manageo_recent_emojis";
const DEFAULT_RECENT = ["👍", "❤️", "😂", "🔥", "🎉", "🙏", "😍", "🚀", "👏", "✅", "😊", "💯"];

export function EmojiPickerPopover({
  onSelect,
  onClose,
  align = "left",
  position = "top",
  anchorRef,
}: {
  onSelect: (emoji: string) => void;
  onClose: () => void;
  align?: "left" | "right";
  position?: "top" | "bottom";
  anchorRef?: React.RefObject<HTMLElement | null>;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("recent");
  const [recentEmojis, setRecentEmojis] = useState<string[]>(DEFAULT_RECENT);
  const [portalCoords, setPortalCoords] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const [portalTargetEl, setPortalTargetEl] = useState<Element | null>(null);

  useEffect(() => {
    if (!anchorRef || typeof document === "undefined") return;
    const t = window.setTimeout(() => {
      setPortalTargetEl(anchorRef.current?.closest("dialog[open]") ?? document.body);
    }, 0);
    return () => window.clearTimeout(t);
  }, [anchorRef]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(RECENT_EMOJIS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const clean = parsed.filter((x): x is string => typeof x === "string").slice(0, 24);
          if (clean.length > 0) {
            const timer = window.setTimeout(() => setRecentEmojis(clean), 0);
            return () => window.clearTimeout(timer);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const updatePortalPosition = useCallback(() => {
    if (typeof window === "undefined" || !anchorRef?.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const isMobile = window.innerWidth < 768;
    const topSafe = isMobile ? 64 : 12;
    const bottomSafe = isMobile ? 76 : 12;
    const width = Math.min(window.innerWidth - 24, 336);
    const estHeight = 336;
    const gap = 8;

    let top: number;
    if (position === "top") {
      const candidateTop = rect.top - estHeight - gap;
      top =
        candidateTop >= topSafe
          ? candidateTop
          : Math.min(vh - estHeight - bottomSafe, rect.bottom + gap);
    } else {
      const candidateBottom = rect.bottom + gap;
      top =
        candidateBottom + estHeight <= vh - bottomSafe
          ? candidateBottom
          : Math.max(topSafe, rect.top - estHeight - gap);
    }
    top = Math.max(topSafe, Math.min(vh - estHeight - bottomSafe, top));

    const preferredLeft = align === "right" ? rect.right - width : rect.left;
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, preferredLeft));
    setPortalCoords({ top, left, width });
  }, [align, anchorRef, position]);

  useEffect(() => {
    if (!anchorRef) return;
    const initTimer = window.setTimeout(() => updatePortalPosition(), 0);
    const vv = window.visualViewport;
    window.addEventListener("resize", updatePortalPosition);
    window.addEventListener("scroll", updatePortalPosition, true);
    vv?.addEventListener("resize", updatePortalPosition);
    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener("resize", updatePortalPosition);
      window.removeEventListener("scroll", updatePortalPosition, true);
      vv?.removeEventListener("resize", updatePortalPosition);
    };
  }, [anchorRef, updatePortalPosition]);

  useEffect(() => {
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node;
      if (anchorRef?.current && anchorRef.current.contains(target)) {
        return;
      }
      if (rootRef.current && !rootRef.current.contains(target)) {
        onClose();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [anchorRef, onClose]);

  const activeCategoryLabel = useMemo(() => {
    if (query.trim()) return "Search Results";
    if (activeCategory === "recent") return "Frequently Used";
    return (
      EMOJI_CATEGORIES.find((c) => c.id === activeCategory)?.label || "Emojis"
    );
  }, [query, activeCategory]);

  const displayedEmojis = useMemo(() => {
    if (query.trim()) {
      return searchEmojiCatalog(query).map((e) => e.emoji);
    }
    if (activeCategory === "recent") {
      return recentEmojis;
    }
    return (
      EMOJI_CATEGORIES.find((c) => c.id === activeCategory)?.items.map((e) => e.emoji) ||
      []
    );
  }, [query, activeCategory, recentEmojis]);

  const handlePick = (emoji: string) => {
    setRecentEmojis((prev) => {
      const next = [emoji, ...prev.filter((x) => x !== emoji)].slice(0, 24);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
        } catch {
          // Ignore quota errors
        }
      }
      return next;
    });
    onSelect(emoji);
  };

  const usePortal = portalCoords !== null && typeof document !== "undefined";

  const pickerNode = (
    <div
      ref={rootRef}
      translate="no"
      onClick={(ev) => ev.stopPropagation()}
      role="dialog"
      aria-label="Emoji picker"
      style={
        usePortal && portalCoords
          ? {
              position: "fixed",
              top: portalCoords.top,
              left: portalCoords.left,
              width: portalCoords.width,
              zIndex: 120,
            }
          : undefined
      }
      className={
        usePortal
          ? "notranslate overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-high text-on-surface shadow-2xl backdrop-blur-xl"
          : `notranslate absolute z-50 w-[min(90vw,324px)] overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-high text-on-surface shadow-2xl ${
              position === "top" ? "bottom-12" : "top-11"
            } ${align === "right" ? "right-0" : "left-0"}`
      }
    >
      {/* Top Search Bar */}
      <div className="flex items-center gap-1.5 border-b border-outline-variant/40 bg-surface-container px-2.5 py-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
          <input
            type="search"
            autoFocus={typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: fine)")?.matches)}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search emojis..."
            className="w-full rounded-xl border border-outline-variant/50 bg-surface-container-high py-1.5 pl-8 pr-2 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close emoji picker"
          className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Category Label Strip */}
      <div className="flex items-center justify-between bg-surface-container-low px-3 pt-2 pb-1">
        <span className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">
          {activeCategoryLabel}
        </span>
      </div>

      {/* Scrollable Emoji Grid */}
      <div className="h-[208px] overflow-y-auto px-2 pb-2">
        {displayedEmojis.length === 0 ? (
          <p className="py-10 text-center text-xs text-on-surface-variant">
            No emojis match &ldquo;{query}&rdquo;
          </p>
        ) : (
          <div className="grid grid-cols-7 sm:grid-cols-8 gap-0.5">
            {displayedEmojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handlePick(emoji)}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-xl transition hover:scale-110 hover:bg-surface-container-highest active:scale-95"
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bottom WhatsApp/Messenger Category Tab Bar */}
      {!query.trim() && (
        <div className="flex items-center justify-between gap-0.5 overflow-x-auto border-t border-outline-variant/40 bg-surface-container px-2 py-1.5">
          <button
            type="button"
            onClick={() => setActiveCategory("recent")}
            title="Frequently Used"
            className={`flex h-7 min-w-[32px] flex-1 items-center justify-center rounded-lg text-sm transition ${
              activeCategory === "recent"
                ? "bg-primary-container text-on-primary-container font-semibold shadow-xs"
                : "text-on-surface-variant hover:bg-surface-container-high"
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
          </button>
          {EMOJI_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveCategory(cat.id)}
              title={cat.label}
              className={`flex h-7 min-w-[32px] flex-1 items-center justify-center rounded-lg text-sm transition ${
                activeCategory === cat.id
                  ? "bg-primary-container text-on-primary-container font-semibold shadow-xs"
                  : "hover:bg-surface-container-high"
              }`}
            >
              <span>{cat.icon}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  if (usePortal && typeof document !== "undefined") {
    return createPortal(pickerNode, portalTargetEl ?? document.body);
  }
  return pickerNode;
}
