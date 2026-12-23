/**
 * Unified WhatsApp Transport Dispatcher.
 * Resolves the effective provider (global admin toggle + optional per-channel
 * override) and routes Status & Messaging calls to Baileys (default free),
 * Evolution API v2, WAHA Core, or Official Meta Cloud API.
 */

import { db } from "../../db";
import { channels, whatsappSessions } from "@shared/schema";
import { and, desc, eq } from "drizzle-orm";
import {
  checkSessionRateLimit,
  getStatusProviderSettings,
  getStatusRecipientJidsForUser,
  recordSessionSendError,
  recordSessionSendSuccess,
} from "./anti-ban-safety";
import {
  checkBaileysWhatsAppNumbers,
  getBaileysLiveState,
  sendBaileysLocationMessage,
  sendBaileysMediaMessage,
  sendBaileysMediaStatus,
  sendBaileysPollMessage,
  sendBaileysTextMessage,
  sendBaileysTextStatus,
} from "./baileys.adapter";
import {
  evolutionSendMedia,
  evolutionSendStatus,
  evolutionSendText,
} from "./evolution-api.adapter";
import {
  wahaSendMediaStatus,
  wahaSendText,
  wahaSendTextStatus,
} from "./waha.adapter";
import {
  SendLocationPayload,
  SendMediaPayload,
  SendMediaStatusPayload,
  SendPollPayload,
  SendTextPayload,
  SendTextStatusPayload,
  TransportSendResult,
  WhatsAppTransportProvider,
} from "./transport-provider.interface";

export async function resolveEffectiveProvider(
  channelId?: string | null
): Promise<WhatsAppTransportProvider> {
  const settings = await getStatusProviderSettings();

  if (settings.allowPerChannelOverride && channelId) {
    const [ch] = await db
      .select({ transportProvider: channels.transportProvider })
      .from(channels)
      .where(eq(channels.id, channelId))
      .limit(1);
    const override = ch?.transportProvider;
    if (
      override === "baileys" ||
      override === "evolution" ||
      override === "waha" ||
      override === "cloud_api"
    ) {
      return override;
    }
  }

  return settings.activeProvider || "baileys";
}

export async function verifyWhatsAppNumbersForChannel(
  channel: { id?: string | null; createdBy?: string | null; transportProvider?: string | null },
  phones: string[]
): Promise<{
  connected: boolean;
  provider: WhatsAppTransportProvider;
  results: Record<string, { exists: boolean; normalizedPhone: string }>;
}> {
  const effective = await resolveEffectiveProvider(channel?.id);
  if (effective === "baileys") {
    const session = await getActiveBaileysSessionForChannel(channel);
    if (!session) {
      return { connected: false, provider: effective, results: {} };
    }
    const res = await checkBaileysWhatsAppNumbers(session.id, phones);
    return { ...res, provider: effective };
  }
  return { connected: false, provider: effective, results: {} };
}

export function formatMetaMessageResponse(
  to: string,
  messageId?: string,
  provider: WhatsAppTransportProvider = "baileys"
) {
  const digits = String(to || "").replace(/\D/g, "");
  return {
    messaging_product: "whatsapp",
    contacts: [{ input: digits, wa_id: digits }],
    messages: [{ id: messageId || `${provider}_${Date.now()}` }],
    _sentVia: provider,
  };
}

/**
 * Resolves a connected Baileys session for a given WhatsWay channel so ALL
 * flows (Inbox, AI auto-reply, Campaigns, Automations, REST API v1) reuse
 * the user's QR-linked Baileys session automatically.
 * Returns null if admin switched back to `cloud_api` or no Baileys session is connected.
 */
export async function getActiveBaileysSessionForChannel(channel?: {
  id?: string | null;
  createdBy?: string | null;
} | null): Promise<{ id: string; userId: string; instanceName: string; phoneNumber: string | null } | null> {
  const settings = await getStatusProviderSettings();
  if (!settings.isEnabled) return null;

  const effective = await resolveEffectiveProvider(channel?.id);
  if (effective !== "baileys") return null;

  // 1. Exact channel link
  if (channel?.id) {
    const [direct] = await db
      .select({
        id: whatsappSessions.id,
        userId: whatsappSessions.userId,
        instanceName: whatsappSessions.instanceName,
        phoneNumber: whatsappSessions.phoneNumber,
        status: whatsappSessions.status,
      })
      .from(whatsappSessions)
      .where(
        and(
          eq(whatsappSessions.channelId, channel.id),
          eq(whatsappSessions.providerType, "baileys")
        )
      )
      .orderBy(desc(whatsappSessions.lastConnectedAt))
      .limit(1);

    if (direct) {
      const live = getBaileysLiveState(direct.id);
      if ((live?.status ?? direct.status) === "connected") {
        return {
          id: direct.id,
          userId: direct.userId,
          instanceName: direct.instanceName,
          phoneNumber: live?.phoneNumber ?? direct.phoneNumber,
        };
      }
    }
  }

  // 2. Fallback to the channel owner's connected Baileys session
  if (channel?.createdBy) {
    const ownerSessions = await db
      .select({
        id: whatsappSessions.id,
        userId: whatsappSessions.userId,
        instanceName: whatsappSessions.instanceName,
        phoneNumber: whatsappSessions.phoneNumber,
        status: whatsappSessions.status,
      })
      .from(whatsappSessions)
      .where(
        and(
          eq(whatsappSessions.userId, channel.createdBy),
          eq(whatsappSessions.providerType, "baileys")
        )
      )
      .orderBy(desc(whatsappSessions.lastConnectedAt));

    for (const s of ownerSessions) {
      const live = getBaileysLiveState(s.id);
      if ((live?.status ?? s.status) === "connected") {
        return {
          id: s.id,
          userId: s.userId,
          instanceName: s.instanceName,
          phoneNumber: live?.phoneNumber ?? s.phoneNumber,
        };
      }
    }
  }

  return null;
}

/**
 * Extracts 2-12 unique quick-reply button labels from a template so Baileys
 * can send them as a native clickable WhatsApp Poll (iOS/Android supported).
 * Returns [] if fewer than 2 quick-reply buttons exist (WhatsApp polls require >= 2).
 */
export function extractQuickReplyButtonsForPoll(
  template: { buttons?: any[] | null } | null | undefined
): string[] {
  const buttons = Array.isArray(template?.buttons) ? template!.buttons : [];
  if (buttons.length === 0) return [];

  const labels: string[] = [];
  for (const btn of buttons) {
    const type = String(btn?.type || "").toUpperCase();
    const hasLinkOrPhone = Boolean(
      (type === "URL" && btn?.url) ||
        ((type === "PHONE_NUMBER" || type === "CALL") && (btn?.phone_number || btn?.phoneNumber)) ||
        (type === "COPY_CODE" && (btn?.example || btn?.code))
    );
    if (hasLinkOrPhone) continue;
    const label = String(btn?.text || btn?.title || btn?.label || "").trim().slice(0, 100);
    if (label && !labels.includes(label)) {
      labels.push(label);
    }
  }

  return labels.length >= 2 ? labels.slice(0, 12) : [];
}

/**
 * Renders a WhatsApp template (header + body + footer) with variables into
 * clean plain text for Baileys / unofficial transports where Meta template IDs
 * do not exist.
 */
export function renderTemplateTextForTransport(
  template: {
    header?: string | null;
    body?: string | null;
    footer?: string | null;
    buttons?: any[] | null;
    name?: string;
  } | null | undefined,
  opts?: {
    components?: any[];
    parameters?: string[];
    fallbackName?: string;
    omitQuickReplies?: boolean;
  }
): string {
  const replaceVars = (text: string, vars: string[]) =>
    text.replace(/\{\{(\d+)\}\}/g, (_m, n) => {
      const idx = parseInt(n, 10) - 1;
      return vars[idx] !== undefined ? String(vars[idx]) : `{{${n}}}`;
    });

  let bodyVars: string[] = Array.isArray(opts?.parameters)
    ? opts!.parameters.map((p) => String(p ?? ""))
    : [];
  let headerVars: string[] = [];

  if (Array.isArray(opts?.components)) {
    for (const c of opts!.components) {
      const type = String(c?.type || "").toLowerCase();
      const params = Array.isArray(c?.parameters)
        ? c.parameters.map((p: any) => String(p?.text ?? p?.payload ?? ""))
        : [];
      if (type === "body" && params.length > 0) bodyVars = params;
      if (type === "header" && params.length > 0) headerVars = params;
    }
  }

  if (!template) {
    if (bodyVars.length > 0) return bodyVars.join(" ");
    return opts?.fallbackName || "Notification";
  }

  const parts: string[] = [];
  if (template.header?.trim()) {
    parts.push(`*${replaceVars(template.header.trim(), headerVars)}*`);
  }
  if (template.body?.trim()) {
    parts.push(replaceVars(template.body.trim(), bodyVars));
  }
  if (template.footer?.trim()) {
    parts.push(`_${template.footer.trim()}_`);
  }

  // Render template buttons in a format that delivers reliably on ALL WhatsApp
  // clients via Baileys (WhatsApp Web drops native legacy button bubbles on iOS/Android).
  const buttons = Array.isArray(template.buttons) ? template.buttons : [];
  if (buttons.length > 0) {
    const buttonLines: string[] = [];
    let quickReplyCount = 0;

    for (const btn of buttons) {
      const type = String(btn?.type || "").toUpperCase();
      const label = String(btn?.text || btn?.title || btn?.label || "").trim();
      if (!label && !btn?.url && !btn?.phone_number && !btn?.phoneNumber) continue;

      if (type === "URL" && btn?.url) {
        buttonLines.push(`🔗 *${label || "Open Link"}:* ${btn.url}`);
      } else if ((type === "PHONE_NUMBER" || type === "CALL") && (btn?.phone_number || btn?.phoneNumber)) {
        buttonLines.push(`📞 *${label || "Call Us"}:* ${btn.phone_number || btn.phoneNumber}`);
      } else if (type === "COPY_CODE" && (btn?.example || btn?.code)) {
        buttonLines.push(`📋 *${label || "Code"}:* ${btn.example || btn.code}`);
      } else if (!opts?.omitQuickReplies) {
        quickReplyCount += 1;
        buttonLines.push(`${quickReplyCount}. *${label}*`);
      }
    }

    if (buttonLines.length > 0) {
      if (quickReplyCount > 0) {
        buttonLines.push("_Reply with an option number above_");
      }
      parts.push(buttonLines.join("\n"));
    }
  }

  return parts.join("\n\n").trim() || template.name || opts?.fallbackName || "Notification";
}

export async function dispatchLocationMessage(
  sessionId: string,
  payload: SendLocationPayload
): Promise<TransportSendResult> {
  const settings = await getStatusProviderSettings();
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { success: false, provider: settings.activeProvider, error: "WhatsApp session not found" };
  }

  const effective = await resolveEffectiveProvider(session.channelId);
  if (effective !== "baileys") {
    return {
      success: false,
      provider: effective,
      unsupported: true,
      error: "Native location pins are supported on Baileys sessions only.",
    };
  }

  const rateCheck = await checkSessionRateLimit(sessionId, "message", settings);
  if (!rateCheck.allowed) {
    return {
      success: false,
      provider: effective,
      rateLimited: true,
      error: rateCheck.reason,
    };
  }

  return sendBaileysLocationMessage(sessionId, payload);
}

export async function dispatchPollMessage(
  sessionId: string,
  payload: SendPollPayload
): Promise<TransportSendResult> {
  const settings = await getStatusProviderSettings();
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { success: false, provider: settings.activeProvider, error: "WhatsApp session not found" };
  }

  const effective = await resolveEffectiveProvider(session.channelId);
  if (effective !== "baileys") {
    return {
      success: false,
      provider: effective,
      unsupported: true,
      error: "Native WhatsApp Polls are supported on Baileys sessions only.",
    };
  }

  const rateCheck = await checkSessionRateLimit(sessionId, "message", settings);
  if (!rateCheck.allowed) {
    return {
      success: false,
      provider: effective,
      rateLimited: true,
      error: rateCheck.reason,
    };
  }

  return sendBaileysPollMessage(sessionId, payload);
}

/**
 * Sends a WhatsApp template through Baileys:
 * - Header, body, footer, and URL/Phone/Copy-Code CTA links go in the text message.
 * - If the template has 2-12 quick-reply buttons, they are sent as a native clickable
 *   WhatsApp Poll right after (supported on both iOS and Android).
 */
export async function dispatchTemplateViaBaileys(
  sessionId: string,
  to: string,
  template: {
    header?: string | null;
    body?: string | null;
    footer?: string | null;
    buttons?: any[] | null;
    name?: string;
  } | null | undefined,
  opts?: { components?: any[]; parameters?: string[]; fallbackName?: string }
): Promise<TransportSendResult & { renderedText: string; pollSent?: boolean }> {
  const pollOptions = extractQuickReplyButtonsForPoll(template);
  const usePoll = pollOptions.length >= 2;

  const renderedText = renderTemplateTextForTransport(template, {
    ...opts,
    omitQuickReplies: usePoll,
  });

  const textRes = await dispatchTextMessage(sessionId, {
    to,
    text: renderedText,
  });
  if (!textRes.success) {
    return { ...textRes, renderedText, pollSent: false };
  }

  let pollSent = false;
  if (usePoll) {
    const pollRes = await dispatchPollMessage(sessionId, {
      to,
      name: "Select an option below:",
      values: pollOptions,
      selectableCount: 1,
    });
    pollSent = pollRes.success;
    if (!pollRes.success) {
      console.warn(`[BaileysTemplate] Native poll follow-up skipped:`, pollRes.error);
    }
  }

  return { ...textRes, renderedText, pollSent };
}

export async function dispatchTextStatus(
  sessionId: string,
  userId: string,
  payload: SendTextStatusPayload,
  opts?: { skipSpacing?: boolean }
): Promise<TransportSendResult> {
  const settings = await getStatusProviderSettings();
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { success: false, provider: settings.activeProvider, error: "WhatsApp session not found" };
  }

  const effective = await resolveEffectiveProvider(session.channelId);
  if (!settings.isEnabled || effective === "cloud_api") {
    return {
      success: false,
      provider: "cloud_api",
      unsupported: true,
      error:
        "Official WhatsApp Cloud API mode is active. Switch WhatsApp Engine to Baileys/Evolution/WAHA in Admin Settings to post Status updates.",
    };
  }

  const rateCheck = await checkSessionRateLimit(sessionId, "status", settings, {
    skipSpacing: opts?.skipSpacing,
  });
  if (!rateCheck.allowed) {
    return {
      success: false,
      provider: effective,
      rateLimited: true,
      error: rateCheck.reason,
    };
  }

  if (effective === "baileys") {
    const statusJidList =
      payload.statusJidList && payload.statusJidList.length > 0
        ? payload.statusJidList
        : await getStatusRecipientJidsForUser(userId);
    return sendBaileysTextStatus(sessionId, { ...payload, statusJidList });
  }

  if (effective === "evolution") {
    const res = await evolutionSendStatus(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      payload
    );
    if (res.success) await recordSessionSendSuccess(sessionId, "status");
    else await recordSessionSendError(sessionId, res.error || "Evolution status failed");
    return res;
  }

  if (effective === "waha") {
    const res = await wahaSendTextStatus(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      payload
    );
    if (res.success) await recordSessionSendSuccess(sessionId, "status");
    else await recordSessionSendError(sessionId, res.error || "WAHA status failed");
    return res;
  }

  return { success: false, provider: effective, unsupported: true, error: `Unsupported provider: ${effective}` };
}

export async function dispatchMediaStatus(
  sessionId: string,
  userId: string,
  payload: SendMediaStatusPayload,
  opts?: { skipSpacing?: boolean }
): Promise<TransportSendResult> {
  const settings = await getStatusProviderSettings();
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { success: false, provider: settings.activeProvider, error: "WhatsApp session not found" };
  }

  const effective = await resolveEffectiveProvider(session.channelId);
  if (!settings.isEnabled || effective === "cloud_api") {
    return {
      success: false,
      provider: "cloud_api",
      unsupported: true,
      error:
        "Official WhatsApp Cloud API mode is active. Switch WhatsApp Engine to Baileys/Evolution/WAHA in Admin Settings to post Status updates.",
    };
  }

  const rateCheck = await checkSessionRateLimit(sessionId, "status", settings, {
    skipSpacing: opts?.skipSpacing,
  });
  if (!rateCheck.allowed) {
    return {
      success: false,
      provider: effective,
      rateLimited: true,
      error: rateCheck.reason,
    };
  }

  if (effective === "baileys") {
    const statusJidList =
      payload.statusJidList && payload.statusJidList.length > 0
        ? payload.statusJidList
        : await getStatusRecipientJidsForUser(userId);
    return sendBaileysMediaStatus(sessionId, { ...payload, statusJidList });
  }

  if (effective === "evolution") {
    const res = await evolutionSendStatus(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      { ...payload, isMedia: true }
    );
    if (res.success) await recordSessionSendSuccess(sessionId, "status");
    else await recordSessionSendError(sessionId, res.error || "Evolution media status failed");
    return res;
  }

  if (effective === "waha") {
    const res = await wahaSendMediaStatus(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      payload
    );
    if (res.success) await recordSessionSendSuccess(sessionId, "status");
    else await recordSessionSendError(sessionId, res.error || "WAHA media status failed");
    return res;
  }

  return { success: false, provider: effective, unsupported: true, error: `Unsupported provider: ${effective}` };
}

export async function dispatchTextMessage(
  sessionId: string,
  payload: SendTextPayload
): Promise<TransportSendResult> {
  const settings = await getStatusProviderSettings();
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { success: false, provider: settings.activeProvider, error: "WhatsApp session not found" };
  }

  const effective = await resolveEffectiveProvider(session.channelId);
  if (effective === "cloud_api") {
    return {
      success: false,
      provider: "cloud_api",
      unsupported: true,
      error: "Channel is configured to use Official WhatsApp Cloud API",
    };
  }

  const rateCheck = await checkSessionRateLimit(sessionId, "message", settings);
  if (!rateCheck.allowed) {
    return {
      success: false,
      provider: effective,
      rateLimited: true,
      error: rateCheck.reason,
    };
  }

  if (effective === "baileys") {
    return sendBaileysTextMessage(sessionId, payload);
  }
  if (effective === "evolution") {
    const res = await evolutionSendText(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      payload
    );
    if (res.success) await recordSessionSendSuccess(sessionId, "message");
    else await recordSessionSendError(sessionId, res.error || "Evolution text failed");
    return res;
  }
  if (effective === "waha") {
    const res = await wahaSendText(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      payload
    );
    if (res.success) await recordSessionSendSuccess(sessionId, "message");
    else await recordSessionSendError(sessionId, res.error || "WAHA text failed");
    return res;
  }

  return { success: false, provider: effective, unsupported: true, error: `Unsupported provider: ${effective}` };
}

export async function dispatchMediaMessage(
  sessionId: string,
  payload: SendMediaPayload
): Promise<TransportSendResult> {
  const settings = await getStatusProviderSettings();
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { success: false, provider: settings.activeProvider, error: "WhatsApp session not found" };
  }

  const effective = await resolveEffectiveProvider(session.channelId);
  if (effective === "baileys") {
    const rateCheck = await checkSessionRateLimit(sessionId, "message", settings);
    if (!rateCheck.allowed) {
      return { success: false, provider: effective, rateLimited: true, error: rateCheck.reason };
    }
    return sendBaileysMediaMessage(sessionId, payload);
  }
  if (effective === "evolution") {
    const rateCheck = await checkSessionRateLimit(sessionId, "message", settings);
    if (!rateCheck.allowed) {
      return { success: false, provider: effective, rateLimited: true, error: rateCheck.reason };
    }
    return evolutionSendMedia(
      settings.baseUrl,
      settings.apiKey,
      session.instanceName,
      payload
    );
  }

  return {
    success: false,
    provider: effective,
    unsupported: true,
    error: `Media dispatch not supported for provider: ${effective}`,
  };
}
