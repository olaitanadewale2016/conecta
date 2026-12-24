/**
 * AI Content Generator & Formatter for WhatsApp Status updates.
 *
 * - Bilingual Bible Verse preset: English + Yoruba (Bibeli Mímọ́) by default
 *   (configurable to any language), strictly ONE verse at a time, distinctly
 *   separated with a cross icon (✝), assembled server-side from structured JSON
 *   so formatting is ALWAYS crisp and consistent.
 * - General mode: supports daily motivation, business promos, educational tips,
 *   announcements, or any custom user prompt.
 * - Deduplication via referenceKey and contentHash so verses never repeat.
 */

import { db } from "../../db";
import { statusPosts, whatsappSessions, type StatusSeries } from "@shared/schema";
import { desc, eq, isNotNull, and } from "drizzle-orm";
import { generateAICompletion, getActiveAISettingsForChannel } from "../ai.service";
import { computeContentHash } from "./anti-ban-safety";
import {
  type BibleAdvanceResult,
  type BibleCursor,
  formatBibleRef,
  getNextBibleVerse,
  normalizeBibleCursor,
  parseBibleRef,
} from "@shared/bible-canon";

export const DEFAULT_BIBLE_SEPARATOR = "━━━━━━━━ ✝ ━━━━━━━━";
export const CHAPTER_DIVIDER_TEXT = "✝\nStatus Bible";
export const DEFAULT_STATUS_PALETTE = [
  "#075E54", // WhatsApp Green
  "#128C7E", // Dark Green
  "#25D366", // Light Green
  "#34B7F1", // Blue
  "#075EAA", // Dark Blue
  "#6A5ACD", // Purple
  "#E91E63", // Pink
  "#E53935", // Red
  "#FF9800", // Orange
  "#FFC107", // Yellow
  "#000000", // Black
  "#424242", // Dark Grey
];

export interface GeneratedStatusContent {
  text: string;
  referenceKey: string | null;
  contentHash: string;
  backgroundColor: string;
  fontStyle: number;
  /** Next deterministic cursor when bibleMode === "sequential". */
  nextCursor?: BibleAdvanceResult | null;
  /** Active chapter key ("Book Chapter") in sequential Bible mode. */
  chapterKey?: string;
  /** Consistent background color assigned to the active chapter. */
  chapterColor?: string;
  /** True when a "✝\nStatus Bible" divider should be posted right before this verse. */
  needsChapterDivider?: boolean;
}

export interface BibleVerseStructured {
  reference: string;
  englishText: string;
  translatedText: string;
  translationLabel: string;
  reflection?: string;
}

/**
 * Pure deterministic formatter for bilingual Bible statuses.
 * Guarantees crisp English + Yoruba (or chosen language) separation with ✝.
 */
export function formatBilingualBibleStatus(
  verse: BibleVerseStructured,
  opts: {
    headerLabel?: string;
    bibleVersion?: string;
    separatorStyle?: string;
    footerText?: string;
    includeReflection?: boolean;
  } = {}
): string {
  const headerLabel = (opts.headerLabel || "Daily Word").trim();
  const version = (opts.bibleVersion || "KJV").trim();
  const separator = (opts.separatorStyle || DEFAULT_BIBLE_SEPARATOR).trim();
  const ref = verse.reference.trim();
  const english = verse.englishText.trim().replace(/^["“]|["”]$/g, "");
  const translated = verse.translatedText.trim().replace(/^["“]|["”]$/g, "");
  const translationLabel = (verse.translationLabel || "Yoruba — Bibeli Mímọ́").trim();

  const lines: string[] = [
    `✝ *${headerLabel}* • ${ref} (${version})`,
    "",
    `“${english}”`,
  ];

  if (translated) {
    lines.push("", separator, "", `“${translated}”`, `_(${translationLabel})_`);
  }

  if (opts.includeReflection && verse.reflection?.trim()) {
    lines.push("", `✝ ${verse.reflection.trim()}`);
  }

  if (opts.footerText?.trim()) {
    lines.push("", opts.footerText.trim());
  }

  const finalText = lines.join("\n").trim();
  // WhatsApp text statuses remain crisp & fully legible around <= 680 characters
  return finalText.length > 700 ? `${finalText.slice(0, 697)}...` : finalText;
}

export function formatSingleBibleStatus(
  reference: string,
  verseText: string,
  opts: {
    headerLabel?: string;
    bibleVersion?: string;
    footerText?: string;
  } = {}
): string {
  const headerLabel = (opts.headerLabel || "Daily Word").trim();
  const version = (opts.bibleVersion || "KJV").trim();
  const clean = verseText.trim().replace(/^["“]|["”]$/g, "");
  const lines = [
    `✝ *${headerLabel}* • ${reference.trim()} (${version})`,
    "",
    `“${clean}”`,
  ];
  if (opts.footerText?.trim()) {
    lines.push("", opts.footerText.trim());
  }
  const finalText = lines.join("\n").trim();
  return finalText.length > 700 ? `${finalText.slice(0, 697)}...` : finalText;
}

function safeParseJson(raw: string): any | null {
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

export function pickNextChapterColor(
  palette?: string[],
  previousColor?: string | null
): string {
  const colors = Array.isArray(palette) && palette.length > 0 ? palette : DEFAULT_STATUS_PALETTE;
  if (colors.length <= 1) return colors[0];
  if (!previousColor) return colors[0];
  const prevIdx = colors.findIndex(
    (c) => c.toLowerCase() === String(previousColor).toLowerCase()
  );
  if (prevIdx >= 0) {
    return colors[(prevIdx + 1) % colors.length];
  }
  return colors[0];
}

// Built-in bilingual fallback list only used if AI returns invalid JSON on retry
const CURATED_FALLBACK_VERSES: BibleVerseStructured[] = [
  {
    reference: "Psalm 23:1",
    englishText: "The LORD is my shepherd; I shall not want.",
    translatedText: "Olúwa ni olùṣọ́-àgùntàn mi; èmi kì yóò ṣe aláìní.",
    translationLabel: "Yoruba — Bibeli Mímọ́",
  },
  {
    reference: "Philippians 4:13",
    englishText: "I can do all things through Christ which strengtheneth me.",
    translatedText: "Èmi lè ṣe ohun gbogbo nípa ti Kristi tí ń fún mi ní agbára.",
    translationLabel: "Yoruba — Bibeli Mímọ́",
  },
  {
    reference: "Proverbs 3:5",
    englishText: "Trust in the LORD with all thine heart; and lean not unto thine own understanding.",
    translatedText: "Gbẹ́kẹ̀lé Olúwa pẹ̀lú gbogbo àyà rẹ; má sì gbẹ́kẹ̀lé òye ara rẹ.",
    translationLabel: "Yoruba — Bibeli Mímọ́",
  },
  {
    reference: "Isaiah 41:10",
    englishText: "Fear thou not; for I am with thee: be not dismayed; for I am thy God.",
    translatedText: "Má ṣe bẹ̀rù; nítorí èmi wà pẹ̀lú rẹ: má ṣe fòyà; nítorí èmi ni Ọlọ́run rẹ.",
    translationLabel: "Yoruba — Bibeli Mímọ́",
  },
  {
    reference: "Romans 8:28",
    englishText: "And we know that all things work together for good to them that love God.",
    translatedText: "Àwa sì mọ̀ pé ohun gbogbo ń ṣiṣẹ́ pọ̀ sí ire fún àwọn tí ó fẹ́ràn Ọlọ́run.",
    translationLabel: "Yoruba — Bibeli Mímọ́",
  },
];

function pickPaletteColor(
  palette?: string[],
  seedIndex = 0,
  excludeColor?: string | null
): string {
  const colors = Array.isArray(palette) && palette.length > 0 ? palette : DEFAULT_STATUS_PALETTE;
  if (colors.length <= 1) return colors[0];
  const filtered = excludeColor
    ? colors.filter((c) => c.toLowerCase() !== String(excludeColor).toLowerCase())
    : colors;
  const pool = filtered.length > 0 ? filtered : colors;
  const idx = (Math.abs(seedIndex) + Math.floor(Math.random() * pool.length)) % pool.length;
  return pool[idx];
}

export function getTimeOfDayHeaderLabel(
  slotTime?: string,
  baseHeader?: string,
  slotIndex = 0
): string {
  const custom = (baseHeader || "").trim();
  if (custom && custom.toLowerCase() !== "daily word") {
    return custom;
  }
  const hour = slotTime ? parseInt(slotTime.split(":")[0], 10) : 12;
  const pool =
    hour < 11
      ? ["Morning Word", "Start Your Day with Scripture", "Daily Word"]
      : hour < 17
        ? ["Midday Word", "Scripture Pause", "Word for Today"]
        : ["Evening Word", "Night Reflection", "Daily Word"];
  return pool[Math.abs(slotIndex) % pool.length];
}

const BIBLE_ENGAGEMENT_PROMPTS = [
  "Type *AMEN* if this blessed you ✝",
  "Reply *AMEN* to claim this word today ✝",
  "Save or share with someone who needs this today ✝",
];

export async function generateStatusForSeries(
  series: StatusSeries,
  slotIndex = 0,
  slotTime?: string
): Promise<GeneratedStatusContent> {
  const cfg = series.contentConfig || {};
  const category = series.category || "bible_bilingual";
  const naturalMix = cfg.naturalMixEnabled !== false;
  // Query the previous post's background color so consecutive verses ALWAYS get a different color
  const [lastBgRow] = await db
    .select({ backgroundColor: statusPosts.backgroundColor })
    .from(statusPosts)
    .where(eq(statusPosts.seriesId, series.id))
    .orderBy(desc(statusPosts.createdAt))
    .limit(1);
  const colorSeed = naturalMix ? slotIndex + new Date().getDate() : slotIndex;
  const backgroundColor = pickPaletteColor(
    cfg.backgroundColors,
    colorSeed,
    lastBgRow?.backgroundColor
  );
  const fontStyle = naturalMix
    ? ((Math.abs(colorSeed) % 3) + 1)
    : typeof cfg.fontStyle === "number"
      ? cfg.fontStyle
      : 1;
  const effectiveHeader = naturalMix
    ? getTimeOfDayHeaderLabel(slotTime, cfg.headerLabel, slotIndex)
    : cfg.headerLabel || "Daily Word";
  const promptEvery = Math.max(0, Number(cfg.engagementPromptEvery ?? 3));
  const includeEngagementPrompt =
    promptEvery > 0 && (slotIndex + 1) % promptEvery === 0;

  // Resolve user's channel (if linked) to pick the right AI settings (Gemini/OpenAI)
  let channelId: string | null = null;
  if (series.sessionId) {
    const [sess] = await db
      .select({ channelId: whatsappSessions.channelId })
      .from(whatsappSessions)
      .where(eq(whatsappSessions.id, series.sessionId))
      .limit(1);
    channelId = sess?.channelId || null;
  }

  const aiConfig = await getActiveAISettingsForChannel(channelId);

  // Gather recently posted references so verses / posts never repeat
  const recentRows = await db
    .select({ referenceKey: statusPosts.referenceKey })
    .from(statusPosts)
    .where(and(eq(statusPosts.seriesId, series.id), isNotNull(statusPosts.referenceKey)))
    .orderBy(desc(statusPosts.createdAt))
    .limit(60);

  const usedRefs = recentRows
    .map((r) => String(r.referenceKey || "").trim())
    .filter((r) => Boolean(r) && !r.startsWith("CHAPTER_INTRO:"));

  if (category === "bible_bilingual" || category === "bible_single") {
    const version = cfg.bibleVersion || "KJV";
    const lang = cfg.translationLanguage || "Yoruba";
    const defaultLabel =
      lang.toLowerCase() === "yoruba" ? "Yoruba — Bibeli Mímọ́" : lang;
    const translationLabel = cfg.translationLabel || defaultLabel;
    const bibleMode = cfg.bibleMode || "sequential";

    // Resolve exact sequential cursor when continuous year-round mode is active
    let targetCursor: BibleCursor | null = null;
    let nextCursor: BibleAdvanceResult | null = null;
    let chapterKey: string | undefined;
    let chapterColor: string | undefined;
    let needsChapterDivider = false;
    let resolvedBgColor = backgroundColor;

    if (bibleMode === "sequential") {
      if (cfg.currentPosition?.book) {
        targetCursor = normalizeBibleCursor(cfg.currentPosition);
      } else if (cfg.startPosition?.book) {
        targetCursor = normalizeBibleCursor(cfg.startPosition);
      } else if (series.lastGeneratedRef && !series.lastGeneratedRef.startsWith("CHAPTER_INTRO:")) {
        const parsedLast = parseBibleRef(series.lastGeneratedRef);
        targetCursor = parsedLast
          ? getNextBibleVerse(parsedLast)
          : normalizeBibleCursor({ book: "Genesis", chapter: 1, verse: 1 });
      } else {
        targetCursor = normalizeBibleCursor({ book: "Genesis", chapter: 1, verse: 1 });
      }
      nextCursor = getNextBibleVerse(targetCursor);

      // Keep ONE consistent WhatsApp status color per chapter; switch color on every new chapter.
      chapterKey = `${targetCursor.book} ${targetCursor.chapter}`;
      const palette =
        Array.isArray(cfg.backgroundColors) && cfg.backgroundColors.length > 0
          ? cfg.backgroundColors
          : DEFAULT_STATUS_PALETTE;
      if (cfg.chapterKey === chapterKey && cfg.chapterColor) {
        chapterColor = cfg.chapterColor;
      } else {
        const previousColor = cfg.chapterColor || lastBgRow?.backgroundColor || null;
        chapterColor = pickNextChapterColor(palette, previousColor);
      }
      resolvedBgColor = chapterColor;

      // Before posting verse 1 of a new chapter, post a "✝\nStatus Bible" divider with the new chapter color.
      needsChapterDivider =
        targetCursor.verse === 1 && cfg.lastDividerChapterKey !== chapterKey;
    }

    const exactTargetRef = targetCursor ? formatBibleRef(targetCursor) : null;

    if (!aiConfig) {
      if (category === "bible_bilingual" && lang.toLowerCase() === "yoruba") {
        const usedSet = new Set(usedRefs.map((r) => r.toLowerCase()));
        const pick =
          (exactTargetRef
            ? CURATED_FALLBACK_VERSES.find(
                (v) => v.reference.toLowerCase() === exactTargetRef.toLowerCase()
              )
            : null) ||
          CURATED_FALLBACK_VERSES.find(
            (v) => !usedSet.has(v.reference.toLowerCase())
          ) ||
          CURATED_FALLBACK_VERSES[slotIndex % CURATED_FALLBACK_VERSES.length];
        if (!exactTargetRef) {
          const text = formatBilingualBibleStatus(pick, {
            headerLabel: cfg.headerLabel,
            bibleVersion: version,
            separatorStyle: cfg.separatorStyle,
            footerText: cfg.footerText,
            includeReflection: cfg.includeReflection,
          });
          return {
            text,
            referenceKey: pick.reference,
            contentHash: computeContentHash(text),
            backgroundColor: resolvedBgColor,
            fontStyle,
            nextCursor,
            chapterKey,
            chapterColor,
            needsChapterDivider,
          };
        }
      }
      throw new Error(
        "No active AI provider configured. Add a Google Gemini or OpenAI API key in Settings → AI Settings first."
      );
    }

    const avoidList =
      usedRefs.length > 0
        ? `DO NOT repeat any of these recently posted verses:\n${usedRefs.slice(0, 40).join(", ")}`
        : "No verses posted yet.";

    const sequenceHint = exactTargetRef
      ? `IMPORTANT: Return ONLY this exact Bible verse: "${exactTargetRef}" (${version}). Do NOT pick any other verse or skip ahead.`
      : `Pick one powerful, encouraging, well-known Bible verse.\n${avoidList}`;

    const milestoneNote = nextCursor?.bibleCompleted
      ? `Completed the entire Bible (${exactTargetRef})! Restarting at Genesis 1:1 next.`
      : nextCursor?.bookCompleted
        ? `Concluded ${targetCursor!.book}! Next: ${nextCursor.book} 1:1`
        : nextCursor?.chapterCompleted
          ? `Concluded ${targetCursor!.book} ${targetCursor!.chapter}. Next: ${targetCursor!.book} ${nextCursor.chapter}:1`
          : "";

    const effectiveFooter = [
      cfg.footerText?.trim(),
      milestoneNote ? `_${milestoneNote}_` : "",
      includeEngagementPrompt
        ? `_${BIBLE_ENGAGEMENT_PROMPTS[Math.abs(slotIndex) % BIBLE_ENGAGEMENT_PROMPTS.length]}_`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const systemPrompt =
      category === "bible_bilingual"
        ? `You are a careful Bible verse curator and accurate translator into ${lang}.
Always return ONLY a single valid JSON object with keys:
{
  "reference": "${exactTargetRef || "Book Chapter:Verse"}",
  "englishText": "Exact verse text in ${version} English translation",
  "translatedText": "Faithful, natural, properly accented translation of that EXACT single verse in ${lang}",
  "translationLabel": "${translationLabel}",
  "reflection": "Optional 1-sentence encouragement (only if requested)"
}
Rules:
- EXACTLY ONE Bible verse (never multiple verses, never long paragraphs).
- Keep English and ${lang} accurate, reverent, and concise enough for a single WhatsApp Status screen.
- For Yoruba, ALWAYS include accurate tonal diacritics (ọ, ẹ, ṣ, à, á, ò, ó, etc.).
- No markdown fences, no extra commentary outside JSON.`
        : `You are a Bible verse curator.
Return ONLY a valid JSON object:
{
  "reference": "${exactTargetRef || "Book Chapter:Verse"}",
  "englishText": "Exact single verse text in ${version}"
}
Rules: EXACTLY ONE verse, no markdown fences, no extra commentary.`;

    const userPrompt = `${sequenceHint}
${cfg.includeReflection ? "Include a brief 1-sentence uplifting reflection." : "Leave reflection empty."}
${cfg.prompt ? `Extra guidance: ${cfg.prompt}` : ""}`.trim();

    const raw = await generateAICompletion(
      { ...aiConfig, temperature: exactTargetRef ? "0.2" : "0.5", maxTokens: "600" },
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      { jsonMode: true }
    );

    const parsed = raw ? safeParseJson(raw) : null;
    if (!parsed?.englishText || (!exactTargetRef && !parsed?.reference)) {
      throw new Error("AI did not return a valid Bible verse JSON response");
    }

    const finalRef = exactTargetRef || String(parsed.reference).trim();

    const text =
      category === "bible_bilingual"
        ? formatBilingualBibleStatus(
            {
              reference: finalRef,
              englishText: String(parsed.englishText),
              translatedText: String(parsed.translatedText || ""),
              translationLabel: String(parsed.translationLabel || translationLabel),
              reflection: parsed.reflection ? String(parsed.reflection) : undefined,
            },
            {
              headerLabel: effectiveHeader,
              bibleVersion: version,
              separatorStyle: cfg.separatorStyle,
              footerText: effectiveFooter,
              includeReflection: cfg.includeReflection,
            }
          )
        : formatSingleBibleStatus(finalRef, String(parsed.englishText), {
            headerLabel: effectiveHeader,
            bibleVersion: version,
            footerText: effectiveFooter,
          });

    return {
      text,
      referenceKey: finalRef,
      contentHash: computeContentHash(text),
      backgroundColor: resolvedBgColor,
      fontStyle,
      nextCursor,
      chapterKey,
      chapterColor,
      needsChapterDivider,
    };
  }

  // General / Custom AI Status categories
  if (!aiConfig) {
    throw new Error(
      "No active AI provider configured. Add a Google Gemini or OpenAI API key in Settings → AI Settings first."
    );
  }

  const categoryHints: Record<string, string> = {
    motivation: "Write one inspiring, fresh daily motivational quote or encouragement for WhatsApp Status.",
    business: "Write one engaging, value-driven business/brand tip or subtle promotional WhatsApp Status post.",
    educational: "Write one crisp, practical 'Did you know?' or micro-learning tip for WhatsApp Status.",
    custom: cfg.prompt || "Write one engaging WhatsApp Status update.",
  };

  const recentTextHint =
    usedRefs.length > 0
      ? `Avoid repeating these recent topics/titles: ${usedRefs.slice(0, 20).join("; ")}`
      : "";

  const text = await generateAICompletion(
    { ...aiConfig, temperature: "0.8", maxTokens: "400" },
    [
      {
        role: "system",
        content: `You write crisp, high-impact WhatsApp Status updates.
Rules:
- Keep output under 500 characters so it fits beautifully on one WhatsApp Status screen.
- Use tasteful WhatsApp formatting (*bold*, _italic_) and 1-3 relevant emojis max.
- Output ONLY the final status text (no quotes wrapper, no meta explanation).`,
      },
      {
        role: "user",
        content: `${categoryHints[category] || categoryHints.custom}
${cfg.prompt ? `Custom instruction: ${cfg.prompt}` : ""}
${cfg.footerText ? `End with this footer: ${cfg.footerText}` : ""}
${recentTextHint}`.trim(),
      },
    ]
  );

  if (!text) {
    throw new Error("AI returned an empty status message");
  }

  const finalText = text.length > 700 ? `${text.slice(0, 697)}...` : text;
  const topicSnippet = finalText.replace(/\s+/g, " ").slice(0, 60);

  return {
    text: finalText,
    referenceKey: topicSnippet,
    contentHash: computeContentHash(finalText),
    backgroundColor,
    fontStyle,
  };
}

/** One-shot AI assist for manual Status Studio composer. */
export async function generateCustomStatusDraft(opts: {
  prompt: string;
  category?: string;
  translationLanguage?: string;
  includeCrossSeparator?: boolean;
  channelId?: string | null;
}): Promise<string> {
  const aiConfig = await getActiveAISettingsForChannel(opts.channelId);
  if (!aiConfig) {
    throw new Error(
      "No active AI provider configured. Add a Google Gemini or OpenAI API key in Settings → AI Settings first."
    );
  }

  if (opts.category === "bible_bilingual") {
    const lang = opts.translationLanguage || "Yoruba";
    const raw = await generateAICompletion(
      { ...aiConfig, temperature: "0.5", maxTokens: "600" },
      [
        {
          role: "system",
          content: `Return ONLY valid JSON: { "reference": "Book Chapter:Verse", "englishText": "...", "translatedText": "...", "translationLabel": "${lang}" }.
Pick one verse matching the user's request. Keep diacritics accurate for Yoruba.`,
        },
        { role: "user", content: opts.prompt || "Give me an encouraging Bible verse for today." },
      ],
      { jsonMode: true }
    );
    const parsed = raw ? safeParseJson(raw) : null;
    if (parsed?.reference && parsed?.englishText) {
      return formatBilingualBibleStatus({
        reference: String(parsed.reference),
        englishText: String(parsed.englishText),
        translatedText: String(parsed.translatedText || ""),
        translationLabel:
          String(parsed.translationLabel || (lang === "Yoruba" ? "Yoruba — Bibeli Mímọ́" : lang)),
      });
    }
  }

  const reply = await generateAICompletion(
    { ...aiConfig, temperature: "0.75", maxTokens: "450" },
    [
      {
        role: "system",
        content:
          "Write one ready-to-post WhatsApp Status update under 550 characters using crisp WhatsApp formatting (*bold*, _italic_). Return ONLY the status text.",
      },
      {
        role: "user",
        content: opts.prompt,
      },
    ]
  );

  if (!reply) throw new Error("AI did not generate a status draft");
  return reply.length > 700 ? `${reply.slice(0, 697)}...` : reply;
}
