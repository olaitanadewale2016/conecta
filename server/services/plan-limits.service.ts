/**
 * Plan-based feature & multi-channel quota helper.
 * Reads the user's active subscription plan permissions (`channel`, `contacts`,
 * `automation`, etc.) with safe defaults for Free-tier accounts.
 */

import { db } from "../db";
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
