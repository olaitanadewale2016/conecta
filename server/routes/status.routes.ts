/**
 * API routes for:
 * - Admin WhatsApp Engine toggle & anti-ban safety settings (Baileys / Evolution / WAHA / Cloud API)
 * - QR-paired WhatsApp sessions (Baileys embedded default + warm-up status)
 * - Automated Status Series (Bilingual English + Yoruba Bible verse preset + any custom topic)
 * - Manual / Scheduled / AI-generated Status posts, Queue & History
 */

import type { Express, Request, Response } from "express";
import { db } from "../db";
import {
  channels,
  statusPosts,
  statusProviderSettings,
  statusSeries,
  whatsappSessions,
} from "@shared/schema";
import { and, desc, eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth.middleware";
import {
  computeContentHash,
  getStatusProviderSettings,
  getWarmupLimits,
  DEFAULT_SAFETY_CONFIG,
} from "../services/whatsapp-transport/anti-ban-safety";
import {
  connectBaileysSession,
  disconnectBaileysSession,
  getBaileysLiveState,
} from "../services/whatsapp-transport/baileys.adapter";
import { evolutionConnect } from "../services/whatsapp-transport/evolution-api.adapter";
import {
  dispatchMediaStatus,
  dispatchTextStatus,
} from "../services/whatsapp-transport/transport-dispatcher.service";
import {
  generateCustomStatusDraft,
  generateStatusForSeries,
} from "../services/whatsapp-transport/status-content.service";
import { normalizeBibleCursor } from "@shared/bible-canon";
import { checkUserChannelQuota } from "../services/plan-limits.service";

function getUser(req: Request): { id: string; role: string } | null {
  return ((req as any).session?.user ?? req.user ?? null) as any;
}

export function registerStatusRoutes(app: Express) {
  // ═══════════════════════════════════════════════════
  // ADMIN: WHATSAPP ENGINE & SAFETY SETTINGS
  // ═══════════════════════════════════════════════════
  app.get(
    "/api/admin/status-provider",
    requireAuth,
    async (_req: Request, res: Response) => {
      try {
        const settings = await getStatusProviderSettings();
        const user = getUser(_req);
        const isSuper = user?.role === "superadmin";
        return res.json({
          success: true,
          data: isSuper
            ? settings
            : {
                activeProvider: settings.activeProvider,
                isEnabled: settings.isEnabled,
                enableWarmupMode: settings.enableWarmupMode,
                maxDailyStatusPostsPerUser: settings.maxDailyStatusPostsPerUser,
                minStatusIntervalMinutes: settings.minStatusIntervalMinutes,
                quietHoursStart: settings.quietHoursStart,
                quietHoursEnd: settings.quietHoursEnd,
              },
        });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message });
      }
    }
  );

  app.put(
    "/api/admin/status-provider",
    requireAuth,
    requireRole("superadmin"),
    async (req: Request, res: Response) => {
      try {
        const user = getUser(req);
        const body = req.body || {};
        const allowedProviders = ["baileys", "evolution", "waha", "cloud_api"];
        const activeProvider = allowedProviders.includes(body.activeProvider)
          ? body.activeProvider
          : "baileys";

        const [existing] = await db.select().from(statusProviderSettings).limit(1);

        const payload = {
          activeProvider,
          baseUrl: String(body.baseUrl ?? existing?.baseUrl ?? ""),
          apiKey:
            body.apiKey !== undefined && body.apiKey !== "••••••••"
              ? String(body.apiKey)
              : existing?.apiKey ?? "",
          webhookSecret: String(body.webhookSecret ?? existing?.webhookSecret ?? ""),
          allowPerChannelOverride:
            body.allowPerChannelOverride ?? existing?.allowPerChannelOverride ?? true,
          enableWarmupMode: body.enableWarmupMode ?? existing?.enableWarmupMode ?? true,
          enableTypingSimulation:
            body.enableTypingSimulation ?? existing?.enableTypingSimulation ?? true,
          enableSchedulingJitter:
            body.enableSchedulingJitter ?? existing?.enableSchedulingJitter ?? true,
          maxDailyStatusPostsPerUser: Math.max(
            1,
            Math.min(50, Number(body.maxDailyStatusPostsPerUser ?? existing?.maxDailyStatusPostsPerUser ?? 12))
          ),
          maxDailyMessagesPerSession: Math.max(
            10,
            Math.min(2000, Number(body.maxDailyMessagesPerSession ?? existing?.maxDailyMessagesPerSession ?? 400))
          ),
          minStatusIntervalMinutes: Math.max(
            5,
            Math.min(720, Number(body.minStatusIntervalMinutes ?? existing?.minStatusIntervalMinutes ?? 30))
          ),
          campaignSendDelayMinMs: Math.max(
            1000,
            Number(body.campaignSendDelayMinMs ?? existing?.campaignSendDelayMinMs ?? 3500)
          ),
          campaignSendDelayMaxMs: Math.max(
            1500,
            Number(body.campaignSendDelayMaxMs ?? existing?.campaignSendDelayMaxMs ?? 8500)
          ),
          cooldownEveryNMessages: Math.max(
            5,
            Number(body.cooldownEveryNMessages ?? existing?.cooldownEveryNMessages ?? 20)
          ),
          cooldownPauseSeconds: Math.max(
            10,
            Number(body.cooldownPauseSeconds ?? existing?.cooldownPauseSeconds ?? 45)
          ),
          quietHoursStart: String(body.quietHoursStart ?? existing?.quietHoursStart ?? "22:30"),
          quietHoursEnd: String(body.quietHoursEnd ?? existing?.quietHoursEnd ?? "06:00"),
          isEnabled: body.isEnabled ?? existing?.isEnabled ?? true,
          updatedBy: user?.id || null,
          updatedAt: new Date(),
        };

        let saved;
        if (existing) {
          [saved] = await db
            .update(statusProviderSettings)
            .set(payload)
            .where(eq(statusProviderSettings.id, existing.id))
            .returning();
        } else {
          [saved] = await db
            .insert(statusProviderSettings)
            .values(payload)
            .returning();
        }

        return res.json({ success: true, data: saved });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message });
      }
    }
  );

  app.post(
    "/api/admin/status-provider/test",
    requireAuth,
    requireRole("superadmin"),
    async (req: Request, res: Response) => {
      try {
        const provider = req.body?.activeProvider || "baileys";
        if (provider === "baileys") {
          try {
            await import("@whiskeysockets/baileys");
            return res.json({
              ok: true,
              message: "Embedded Baileys engine is installed and ready (no external server required).",
            });
          } catch {
            return res.status(400).json({
              ok: false,
              message: "Baileys package is not installed yet. Run npm install @whiskeysockets/baileys.",
            });
          }
        }
        if (provider === "cloud_api") {
          return res.json({
            ok: true,
            message: "Official WhatsApp Cloud API mode active. Auto-status posting is paused cleanly.",
          });
        }
        const baseUrl = String(req.body?.baseUrl || "").trim().replace(/\/+$/, "");
        if (!baseUrl) {
          return res.status(400).json({ ok: false, message: "Base URL is required." });
        }
        const testRes = await fetch(baseUrl, { method: "GET" });
        return res.json({
          ok: testRes.status < 500,
          message: `Gateway responded with HTTP ${testRes.status}`,
        });
      } catch (err: any) {
        return res.status(400).json({ ok: false, message: err?.message || "Test failed" });
      }
    }
  );

  // Per-channel transport override (admin)
  app.patch(
    "/api/channels/:id/transport-provider",
    requireAuth,
    requireRole("superadmin", "admin"),
    async (req: Request, res: Response) => {
      try {
        const allowed = ["inherit", "baileys", "evolution", "waha", "cloud_api"];
        const value = allowed.includes(req.body?.transportProvider)
          ? req.body.transportProvider
          : "inherit";
        const [updated] = await db
          .update(channels)
          .set({ transportProvider: value, updatedAt: new Date() })
          .where(eq(channels.id, req.params.id))
          .returning();
        if (!updated) return res.status(404).json({ success: false, error: "Channel not found" });
        return res.json({ success: true, data: updated });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message });
      }
    }
  );

  // ═══════════════════════════════════════════════════
  // USER: QR-LINKED WHATSAPP SESSIONS
  // ═══════════════════════════════════════════════════
  app.get("/api/status/sessions", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const settings = await getStatusProviderSettings();

      const rows = await db
        .select({
          id: whatsappSessions.id,
          userId: whatsappSessions.userId,
          channelId: whatsappSessions.channelId,
          providerType: whatsappSessions.providerType,
          instanceName: whatsappSessions.instanceName,
          label: whatsappSessions.label,
          phoneNumber: whatsappSessions.phoneNumber,
          status: whatsappSessions.status,
          qrCode: whatsappSessions.qrCode,
          firstConnectedAt: whatsappSessions.firstConnectedAt,
          lastConnectedAt: whatsappSessions.lastConnectedAt,
          lastError: whatsappSessions.lastError,
          dailyMessagesSent: whatsappSessions.dailyMessagesSent,
          dailyStatusesSent: whatsappSessions.dailyStatusesSent,
          pausedUntil: whatsappSessions.pausedUntil,
          throttledUntil: whatsappSessions.throttledUntil,
          lastStatusPostedAt: whatsappSessions.lastStatusPostedAt,
          engagementRepliesCount: whatsappSessions.engagementRepliesCount,
        })
        .from(whatsappSessions)
        .where(eq(whatsappSessions.userId, user.id))
        .orderBy(desc(whatsappSessions.createdAt));

      const enriched = rows.map((s) => {
        const live = s.providerType === "baileys" ? getBaileysLiveState(s.id) : null;
        const warmup = getWarmupLimits(s.firstConnectedAt, settings, s.throttledUntil);
        return {
          ...s,
          status: live?.status ?? s.status,
          qrCode: live?.qrCode ?? s.qrCode,
          phoneNumber: live?.phoneNumber ?? s.phoneNumber,
          warmupStage: warmup.stage,
          safeDailyStatusLimit: warmup.maxStatuses,
          safeDailyMessageLimit: warmup.maxMessages,
          minSafeIntervalMinutes: warmup.minIntervalMinutes,
          isThrottled: warmup.isThrottled,
        };
      });

      const quota = await checkUserChannelQuota(user.id, user.role);
      return res.json({ success: true, data: enriched, quota });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.get("/api/channels/quota", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const quota = await checkUserChannelQuota(user.id, user.role);
      return res.json({ success: true, data: quota });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/sessions/connect", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });

      const settings = await getStatusProviderSettings();
      if (settings.activeProvider === "cloud_api") {
        return res.status(400).json({
          success: false,
          error:
            user.role === "superadmin"
              ? "Official WhatsApp Cloud API mode is active. Switch WhatsApp Engine in Settings to enable QR linking."
              : "QR code linking is currently paused by your administrator. Please connect your WhatsApp API credentials instead.",
        });
      }

      const providerType =
        settings.activeProvider === "evolution" || settings.activeProvider === "waha"
          ? settings.activeProvider
          : "baileys";

      let sessionId = req.body?.sessionId as string | undefined;
      let sessionRow: any;

      if (sessionId) {
        [sessionRow] = await db
          .select()
          .from(whatsappSessions)
          .where(and(eq(whatsappSessions.id, sessionId), eq(whatsappSessions.userId, user.id)))
          .limit(1);
      }

      const createNew = Boolean(req.body?.createNew);

      if (!sessionRow && !createNew) {
        const [existing] = await db
          .select()
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, user.id))
          .limit(1);
        if (existing) {
          sessionRow = existing;
        }
      }

      if (!sessionRow) {
        const quota = await checkUserChannelQuota(user.id, user.role);
        if (!quota.allowed) {
          return res.status(403).json({
            success: false,
            error: quota.message,
            upgradeRequired: true,
            quota,
          });
        }
        const instanceName = `ww_${user.id.slice(0, 8)}_${Date.now().toString(36)}`;
        [sessionRow] = await db
          .insert(whatsappSessions)
          .values({
            userId: user.id,
            channelId: req.body?.channelId || null,
            providerType,
            instanceName,
            label: String(req.body?.label || "WhatsApp Account"),
            status: "qr_pending",
          })
          .returning();
      }

      if (providerType === "baileys") {
        const result = await connectBaileysSession(sessionRow.id);
        return res.json({ success: true, data: { ...result, label: sessionRow.label } });
      }

      if (providerType === "evolution") {
        const result = await evolutionConnect(
          settings.baseUrl,
          settings.apiKey,
          sessionRow.instanceName,
          sessionRow.id
        );
        await db
          .update(whatsappSessions)
          .set({ status: result.status, qrCode: result.qrCode || null, updatedAt: new Date() })
          .where(eq(whatsappSessions.id, sessionRow.id));
        return res.json({ success: true, data: result });
      }

      return res.json({
        success: true,
        data: {
          sessionId: sessionRow.id,
          provider: providerType,
          status: sessionRow.status,
          qrCode: sessionRow.qrCode,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post(
    "/api/status/sessions/:id/disconnect",
    requireAuth,
    async (req: Request, res: Response) => {
      try {
        const user = getUser(req);
        if (!user) return res.status(401).json({ error: "Authentication required" });

        const [session] = await db
          .select()
          .from(whatsappSessions)
          .where(and(eq(whatsappSessions.id, req.params.id), eq(whatsappSessions.userId, user.id)))
          .limit(1);
        if (!session) return res.status(404).json({ success: false, error: "Session not found" });

        if (session.providerType === "baileys") {
          await disconnectBaileysSession(session.id);
        } else {
          await db
            .update(whatsappSessions)
            .set({ status: "disconnected", qrCode: null, updatedAt: new Date() })
            .where(eq(whatsappSessions.id, session.id));
        }
        return res.json({ success: true });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message });
      }
    }
  );

  // ═══════════════════════════════════════════════════
  // AUTO-STATUS SERIES (BIBLE VERSE & GENERAL PRESETS)
  // ═══════════════════════════════════════════════════
  app.get("/api/status/series", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const rows = await db
        .select()
        .from(statusSeries)
        .where(eq(statusSeries.userId, user.id))
        .orderBy(desc(statusSeries.createdAt));
      return res.json({ success: true, data: rows });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/series", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const b = req.body || {};

      let sessionId = b.sessionId || null;
      if (!sessionId) {
        const [firstSession] = await db
          .select({ id: whatsappSessions.id })
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, user.id))
          .limit(1);
        sessionId = firstSession?.id || null;
      }

      const isBible =
        (b.category || "bible_bilingual") === "bible_bilingual" ||
        b.category === "bible_single";
      const normalizedStart = isBible
        ? normalizeBibleCursor(
            b.contentConfig?.startPosition || {
              book: b.contentConfig?.startBook || "Genesis",
              chapter: b.contentConfig?.startChapter || 1,
              verse: b.contentConfig?.startVerse || 1,
            }
          )
        : undefined;

      const [created] = await db
        .insert(statusSeries)
        .values({
          userId: user.id,
          sessionId,
          name: String(b.name || "Daily Bilingual Bible Verses").trim(),
          category: String(b.category || "bible_bilingual"),
          isActive: b.isActive !== false,
          postsPerDay: Math.max(1, Math.min(18, Number(b.postsPerDay || 6))),
          scheduleMode: b.scheduleMode === "fixed_times" ? "fixed_times" : "even_window",
          windowStart: String(b.windowStart || "07:00"),
          windowEnd: String(b.windowEnd || "21:00"),
          fixedTimes: Array.isArray(b.fixedTimes) ? b.fixedTimes : [],
          timezone: String(b.timezone || "Africa/Lagos"),
          activeDays: Array.isArray(b.activeDays) ? b.activeDays : [0, 1, 2, 3, 4, 5, 6],
          contentConfig: {
            bibleMode: b.contentConfig?.bibleMode || "sequential",
            bibleVersion: b.contentConfig?.bibleVersion || "KJV",
            ...(normalizedStart
              ? {
                  startPosition: normalizedStart,
                  currentPosition: normalizedStart,
                }
              : {}),
            translationLanguage: b.contentConfig?.translationLanguage || "Yoruba",
            translationLabel:
              b.contentConfig?.translationLabel ||
              ((b.contentConfig?.translationLanguage || "Yoruba") === "Yoruba"
                ? "Yoruba — Bibeli Mímọ́"
                : b.contentConfig?.translationLanguage),
            separatorStyle: b.contentConfig?.separatorStyle || "━━━━━━━━ ✝ ━━━━━━━━",
            headerLabel: b.contentConfig?.headerLabel || "Daily Word",
            footerText: b.contentConfig?.footerText || "",
            includeReflection: Boolean(b.contentConfig?.includeReflection),
            naturalMixEnabled: b.contentConfig?.naturalMixEnabled !== false,
            engagementPromptEvery: Number(b.contentConfig?.engagementPromptEvery ?? 3),
            dailyVarianceEnabled: b.contentConfig?.dailyVarianceEnabled !== false,
            engagementPreset: b.contentConfig?.engagementPreset || "engaged",
            prompt: b.contentConfig?.prompt || "",
            backgroundColors: Array.isArray(b.contentConfig?.backgroundColors)
              ? b.contentConfig.backgroundColors
              : undefined,
            fontStyle: Number(b.contentConfig?.fontStyle ?? 1),
            autoPublish: b.contentConfig?.autoPublish !== false,
          },
        })
        .returning();

      return res.status(201).json({ success: true, data: created });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.put("/api/status/series/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const [existing] = await db
        .select()
        .from(statusSeries)
        .where(and(eq(statusSeries.id, req.params.id), eq(statusSeries.userId, user.id)))
        .limit(1);
      if (!existing) return res.status(404).json({ success: false, error: "Series not found" });

      const b = req.body || {};
      let mergedConfig = b.contentConfig
        ? { ...(existing.contentConfig || {}), ...b.contentConfig }
        : existing.contentConfig;

      // If user explicitly updated startPosition or currentPosition, normalize & jump cursor
      if (b.contentConfig?.currentPosition?.book) {
        const norm = normalizeBibleCursor(b.contentConfig.currentPosition);
        mergedConfig = { ...(mergedConfig || {}), currentPosition: norm };
      } else if (b.contentConfig?.startPosition?.book) {
        const norm = normalizeBibleCursor(b.contentConfig.startPosition);
        mergedConfig = {
          ...(mergedConfig || {}),
          startPosition: norm,
          currentPosition: norm,
        };
      }

      const [updated] = await db
        .update(statusSeries)
        .set({
          name: b.name ?? existing.name,
          category: b.category ?? existing.category,
          isActive: b.isActive ?? existing.isActive,
          postsPerDay: b.postsPerDay
            ? Math.max(1, Math.min(18, Number(b.postsPerDay)))
            : existing.postsPerDay,
          scheduleMode: b.scheduleMode ?? existing.scheduleMode,
          windowStart: b.windowStart ?? existing.windowStart,
          windowEnd: b.windowEnd ?? existing.windowEnd,
          fixedTimes: Array.isArray(b.fixedTimes) ? b.fixedTimes : existing.fixedTimes,
          timezone: b.timezone ?? existing.timezone,
          activeDays: Array.isArray(b.activeDays) ? b.activeDays : existing.activeDays,
          contentConfig: mergedConfig,
          sessionId: b.sessionId ?? existing.sessionId,
          updatedAt: new Date(),
        })
        .where(eq(statusSeries.id, existing.id))
        .returning();
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.patch("/api/status/series/:id/toggle", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const [updated] = await db
        .update(statusSeries)
        .set({ isActive: Boolean(req.body?.isActive), updatedAt: new Date() })
        .where(and(eq(statusSeries.id, req.params.id), eq(statusSeries.userId, user.id)))
        .returning();
      if (!updated) return res.status(404).json({ success: false, error: "Series not found" });
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.delete("/api/status/series/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await db
        .delete(statusSeries)
        .where(and(eq(statusSeries.id, req.params.id), eq(statusSeries.userId, user.id)));
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/series/:id/preview", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const [series] = await db
        .select()
        .from(statusSeries)
        .where(and(eq(statusSeries.id, req.params.id), eq(statusSeries.userId, user.id)))
        .limit(1);
      if (!series) return res.status(404).json({ success: false, error: "Series not found" });
      const sample = await generateStatusForSeries(series, Math.floor(Math.random() * 7));
      return res.json({ success: true, data: sample });
    } catch (err: any) {
      return res.status(400).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/series/:id/populate-queue", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const count = Math.max(1, Math.min(12, Number(req.body?.count || 4)));
      const { populateSeriesQueue } = await import("../cron/status-scheduler.cron");
      const result = await populateSeriesQueue(req.params.id, user.id, count);
      return res.status(201).json({
        success: true,
        count: result.count,
        data: result.created,
      });
    } catch (err: any) {
      return res.status(400).json({ success: false, error: err?.message || "Failed to populate queue" });
    }
  });

  // ═══════════════════════════════════════════════════
  // MANUAL / SCHEDULED / AI POSTS, QUEUE & HISTORY
  // ═══════════════════════════════════════════════════
  app.get("/api/status/posts", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const rows = await db
        .select()
        .from(statusPosts)
        .where(eq(statusPosts.userId, user.id))
        .orderBy(desc(statusPosts.createdAt))
        .limit(100);
      return res.json({ success: true, data: rows });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/posts/generate-ai", requireAuth, async (req: Request, res: Response) => {
    try {
      const text = await generateCustomStatusDraft({
        prompt: String(req.body?.prompt || "Write an encouraging status message for today."),
        category: req.body?.category,
        translationLanguage: req.body?.translationLanguage || "Yoruba",
        channelId: req.body?.channelId || null,
      });
      return res.json({ success: true, data: { text } });
    } catch (err: any) {
      return res.status(400).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/posts", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const b = req.body || {};
      const contentText = String(b.contentText || "").trim();
      if (!contentText && !b.mediaUrl) {
        return res.status(400).json({ success: false, error: "Status text or media is required." });
      }

      let sessionId = b.sessionId || null;
      if (!sessionId) {
        const [first] = await db
          .select({ id: whatsappSessions.id })
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, user.id))
          .limit(1);
        sessionId = first?.id || null;
      }

      const publishNow = b.publishNow === true;
      const scheduledFor = b.scheduledFor ? new Date(b.scheduledFor) : null;
      const initialStatus = publishNow
        ? "posting"
        : scheduledFor && scheduledFor.getTime() > Date.now()
          ? "scheduled"
          : "draft";

      const [post] = await db
        .insert(statusPosts)
        .values({
          userId: user.id,
          sessionId,
          source: scheduledFor ? "scheduled" : "manual",
          contentText,
          contentHash: computeContentHash(contentText),
          mediaType: b.mediaType || "text",
          mediaUrl: b.mediaUrl || null,
          backgroundColor: b.backgroundColor || "#075E54",
          fontStyle: Number(b.fontStyle ?? 1),
          scheduledFor,
          status: initialStatus,
        })
        .returning();

      if (publishNow) {
        if (!sessionId) {
          const [failed] = await db
            .update(statusPosts)
            .set({
              status: "failed",
              errorMessage: "Connect your WhatsApp number via QR first.",
              updatedAt: new Date(),
            })
            .where(eq(statusPosts.id, post.id))
            .returning();
          return res.status(400).json({ success: false, error: failed.errorMessage, data: failed });
        }

        const sendRes =
          post.mediaType !== "text" && post.mediaUrl
            ? await dispatchMediaStatus(
                sessionId,
                user.id,
                {
                  mediaUrl: post.mediaUrl,
                  mediaType: post.mediaType === "video" ? "video" : "image",
                  caption: post.contentText,
                },
                { skipSpacing: true }
              )
            : await dispatchTextStatus(
                sessionId,
                user.id,
                {
                  text: post.contentText,
                  backgroundColor: post.backgroundColor || "#075E54",
                  font: post.fontStyle ?? 1,
                },
                { skipSpacing: true }
              );

        const [updated] = await db
          .update(statusPosts)
          .set({
            status: sendRes.success ? "posted" : "failed",
            postedAt: sendRes.success ? new Date() : null,
            providerUsed: sendRes.provider,
            providerMessageId: sendRes.messageId || null,
            errorMessage: sendRes.error || null,
            updatedAt: new Date(),
          })
          .where(eq(statusPosts.id, post.id))
          .returning();

        return res
          .status(sendRes.success ? 201 : 400)
          .json({ success: sendRes.success, error: sendRes.error, data: updated });
      }

      return res.status(201).json({ success: true, data: post });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/status/posts/:id/publish-now", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const [post] = await db
        .select()
        .from(statusPosts)
        .where(and(eq(statusPosts.id, req.params.id), eq(statusPosts.userId, user.id)))
        .limit(1);
      if (!post) return res.status(404).json({ success: false, error: "Post not found" });

      if (!post.sessionId) {
        return res.status(400).json({ success: false, error: "No WhatsApp session attached." });
      }

      const sendRes =
        post.mediaType !== "text" && post.mediaUrl
          ? await dispatchMediaStatus(
              post.sessionId,
              user.id,
              {
                mediaUrl: post.mediaUrl,
                mediaType: post.mediaType === "video" ? "video" : "image",
                caption: post.contentText,
              },
              { skipSpacing: true }
            )
          : await dispatchTextStatus(
              post.sessionId,
              user.id,
              {
                text: post.contentText,
                backgroundColor: post.backgroundColor || "#075E54",
                font: post.fontStyle ?? 1,
              },
              { skipSpacing: true }
            );

      const [updated] = await db
        .update(statusPosts)
        .set({
          status: sendRes.success ? "posted" : "failed",
          postedAt: sendRes.success ? new Date() : null,
          providerUsed: sendRes.provider,
          providerMessageId: sendRes.messageId || null,
          errorMessage: sendRes.error || null,
          updatedAt: new Date(),
        })
        .where(eq(statusPosts.id, post.id))
        .returning();

      return res
        .status(sendRes.success ? 200 : 400)
        .json({ success: sendRes.success, error: sendRes.error, data: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.put("/api/status/posts/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const b = req.body || {};
      const [updated] = await db
        .update(statusPosts)
        .set({
          ...(b.contentText !== undefined ? { contentText: String(b.contentText) } : {}),
          ...(b.backgroundColor !== undefined ? { backgroundColor: String(b.backgroundColor) } : {}),
          ...(b.scheduledFor !== undefined
            ? { scheduledFor: b.scheduledFor ? new Date(b.scheduledFor) : null }
            : {}),
          ...(b.status !== undefined ? { status: String(b.status) } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(statusPosts.id, req.params.id), eq(statusPosts.userId, user.id)))
        .returning();
      if (!updated) return res.status(404).json({ success: false, error: "Post not found" });
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.delete("/api/status/posts/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await db
        .delete(statusPosts)
        .where(and(eq(statusPosts.id, req.params.id), eq(statusPosts.userId, user.id)));
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });
}
