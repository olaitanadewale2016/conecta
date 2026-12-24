/**
 * Anti-Flag & Account Safety Guardrails for unofficial WhatsApp Web sessions
 * (Baileys / Evolution / WAHA).
 *
 * NOTE: No unofficial WhatsApp Web client can guarantee 0% ban risk if an
 * account sends spam or receives user reports. These safeguards enforce
 * conservative warm-up caps, human-like randomized jitter, quiet hours,
 * typing indicators, cooldown pauses, and circuit-breaking on warnings.
 */

import { db } from "../../db";
import { statusProviderSettings, whatsappSessions, contacts } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import crypto from "crypto";

export interface SafetyConfig {
  activeProvider: "baileys" | "evolution" | "waha" | "cloud_api";
  baseUrl: string;
  apiKey: string;
  webhookSecret: string;
  allowPerChannelOverride: boolean;
  enableWarmupMode: boolean;
  enableTypingSimulation: boolean;
  enableSchedulingJitter: boolean;
  maxDailyStatusPostsPerUser: number;
  maxDailyMessagesPerSession: number;
  minStatusIntervalMinutes: number;
  campaignSendDelayMinMs: number;
  campaignSendDelayMaxMs: number;
  cooldownEveryNMessages: number;
  cooldownPauseSeconds: number;
  quietHoursStart: string;
  quietHoursEnd: string;
  isEnabled: boolean;
}

export const DEFAULT_SAFETY_CONFIG: SafetyConfig = {
  activeProvider: "baileys",
  baseUrl: "",
  apiKey: "",
  webhookSecret: "",
  allowPerChannelOverride: true,
  enableWarmupMode: true,
  enableTypingSimulation: true,
  enableSchedulingJitter: true,
  maxDailyStatusPostsPerUser: 18,
  maxDailyMessagesPerSession: 400,
  minStatusIntervalMinutes: 40,
  campaignSendDelayMinMs: 3500,
  campaignSendDelayMaxMs: 8500,
  cooldownEveryNMessages: 20,
  cooldownPauseSeconds: 45,
  quietHoursStart: "22:30",
  quietHoursEnd: "06:00",
  isEnabled: true,
};

export async function getStatusProviderSettings(): Promise<SafetyConfig> {
  try {
    const [row] = await db.select().from(statusProviderSettings).limit(1);
    if (!row) return { ...DEFAULT_SAFETY_CONFIG };
    return {
      activeProvider: (row.activeProvider as SafetyConfig["activeProvider"]) || "baileys",
      baseUrl: row.baseUrl || "",
      apiKey: row.apiKey || "",
      webhookSecret: row.webhookSecret || "",
      allowPerChannelOverride: row.allowPerChannelOverride ?? true,
      enableWarmupMode: row.enableWarmupMode ?? true,
      enableTypingSimulation: row.enableTypingSimulation ?? true,
      enableSchedulingJitter: row.enableSchedulingJitter ?? true,
      maxDailyStatusPostsPerUser: row.maxDailyStatusPostsPerUser ?? 12,
      maxDailyMessagesPerSession: row.maxDailyMessagesPerSession ?? 400,
      minStatusIntervalMinutes: row.minStatusIntervalMinutes ?? 30,
      campaignSendDelayMinMs: row.campaignSendDelayMinMs ?? 3500,
      campaignSendDelayMaxMs: row.campaignSendDelayMaxMs ?? 8500,
      cooldownEveryNMessages: row.cooldownEveryNMessages ?? 20,
      cooldownPauseSeconds: row.cooldownPauseSeconds ?? 45,
      quietHoursStart: row.quietHoursStart || "22:30",
      quietHoursEnd: row.quietHoursEnd || "06:00",
      isEnabled: row.isEnabled ?? true,
    };
  } catch {
    return { ...DEFAULT_SAFETY_CONFIG };
  }
}

/**
 * Computes safe daily limits based on account connection age ("warm-up ramp").
 * Brand-new QR-linked sessions are throttled to mimic organic human usage.
 */
export function getWarmupLimits(
  firstConnectedAt: Date | null | undefined,
  config: SafetyConfig,
  throttledUntil?: Date | null
): {
  maxMessages: number;
  maxStatuses: number;
  minIntervalMinutes: number;
  stage: string;
  isThrottled: boolean;
} {
  const isThrottled = Boolean(
    throttledUntil && new Date(throttledUntil).getTime() > Date.now()
  );
  const applyThrottle = (val: number) =>
    isThrottled ? Math.max(1, Math.floor(val * 0.5)) : val;

  if (!config.enableWarmupMode) {
    return {
      maxMessages: applyThrottle(config.maxDailyMessagesPerSession),
      maxStatuses: applyThrottle(config.maxDailyStatusPostsPerUser),
      minIntervalMinutes: Math.max(30, config.minStatusIntervalMinutes || 40),
      stage: isThrottled ? "Auto-Throttled (50% safe mode)" : "Mature (Warm-up disabled)",
      isThrottled,
    };
  }

  const ageMs = firstConnectedAt ? Date.now() - new Date(firstConnectedAt).getTime() : 0;
  const ageDays = Math.max(0, Math.floor(ageMs / (1000 * 60 * 60 * 24)));

  let baseMaxMessages: number;
  let baseMaxStatuses: number;
  let minIntervalMinutes: number;
  let stage: string;

  // Gradually ramp BOTH outbound DM and Status limits on newly linked QR sessions
  // to avoid triggering WhatsApp's automated anti-spam review.
  if (ageDays < 3) {
    baseMaxMessages = Math.min(8, config.maxDailyMessagesPerSession);
    baseMaxStatuses = Math.min(4, config.maxDailyStatusPostsPerUser);
    minIntervalMinutes = Math.max(90, config.minStatusIntervalMinutes || 90);
    stage = `Warm-up Day ${ageDays + 1} (New Session)`;
  } else if (ageDays < 7) {
    baseMaxMessages = Math.min(20, config.maxDailyMessagesPerSession);
    baseMaxStatuses = Math.min(6, config.maxDailyStatusPostsPerUser);
    minIntervalMinutes = Math.max(60, config.minStatusIntervalMinutes || 60);
    stage = `Warm-up Day ${ageDays + 1}`;
  } else if (ageDays < 14) {
    baseMaxMessages = Math.min(50, config.maxDailyMessagesPerSession);
    baseMaxStatuses = Math.min(9, config.maxDailyStatusPostsPerUser);
    minIntervalMinutes = Math.max(45, config.minStatusIntervalMinutes || 45);
    minIntervalMinutes = Math.max(30, config.minStatusIntervalMinutes || 30);
    stage = "Warm-up Week 2";
  } else if (ageDays < 30) {
    baseMaxMessages = Math.min(250, config.maxDailyMessagesPerSession);
    baseMaxStatuses = Math.min(12, config.maxDailyStatusPostsPerUser);
    minIntervalMinutes = Math.max(30, config.minStatusIntervalMinutes || 30);
    stage = "Warm-up Month 1";
  } else {
    baseMaxMessages = config.maxDailyMessagesPerSession;
    baseMaxStatuses = config.maxDailyStatusPostsPerUser;
    minIntervalMinutes = Math.max(30, config.minStatusIntervalMinutes || 30);
    stage = "Mature Session";
  }

  return {
    maxMessages: applyThrottle(baseMaxMessages),
    maxStatuses: applyThrottle(baseMaxStatuses),
    minIntervalMinutes: isThrottled ? Math.max(minIntervalMinutes, 90) : minIntervalMinutes,
    stage: isThrottled ? `${stage} • Auto-Throttled (48h)` : stage,
    isThrottled,
  };
}

export function getTodayUtcDateString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Checks whether a session is allowed to send a DM or Status right now.
 * Automatically resets daily counters at midnight UTC.
 */
export async function checkSessionRateLimit(
  sessionId: string,
  kind: "message" | "status",
  config?: SafetyConfig,
  opts?: { skipSpacing?: boolean }
): Promise<{ allowed: boolean; reason?: string; remaining?: number; stage?: string }> {
  const cfg = config || (await getStatusProviderSettings());
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { allowed: false, reason: "WhatsApp session not found" };
  }

  if (session.pausedUntil && new Date(session.pausedUntil).getTime() > Date.now()) {
    return {
      allowed: false,
      reason: `Safety circuit-breaker paused this session until ${new Date(
        session.pausedUntil
      ).toISOString()}`,
    };
  }

  const today = getTodayUtcDateString();
  let messagesSent = session.dailyMessagesSent || 0;
  let statusesSent = session.dailyStatusesSent || 0;

  if (session.dailyResetDate !== today) {
    messagesSent = 0;
    statusesSent = 0;
    await db
      .update(whatsappSessions)
      .set({
        dailyMessagesSent: 0,
        dailyStatusesSent: 0,
        dailyResetDate: today,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, sessionId));
  }

  const limits = getWarmupLimits(session.firstConnectedAt, cfg, session.throttledUntil);
  if (kind === "status") {
    if (statusesSent >= limits.maxStatuses) {
      return {
        allowed: false,
        reason: `Daily safe status limit reached (${statusesSent}/${limits.maxStatuses} — ${limits.stage}).`,
        remaining: 0,
        stage: limits.stage,
      };
    }
    // Cross-series anti-burst spacing check (skipped when user explicitly clicks "Post Now")
    if (!opts?.skipSpacing && session.lastStatusPostedAt) {
      const elapsedMin =
        (Date.now() - new Date(session.lastStatusPostedAt).getTime()) / (60 * 1000);
      if (elapsedMin < limits.minIntervalMinutes) {
        const waitMin = Math.ceil(limits.minIntervalMinutes - elapsedMin);
        return {
          allowed: false,
          reason: `Safe spacing guard active — wait ${waitMin}m before next status (${limits.minIntervalMinutes}m minimum).`,
          remaining: limits.maxStatuses - statusesSent,
          stage: limits.stage,
        };
      }
    }
    return {
      allowed: true,
      remaining: limits.maxStatuses - statusesSent,
      stage: limits.stage,
    };
  }

  // Chat / business messages are never hard-blocked by daily warm-up caps.
  // Anti-flag protection stays active quietly via typing simulation, pacing mutex,
  // STOP opt-out tracking, and circuit-breaker pauses on real WhatsApp rate-limit errors.
  return {
    allowed: true,
    remaining: Math.max(0, limits.maxMessages - messagesSent),
    stage: limits.stage,
  };
}

export async function recordSessionSendSuccess(
  sessionId: string,
  kind: "message" | "status"
): Promise<void> {
  const today = getTodayUtcDateString();
  if (kind === "status") {
    await db
      .update(whatsappSessions)
      .set({
        dailyStatusesSent: sql`CASE WHEN ${whatsappSessions.dailyResetDate} = ${today} THEN ${whatsappSessions.dailyStatusesSent} + 1 ELSE 1 END`,
        dailyResetDate: today,
        lastStatusPostedAt: new Date(),
        consecutiveErrors: 0,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, sessionId));
  } else {
    await db
      .update(whatsappSessions)
      .set({
        dailyMessagesSent: sql`CASE WHEN ${whatsappSessions.dailyResetDate} = ${today} THEN ${whatsappSessions.dailyMessagesSent} + 1 ELSE 1 END`,
        dailyResetDate: today,
        consecutiveErrors: 0,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, sessionId));
  }
}

/** Tracks positive trust signal: someone replied directly to a posted status. */
export async function recordStatusReplyReceived(sessionId: string): Promise<void> {
  try {
    await db
      .update(whatsappSessions)
      .set({
        engagementRepliesCount: sql`${whatsappSessions.engagementRepliesCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, sessionId));
  } catch {
    // Non-fatal metric update
  }
}

/**
 * Exponential cooldown circuit breaker + 48-hour auto-throttle:
 * slows daily capacity to 50% after rate-limit signals so the account recovers safely.
 */
export async function recordSessionSendError(
  sessionId: string,
  errorMessage: string,
  opts?: { rateLimited?: boolean; loggedOut?: boolean }
): Promise<void> {
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);
  if (!session) return;

  if (opts?.loggedOut) {
    await db
      .update(whatsappSessions)
      .set({
        status: "disconnected",
        qrCode: null,
        lastError: "WhatsApp session logged out or revoked. Please reconnect via QR.",
        consecutiveErrors: (session.consecutiveErrors || 0) + 1,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, sessionId));
    return;
  }

  const nextErrors = (session.consecutiveErrors || 0) + 1;
  let pausedUntil: Date | null = session.pausedUntil || null;
  let throttledUntil: Date | null = session.throttledUntil || null;

  if (opts?.rateLimited) {
    // Pause 2h immediately + auto-throttle 50% capacity for 48h
    pausedUntil = new Date(Date.now() + 2 * 60 * 60 * 1000);
    throttledUntil = new Date(Date.now() + 48 * 60 * 60 * 1000);
  } else if (nextErrors >= 5) {
    pausedUntil = new Date(Date.now() + 30 * 60 * 1000);
    throttledUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
  }

  await db
    .update(whatsappSessions)
    .set({
      consecutiveErrors: nextErrors,
      lastError: errorMessage.slice(0, 500),
      pausedUntil,
      throttledUntil,
      ...(opts?.rateLimited || nextErrors >= 5 ? { status: "paused" } : {}),
      updatedAt: new Date(),
    })
    .where(eq(whatsappSessions.id, sessionId));
}

/** Returns a random delay in ms using a natural spread between min and max. */
export function getRandomDelayMs(minMs: number, maxMs: number): number {
  const lo = Math.max(500, Math.min(minMs, maxMs));
  const hi = Math.max(lo, maxMs);
  // Triangular distribution (average of 2 randoms) feels more human than flat uniform
  const t = (Math.random() + Math.random()) / 2;
  return Math.round(lo + t * (hi - lo));
}

/** Natural typing simulation duration proportional to message length (1.1s – 4.2s). */
export function getTypingDurationMs(text: string): number {
  const len = (text || "").length;
  const base = 900 + Math.min(len * 22, 2800);
  const jitter = Math.floor(Math.random() * 550);
  return Math.min(4200, base + jitter);
}

/**
 * Adds organic jitter (±4 to ±12 min, clamped to <= 25% of slot interval)
 * so high-frequency status posts never fire at exact robotic timestamps.
 */
export function applySchedulingJitter(
  baseDate: Date,
  enabled: boolean,
  intervalMinutes = 60
): Date {
  if (!enabled) return baseDate;
  const maxOffsetMin = Math.max(4, Math.min(12, Math.floor(intervalMinutes * 0.25)));
  const offsetSeconds = Math.floor((Math.random() * 2 - 1) * maxOffsetMin * 60);
  return new Date(baseDate.getTime() + offsetSeconds * 1000);
}

export function isTimeInQuietHours(
  hhmm: string,
  quietStart?: string | null,
  quietEnd?: string | null
): boolean {
  if (!quietStart || !quietEnd) return false;
  const toMin = (v: string) => {
    const [h, m] = v.split(":").map((n) => parseInt(n, 10));
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const cur = toMin(hhmm);
  const start = toMin(quietStart);
  const end = toMin(quietEnd);
  if (start === end) return false;
  if (start < end) {
    return cur >= start && cur < end;
  }
  // Wraps midnight (e.g. 22:30 -> 06:00)
  return cur >= start || cur < end;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Simple AES-256-GCM encryption for Baileys auth state stored in Postgres ──

function getEncryptionKey(): Buffer {
  const secret =
    process.env.SESSION_SECRET ||
    process.env.WA_AUTH_SECRET ||
    "whatsway-baileys-default-secret-change-in-env";
  return crypto.createHash("sha256").update(secret).digest();
}

export function encryptAuthState(plainJson: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJson, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptAuthState(encoded: string): string {
  const key = getEncryptionKey();
  const raw = Buffer.from(encoded, "base64");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/**
 * Fetches up to 250 user contact JIDs (excluding invalid numbers) so Baileys
 * status@broadcast deliveries reliably reach the user's WhatsApp contacts.
 */
export async function getStatusRecipientJidsForUser(userId: string): Promise<string[]> {
  try {
    const rows = await db
      .select({ phone: contacts.phone })
      .from(contacts)
      .where(eq(contacts.createdBy, userId))
      .limit(250);
    const seen = new Set<string>();
    const jids: string[] = [];
    for (const r of rows) {
      const digits = String(r.phone || "").replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15 && !seen.has(digits)) {
        seen.add(digits);
        jids.push(`${digits}@s.whatsapp.net`);
      }
    }
    return jids;
  } catch {
    return [];
  }
}

export function computeContentHash(text: string): string {
  return crypto
    .createHash("sha256")
    .update(String(text || "").trim().toLowerCase().replace(/\s+/g, " "))
    .digest("hex");
}

// Per-session in-process send queue so rapid requests never fire concurrently
const sessionSendLocks = new Map<string, Promise<any>>();

// Anti-ban runtime trackers (scoped per session)
const sessionLastDmAt = new Map<string, number>();
const sessionBurstCounter = new Map<string, number>();
const sessionOptOuts = new Map<string, Set<string>>();
const sessionRecentHashes = new Map<string, Map<string, number>>(); // key: `${jid}:${hash}` -> timestampMs
const sessionValidJidCache = new Map<string, Map<string, { exists: boolean; checkedAt: number }>>();

const OPT_OUT_REGEX = /^(stop|unsubscribe|opt\s*out|cancel\s*messages?|do\s*not\s*message)$/i;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const JID_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function markRecipientOptOutIfKeyword(sessionId: string, phoneDigits: string, text: string): boolean {
  const clean = String(text || "").trim();
  if (!OPT_OUT_REGEX.test(clean)) return false;
  let set = sessionOptOuts.get(sessionId);
  if (!set) {
    set = new Set<string>();
    sessionOptOuts.set(sessionId, set);
  }
  set.add(String(phoneDigits || "").replace(/\D/g, ""));
  return true;
}

export function isRecipientOptedOut(sessionId: string, phoneDigits: string): boolean {
  const set = sessionOptOuts.get(sessionId);
  if (!set) return false;
  return set.has(String(phoneDigits || "").replace(/\D/g, ""));
}

/** Prevents accidental duplicate/loop blasts to the same recipient within 10 minutes. */
export function isDuplicateOutboundMessage(
  sessionId: string,
  recipientJid: string,
  text: string
): boolean {
  const hash = computeContentHash(text);
  const key = `${recipientJid}:${hash}`;
  let bucket = sessionRecentHashes.get(sessionId);
  if (!bucket) {
    bucket = new Map<string, number>();
    sessionRecentHashes.set(sessionId, bucket);
  }
  const now = Date.now();
  // Light cleanup
  if (bucket.size > 500) {
    for (const [k, ts] of bucket.entries()) {
      if (now - ts > DUPLICATE_WINDOW_MS) bucket.delete(k);
    }
  }
  const last = bucket.get(key);
  if (last && now - last < DUPLICATE_WINDOW_MS) {
    return true;
  }
  return false;
}

export function recordOutboundMessageHash(
  sessionId: string,
  recipientJid: string,
  text: string
): void {
  const hash = computeContentHash(text);
  let bucket = sessionRecentHashes.get(sessionId);
  if (!bucket) {
    bucket = new Map<string, number>();
    sessionRecentHashes.set(sessionId, bucket);
  }
  bucket.set(`${recipientJid}:${hash}`, Date.now());
}

/** Cached check against WhatsApp servers so we never blast invalid/dead numbers. */
export function getCachedJidExists(sessionId: string, phoneDigits: string): boolean | null {
  const bucket = sessionValidJidCache.get(sessionId);
  const entry = bucket?.get(phoneDigits);
  if (!entry) return null;
  if (Date.now() - entry.checkedAt > JID_CACHE_TTL_MS) {
    bucket?.delete(phoneDigits);
    return null;
  }
  return entry.exists;
}

export function setCachedJidExists(sessionId: string, phoneDigits: string, exists: boolean): void {
  let bucket = sessionValidJidCache.get(sessionId);
  if (!bucket) {
    bucket = new Map();
    sessionValidJidCache.set(sessionId, bucket);
  }
  if (bucket.size > 2000) bucket.clear();
  bucket.set(phoneDigits, { exists, checkedAt: Date.now() });
}

/**
 * Enforces randomized inter-message pacing (campaignSendDelayMinMs..MaxMs)
 * plus a cooldown pause every N consecutive outbound DMs so Baileys never
 * bursts messages like a spam bot.
 */
export async function enforceOutboundDmPacing(
  sessionId: string,
  config: SafetyConfig
): Promise<void> {
  const now = Date.now();
  const lastAt = sessionLastDmAt.get(sessionId) || 0;
  const elapsed = now - lastAt;
  const targetGap = getRandomDelayMs(
    config.campaignSendDelayMinMs || 3500,
    config.campaignSendDelayMaxMs || 8500
  );

  if (lastAt > 0 && elapsed < targetGap) {
    await sleep(targetGap - elapsed);
  }

  const count = (sessionBurstCounter.get(sessionId) || 0) + 1;
  const everyN = Math.max(5, config.cooldownEveryNMessages || 20);
  if (count >= everyN) {
    sessionBurstCounter.set(sessionId, 0);
    const pauseMs = Math.max(10, config.cooldownPauseSeconds || 45) * 1000;
    const jitterMs = Math.floor(Math.random() * 8000);
    console.log(`[AntiBan:${sessionId}] Cooling down for ${Math.round((pauseMs + jitterMs) / 1000)}s after ${count} DMs`);
    await sleep(pauseMs + jitterMs);
  } else {
    sessionBurstCounter.set(sessionId, count);
  }

  sessionLastDmAt.set(sessionId, Date.now());
}

export async function runWithSessionMutex<T>(
  sessionId: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = sessionSendLocks.get(sessionId) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  sessionSendLocks.set(sessionId, previous.then(() => next));
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (sessionSendLocks.get(sessionId) === next) {
      sessionSendLocks.delete(sessionId);
    }
  }
}
