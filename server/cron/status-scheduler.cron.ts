/**
 * Automated WhatsApp Status Scheduler Cron.
 * Runs every minute (on the cron leader worker only):
 *  1. Skips cleanly if admin switched global engine to `cloud_api`.
 *  2. Recovers stale `posting` rows (> 5 min).
 *  3. Plans today's slots for each active `status_series` (timezone-aware,
 *     respecting warm-up limits, quiet hours, min interval, & jitter).
 *  4. Dispatches due `scheduled` posts atomically through transport-dispatcher.
 */

import cron from "node-cron";
import { db } from "../db";
import { statusPosts, statusSeries, whatsappSessions } from "@shared/schema";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import {
  applySchedulingJitter,
  getStatusProviderSettings,
  getWarmupLimits,
  isTimeInQuietHours,
} from "../services/whatsapp-transport/anti-ban-safety";
import {
  dispatchMediaStatus,
  dispatchTextStatus,
} from "../services/whatsapp-transport/transport-dispatcher.service";
import {
  CHAPTER_DIVIDER_TEXT,
  generateStatusForSeries,
} from "../services/whatsapp-transport/status-content.service";
import { computeContentHash } from "../services/whatsapp-transport/anti-ban-safety";

let isTickRunning = false;

/** Computes local YYYY-MM-DD, day-of-week (0=Sun..6=Sat), and HH:mm in a timezone. */
export function getLocalDateParts(date: Date, timeZone: string): {
  dateStr: string;
  dayOfWeek: number;
  hhmm: string;
} {
  let tz = timeZone || "Africa/Lagos";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }

  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    dayOfWeek: weekdayMap[parts.weekday] ?? date.getUTCDay(),
    hhmm: `${hour}:${parts.minute}`,
  };
}

/** Converts a local YYYY-MM-DD + HH:mm in a given timezone to a UTC Date. */
export function localTimeToUtc(dateStr: string, hhmm: string, timeZone: string): Date {
  const [y, mo, d] = dateStr.split("-").map((n) => parseInt(n, 10));
  const [h, mi] = hhmm.split(":").map((n) => parseInt(n, 10));
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi, 0));

  let tz = timeZone || "Africa/Lagos";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }

  const parts = getLocalDateParts(guess, tz);
  const [gy, gmo, gd] = parts.dateStr.split("-").map((n) => parseInt(n, 10));
  const [gh, gmi] = parts.hhmm.split(":").map((n) => parseInt(n, 10));
  const localAsUtc = Date.UTC(gy, gmo - 1, gd, gh, gmi, 0);
  const offsetMs = localAsUtc - guess.getTime();
  return new Date(guess.getTime() - offsetMs);
}

/** Computes daily posting slot times (HH:mm[]) evenly spaced or fixed. */
export function computeDailySlots(opts: {
  postsPerDay: number;
  scheduleMode: string;
  windowStart: string;
  windowEnd: string;
  fixedTimes?: string[] | null;
  minIntervalMinutes: number;
  maxAllowed: number;
}): string[] {
  const targetCount = Math.max(1, Math.min(opts.postsPerDay || 1, opts.maxAllowed || 18));

  if (
    opts.scheduleMode === "fixed_times" &&
    Array.isArray(opts.fixedTimes) &&
    opts.fixedTimes.length > 0
  ) {
    return [...opts.fixedTimes]
      .filter((t) => /^\d{2}:\d{2}$/.test(String(t).trim()))
      .sort()
      .slice(0, targetCount);
  }

  const toMin = (hhmm: string) => {
    const [h, m] = String(hhmm || "07:00").split(":").map((n) => parseInt(n, 10));
    return (Number.isFinite(h) ? h : 7) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const fromMin = (total: number) => {
    const clamped = Math.max(0, Math.min(1439, Math.round(total)));
    const h = String(Math.floor(clamped / 60)).padStart(2, "0");
    const m = String(clamped % 60).padStart(2, "0");
    return `${h}:${m}`;
  };

  const start = toMin(opts.windowStart || "07:00");
  const end = Math.max(start + 30, toMin(opts.windowEnd || "21:00"));
  const span = end - start;

  if (targetCount === 1) {
    return [fromMin(start)];
  }

  const rawStep = span / (targetCount - 1);
  const step = Math.max(opts.minIntervalMinutes || 30, rawStep);
  const slots: string[] = [];
  for (let i = 0; i < targetCount; i++) {
    const t = start + i * step;
    if (t > end && i > 0) break;
    slots.push(fromMin(t));
  }
  return slots;
}

async function planDailySlots(now: Date): Promise<void> {
  const settings = await getStatusProviderSettings();
  if (!settings.isEnabled || settings.activeProvider === "cloud_api") return;

  const activeSeriesList = await db
    .select()
    .from(statusSeries)
    .where(eq(statusSeries.isActive, true));

  for (const series of activeSeriesList) {
    try {
      if (!series.sessionId) continue;

      const [session] = await db
        .select()
        .from(whatsappSessions)
        .where(eq(whatsappSessions.id, series.sessionId))
        .limit(1);
      if (!session || session.status !== "connected") continue;

      const { dateStr, dayOfWeek } = getLocalDateParts(now, series.timezone);
      const activeDays = Array.isArray(series.activeDays) ? series.activeDays : [0, 1, 2, 3, 4, 5, 6];
      if (!activeDays.includes(dayOfWeek)) continue;

      // Skip if slots for today are already generated
      const existingToday = await db
        .select({ id: statusPosts.id, slotIndex: statusPosts.slotIndex })
        .from(statusPosts)
        .where(and(eq(statusPosts.seriesId, series.id), eq(statusPosts.slotDate, dateStr)));

      const existingIndices = new Set(existingToday.map((r) => r.slotIndex));
      const warmup = getWarmupLimits(
        session.firstConnectedAt,
        settings,
        session.throttledUntil
      );

      // Optional organic ±1 daily variance on mature high-volume series (4+/day)
      let effectivePostsPerDay = series.postsPerDay;
      if (
        series.contentConfig?.dailyVarianceEnabled !== false &&
        series.postsPerDay >= 4 &&
        warmup.maxStatuses >= 6
      ) {
        const dayHash =
          dateStr.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0) +
          series.id.charCodeAt(0);
        const variance = (dayHash % 3) - 1; // -1, 0, or +1 deterministically per day
        effectivePostsPerDay = Math.max(1, series.postsPerDay + variance);
      }

      const slots = computeDailySlots({
        postsPerDay: effectivePostsPerDay,
        scheduleMode: series.scheduleMode,
        windowStart: series.windowStart,
        windowEnd: series.windowEnd,
        fixedTimes: series.fixedTimes,
        minIntervalMinutes: warmup.minIntervalMinutes,
        maxAllowed: warmup.maxStatuses,
      });

      const autoPublish = series.contentConfig?.autoPublish !== false;

      for (let i = 0; i < slots.length; i++) {
        if (existingIndices.has(i)) continue;
        const slotTime = slots[i];
        if (isTimeInQuietHours(slotTime, settings.quietHoursStart, settings.quietHoursEnd)) {
          continue;
        }

        const baseUtc = localTimeToUtc(dateStr, slotTime, series.timezone);
        // Only generate slots that haven't already passed by more than 10 minutes
        if (baseUtc.getTime() < now.getTime() - 10 * 60 * 1000) continue;

        const scheduledFor = applySchedulingJitter(
          baseUtc,
          settings.enableSchedulingJitter,
          warmup.minIntervalMinutes
        );
        // Don't accidentally jitter a slot into the past
        const safeScheduledFor =
          scheduledFor.getTime() < now.getTime() + 60_000
            ? new Date(now.getTime() + 90_000)
            : scheduledFor;

        const generated = await generateStatusForSeries(series, i, slotTime);

        let verseScheduledFor = safeScheduledFor;
        if (generated.needsChapterDivider && generated.chapterKey) {
          // Space the "✝ Status Bible" divider 3-5 minutes before verse 1 so WhatsApp doesn't flag back-to-back bursts
          const dividerGapMs = (180 + Math.floor(Math.random() * 120)) * 1000;
          const dividerTime = new Date(
            Math.max(now.getTime() + 30_000, safeScheduledFor.getTime() - dividerGapMs)
          );
          if (verseScheduledFor.getTime() < dividerTime.getTime() + dividerGapMs) {
            verseScheduledFor = new Date(dividerTime.getTime() + dividerGapMs);
          }

          await db.insert(statusPosts).values({
            userId: series.userId,
            sessionId: series.sessionId,
            seriesId: series.id,
            source: "ai_series",
            contentText: CHAPTER_DIVIDER_TEXT,
            referenceKey: `CHAPTER_INTRO:${generated.chapterKey}`,
            contentHash: computeContentHash(`${CHAPTER_DIVIDER_TEXT}:${generated.chapterKey}`),
            mediaType: "text",
            backgroundColor: generated.chapterColor || generated.backgroundColor,
            fontStyle: generated.fontStyle,
            scheduledFor: dividerTime,
            status: autoPublish ? "scheduled" : "draft",
            slotDate: dateStr,
            slotIndex: -(i + 1),
          });
        }

        await db.insert(statusPosts).values({
          userId: series.userId,
          sessionId: series.sessionId,
          seriesId: series.id,
          source: "ai_series",
          contentText: generated.text,
          referenceKey: generated.referenceKey,
          contentHash: generated.contentHash,
          mediaType: "text",
          backgroundColor: generated.backgroundColor,
          fontStyle: generated.fontStyle,
          scheduledFor: verseScheduledFor,
          status: autoPublish ? "scheduled" : "draft",
          slotDate: dateStr,
          slotIndex: i,
        });

        const updatedConfig = {
          ...(series.contentConfig || {}),
          ...(generated.nextCursor
            ? {
                currentPosition: {
                  book: generated.nextCursor.book,
                  chapter: generated.nextCursor.chapter,
                  verse: generated.nextCursor.verse,
                },
              }
            : {}),
          ...(generated.chapterKey ? { chapterKey: generated.chapterKey } : {}),
          ...(generated.chapterColor ? { chapterColor: generated.chapterColor } : {}),
          ...(generated.needsChapterDivider && generated.chapterKey
            ? { lastDividerChapterKey: generated.chapterKey }
            : {}),
        };

        // Keep local in-memory series object in sync so the NEXT slot in this
        // same loop immediately advances to the next verse/chapter/book!
        series.contentConfig = updatedConfig;
        series.lastGeneratedRef = generated.referenceKey || series.lastGeneratedRef;

        await db
          .update(statusSeries)
          .set({
            contentConfig: updatedConfig,
            lastGeneratedRef: generated.referenceKey || series.lastGeneratedRef,
            lastRunAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(statusSeries.id, series.id));
      }
    } catch (err: any) {
      console.error(`[StatusScheduler] Slot plan error for series ${series.id}:`, err?.message);
    }
  }
}

async function dispatchDueStatuses(now: Date): Promise<void> {
  const settings = await getStatusProviderSettings();
  if (!settings.isEnabled || settings.activeProvider === "cloud_api") return;

  // Recover any stale rows stuck in "posting" > 5 min
  await db
    .update(statusPosts)
    .set({ status: "scheduled", updatedAt: new Date() })
    .where(
      sql`${statusPosts.status} = 'posting' AND ${statusPosts.updatedAt} < NOW() - INTERVAL '5 minutes'`
    );

  const due = await db
    .select()
    .from(statusPosts)
    .where(and(eq(statusPosts.status, "scheduled"), lte(statusPosts.scheduledFor, now)))
    .orderBy(asc(statusPosts.scheduledFor), asc(statusPosts.createdAt))
    .limit(10);

  for (const post of due) {
    // Atomic claim so no two ticks publish the same status twice
    const claimed = await db
      .update(statusPosts)
      .set({ status: "posting", updatedAt: new Date() })
      .where(and(eq(statusPosts.id, post.id), eq(statusPosts.status, "scheduled")))
      .returning();

    if (claimed.length === 0) continue;

    if (!post.sessionId) {
      await db
        .update(statusPosts)
        .set({
          status: "failed",
          errorMessage: "No WhatsApp session attached to this status post.",
          updatedAt: new Date(),
        })
        .where(eq(statusPosts.id, post.id));
      continue;
    }

    const res =
      post.mediaType !== "text" && post.mediaUrl
        ? await dispatchMediaStatus(post.sessionId, post.userId, {
            mediaUrl: post.mediaUrl,
            mediaType: post.mediaType === "video" ? "video" : "image",
            caption: post.contentText,
          })
        : await dispatchTextStatus(post.sessionId, post.userId, {
            text: post.contentText,
            backgroundColor: post.backgroundColor || "#075E54",
            font: post.fontStyle ?? 1,
          });

    if (res.success) {
      await db
        .update(statusPosts)
        .set({
          status: "posted",
          postedAt: new Date(),
          providerUsed: res.provider,
          providerMessageId: res.messageId || null,
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(statusPosts.id, post.id));
    } else if (res.unsupported) {
      await db
        .update(statusPosts)
        .set({
          status: "scheduled", // keep queued so it resumes if admin re-enables Baileys
          providerUsed: res.provider,
          errorMessage: res.error || "Status posting paused in Cloud API mode",
          updatedAt: new Date(),
        })
        .where(eq(statusPosts.id, post.id));
    } else {
      const nextRetry = (post.retryCount || 0) + 1;
      const shouldRetry = nextRetry < 3 && !res.loggedOut;
      const retryDelayMin = res.rateLimited ? 60 : nextRetry * 5;
      await db
        .update(statusPosts)
        .set({
          status: shouldRetry ? "scheduled" : "failed",
          retryCount: nextRetry,
          providerUsed: res.provider,
          errorMessage: res.error || "Failed to publish status",
          ...(shouldRetry
            ? { scheduledFor: new Date(Date.now() + retryDelayMin * 60 * 1000) }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(statusPosts.id, post.id));
    }
  }
}

export async function runStatusSchedulerTick(): Promise<void> {
  if (isTickRunning) return;
  isTickRunning = true;
  try {
    const now = new Date();
    await planDailySlots(now);
    await dispatchDueStatuses(now);
  } catch (err: any) {
    console.error("[StatusScheduler] Tick error:", err?.message);
  } finally {
    isTickRunning = false;
  }
}

export function startStatusSchedulerCron(): void {
  cron.schedule("* * * * *", () => {
    void runStatusSchedulerTick();
  });
  console.log("✅ Automated WhatsApp Status scheduler cron started");
}

/**
 * Manually populates the next `count` upcoming statuses/verses for a series so
 * the user can inspect exact posting times and alter them before they publish.
 */
export async function populateSeriesQueue(
  seriesId: string,
  userId: string,
  count = 4
): Promise<{ created: any[]; count: number }> {
  const safeCount = Math.max(1, Math.min(12, Math.floor(Number(count) || 4)));
  const [series] = await db
    .select()
    .from(statusSeries)
    .where(and(eq(statusSeries.id, seriesId), eq(statusSeries.userId, userId)))
    .limit(1);

  if (!series) {
    throw new Error("Series not found");
  }

  const settings = await getStatusProviderSettings();
  let session: any = null;
  if (series.sessionId) {
    const [sess] = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.id, series.sessionId))
      .limit(1);
    session = sess || null;
  }

  const warmup = getWarmupLimits(
    session?.firstConnectedAt || null,
    settings,
    session?.throttledUntil || null
  );

  // Determine spacing from the series' daily window & postsPerDay, floored by warm-up minimum
  const toMin = (hhmm: string) => {
    const [h, m] = String(hhmm || "07:00").split(":").map((n) => parseInt(n, 10));
    return (Number.isFinite(h) ? h : 7) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const windowSpanMin = Math.max(60, toMin(series.windowEnd) - toMin(series.windowStart));
  const seriesGapMin = Math.round(windowSpanMin / Math.max(1, series.postsPerDay || 4));
  const intervalMin = Math.max(warmup.minIntervalMinutes || 45, Math.min(240, seriesGapMin));

  // Start after the latest currently queued post for this series, or 10 minutes from now
  const existingQueued = await db
    .select({ scheduledFor: statusPosts.scheduledFor, slotIndex: statusPosts.slotIndex })
    .from(statusPosts)
    .where(and(eq(statusPosts.seriesId, series.id), eq(statusPosts.status, "scheduled")))
    .orderBy(asc(statusPosts.scheduledFor));

  const now = new Date();
  let nextBaseMs = now.getTime() + 10 * 60 * 1000;
  let maxSlotIdx = -1;
  for (const row of existingQueued) {
    if (row.scheduledFor) {
      const t = new Date(row.scheduledFor).getTime();
      if (t + intervalMin * 60_000 > nextBaseMs) {
        nextBaseMs = t + intervalMin * 60_000;
      }
    }
    if (typeof row.slotIndex === "number" && row.slotIndex > maxSlotIdx) {
      maxSlotIdx = row.slotIndex;
    }
  }

  const autoPublish = series.contentConfig?.autoPublish !== false;
  const created: any[] = [];

  for (let i = 0; i < safeCount; i++) {
    const slotIdx = maxSlotIdx + 1 + i;
    const baseUtc = new Date(nextBaseMs + i * intervalMin * 60_000);
    const localParts = getLocalDateParts(baseUtc, series.timezone);
    const generated = await generateStatusForSeries(series, slotIdx, localParts.hhmm);

    let verseScheduledFor = baseUtc;
    if (generated.needsChapterDivider && generated.chapterKey) {
      const dividerGapMs = (180 + Math.floor(Math.random() * 120)) * 1000;
      const dividerTime = new Date(Math.max(now.getTime() + 30_000, verseScheduledFor.getTime() - dividerGapMs));
      if (verseScheduledFor.getTime() < dividerTime.getTime() + dividerGapMs) {
        verseScheduledFor = new Date(dividerTime.getTime() + dividerGapMs);
      }

      const [dividerRow] = await db
        .insert(statusPosts)
        .values({
          userId: series.userId,
          sessionId: series.sessionId,
          seriesId: series.id,
          source: "ai_series",
          contentText: CHAPTER_DIVIDER_TEXT,
          referenceKey: `CHAPTER_INTRO:${generated.chapterKey}`,
          contentHash: computeContentHash(`${CHAPTER_DIVIDER_TEXT}:${generated.chapterKey}`),
          mediaType: "text",
          backgroundColor: generated.chapterColor || generated.backgroundColor,
          fontStyle: generated.fontStyle,
          scheduledFor: dividerTime,
          status: autoPublish ? "scheduled" : "draft",
          slotDate: localParts.dateStr,
          slotIndex: -(slotIdx + 1),
        })
        .returning();
      if (dividerRow) created.push(dividerRow);
    }

    const [postRow] = await db
      .insert(statusPosts)
      .values({
        userId: series.userId,
        sessionId: series.sessionId,
        seriesId: series.id,
        source: "ai_series",
        contentText: generated.text,
        referenceKey: generated.referenceKey,
        contentHash: generated.contentHash,
        mediaType: "text",
        backgroundColor: generated.backgroundColor,
        fontStyle: generated.fontStyle,
        scheduledFor: verseScheduledFor,
        status: autoPublish ? "scheduled" : "draft",
        slotDate: localParts.dateStr,
        slotIndex: slotIdx,
      })
      .returning();
    if (postRow) created.push(postRow);

    const updatedConfig = {
      ...(series.contentConfig || {}),
      ...(generated.nextCursor
        ? {
            currentPosition: {
              book: generated.nextCursor.book,
              chapter: generated.nextCursor.chapter,
              verse: generated.nextCursor.verse,
            },
          }
        : {}),
      ...(generated.chapterKey ? { chapterKey: generated.chapterKey } : {}),
      ...(generated.chapterColor ? { chapterColor: generated.chapterColor } : {}),
      ...(generated.needsChapterDivider && generated.chapterKey
        ? { lastDividerChapterKey: generated.chapterKey }
        : {}),
    };

    series.contentConfig = updatedConfig;
    series.lastGeneratedRef = generated.referenceKey || series.lastGeneratedRef;

    await db
      .update(statusSeries)
      .set({
        contentConfig: updatedConfig,
        lastGeneratedRef: generated.referenceKey || series.lastGeneratedRef,
        lastRunAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(statusSeries.id, series.id));
  }

  return { created, count: created.length };
}
