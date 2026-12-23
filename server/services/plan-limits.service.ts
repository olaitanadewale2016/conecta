/**
 * Plan-based feature & multi-channel quota helper.
 * Reads the user's active subscription plan permissions (`channel`, `contacts`,
 * `automation`, etc.) with safe defaults for Free-tier accounts.
 */

import { db, pool } from "../db";
import { channels, plans, subscriptions, whatsappSessions } from "@shared/schema";
import { and, desc, eq } from "drizzle-orm";

export interface ChannelQuotaResult {
  allowed: boolean;
  currentCount: number;
  limit: number | null; // null = unlimited
  isUnlimited: boolean;
  planName: string;
  upgradeRequired: boolean;
  message?: string;
}

function parseLimit(raw: unknown, fallback: number): { limit: number | null; isUnlimited: boolean } {
  if (raw === undefined || raw === null || raw === "") {
    return { limit: fallback, isUnlimited: false };
  }
  const str = String(raw).trim().toLowerCase();
  if (str === "unlimited" || str === "-1" || str === "infinity") {
    return { limit: null, isUnlimited: true };
  }
  const n = parseInt(str, 10);
  if (!Number.isFinite(n) || n <= 0) {
    return { limit: fallback, isUnlimited: false };
  }
  return { limit: n, isUnlimited: false };
}

export async function getUserActivePlan(userId: string): Promise<{
  id: string | null;
  name: string;
  permissions: Record<string, any>;
}> {
  // 1. Active subscription for this user
  const activeSubs = await db
    .select({
      planId: subscriptions.planId,
      planName: plans.name,
      permissions: plans.permissions,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(subscriptions.planId, plans.id))
    .where(and(eq(subscriptions.userId, userId), eq(subscriptions.status, "active")))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  if (activeSubs[0]) {
    return {
      id: activeSubs[0].planId,
      name: activeSubs[0].planName,
      permissions: (activeSubs[0].permissions as Record<string, any>) || {},
    };
  }

  // 2. Fallback to the Free plan row if present
  const [freePlan] = await db
    .select({
      id: plans.id,
      name: plans.name,
      permissions: plans.permissions,
    })
    .from(plans)
    .where(eq(plans.name, "Free"))
    .limit(1);

  if (freePlan) {
    return {
      id: freePlan.id,
      name: freePlan.name,
      permissions: (freePlan.permissions as Record<string, any>) || {},
    };
  }

  return {
    id: null,
    name: "Free",
    permissions: { channel: "1" },
  };
}

export async function checkUserChannelQuota(
  userId: string,
  userRole?: string | null
): Promise<ChannelQuotaResult> {
  // Superadmin bypasses tenant plan quotas
  if (userRole === "superadmin") {
    const existingChannels = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.createdBy, userId));
    return {
      allowed: true,
      currentCount: existingChannels.length,
      limit: null,
      isUnlimited: true,
      planName: "Superadmin",
      upgradeRequired: false,
    };
  }

  const plan = await getUserActivePlan(userId);
  const { limit, isUnlimited } = parseLimit(plan.permissions?.channel, 1);

  // Count distinct user channels (manual API + auto-linked QR channels)
  const existingChannels = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.createdBy, userId));

  // Also count unlinked QR sessions so users can't bypass limits with pending QR rows
  const unlinkedSessions = await db
    .select({ id: whatsappSessions.id, channelId: whatsappSessions.channelId })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, userId));

  const linkedChannelIds = new Set(existingChannels.map((c) => c.id));
  const extraPendingSessions = unlinkedSessions.filter(
    (s) => !s.channelId || !linkedChannelIds.has(s.channelId)
  ).length;

  const currentCount = existingChannels.length + extraPendingSessions;

  if (isUnlimited || limit === null) {
    return {
      allowed: true,
      currentCount,
      limit: null,
      isUnlimited: true,
      planName: plan.name,
      upgradeRequired: false,
    };
  }

  const allowed = currentCount < limit;
  return {
    allowed,
    currentCount,
    limit,
    isUnlimited: false,
    planName: plan.name,
    upgradeRequired: !allowed,
    message: allowed
      ? undefined
      : `Your ${plan.name} plan allows up to ${limit} WhatsApp channel${limit === 1 ? "" : "s"}. Upgrade your plan to connect more numbers.`,
  };
}

// ─── Monthly AI Lead Agent Discovery Quota ──────────────────────────────────
export interface LeadAgentQuotaResult {
  allowed: boolean;
  usedThisMonth: number;
  limit: number | null; // null = unlimited
  remaining: number | null;
  isUnlimited: boolean;
  planName: string;
  upgradeRequired: boolean;
  message?: string;
}

let leadUsageTableReady = false;
async function ensureLeadUsageTable() {
  if (leadUsageTableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_agent_usage_logs (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR NOT NULL,
      query TEXT DEFAULT '',
      location TEXT DEFAULT '',
      leads_returned INTEGER DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
  `);
  leadUsageTableReady = true;
}

function parseLeadLimit(raw: unknown, planName: string): { limit: number | null; isUnlimited: boolean } {
  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    const str = String(raw).trim().toLowerCase();
    if (str === "unlimited" || str === "-1" || str === "infinity") {
      return { limit: null, isUnlimited: true };
    }
    const n = parseInt(str, 10);
    if (Number.isFinite(n) && n >= 0) {
      return { limit: n, isUnlimited: false };
    }
  }
  const lower = String(planName || "").toLowerCase();
  if (lower.includes("enterprise")) return { limit: null, isUnlimited: true };
  if (lower === "free") return { limit: 0, isUnlimited: false };
  return { limit: 5, isUnlimited: false };
}

export async function checkUserLeadAgentQuota(
  userId: string,
  userRole?: string | null
): Promise<LeadAgentQuotaResult> {
  await ensureLeadUsageTable();

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM lead_agent_usage_logs
     WHERE user_id = $1 AND created_at >= date_trunc('month', NOW())`,
    [userId]
  );
  const usedThisMonth = Number(countRes.rows[0]?.cnt || 0);

  if (userRole === "superadmin") {
    return {
      allowed: true,
      usedThisMonth,
      limit: null,
      remaining: null,
      isUnlimited: true,
      planName: "Superadmin",
      upgradeRequired: false,
    };
  }

  const plan = await getUserActivePlan(userId);
  const { limit, isUnlimited } = parseLeadLimit(plan.permissions?.leadRequestsPerMonth, plan.name);

  if (isUnlimited || limit === null) {
    return {
      allowed: true,
      usedThisMonth,
      limit: null,
      remaining: null,
      isUnlimited: true,
      planName: plan.name,
      upgradeRequired: false,
    };
  }

  if (limit === 0) {
    return {
      allowed: false,
      usedThisMonth,
      limit: 0,
      remaining: 0,
      isUnlimited: false,
      planName: plan.name,
      upgradeRequired: true,
      message: `Your ${plan.name} plan does not include AI Lead Generation. Upgrade to Professional or Enterprise to unlock it.`,
    };
  }

  const remaining = Math.max(0, limit - usedThisMonth);
  const allowed = usedThisMonth < limit;
  return {
    allowed,
    usedThisMonth,
    limit,
    remaining,
    isUnlimited: false,
    planName: plan.name,
    upgradeRequired: !allowed,
    message: allowed
      ? undefined
      : `Monthly AI Lead Generation limit reached (${usedThisMonth}/${limit} searches used on ${plan.name}). Upgrade to Enterprise for unlimited monthly lead searches.`,
  };
}

export async function recordLeadAgentRequest(
  userId: string,
  query: string,
  location: string,
  leadsReturned: number
): Promise<void> {
  await ensureLeadUsageTable();
  await pool.query(
    `INSERT INTO lead_agent_usage_logs (user_id, query, location, leads_returned)
     VALUES ($1, $2, $3, $4)`,
    [userId, query.slice(0, 200), location.slice(0, 120), leadsReturned]
  );
}
