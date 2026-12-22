/**
 * Optional Evolution API v2 REST Adapter.
 * Activated only when admin switches WhatsApp Engine from Baileys to Evolution API.
 */

import {
  SendMediaPayload,
  SendMediaStatusPayload,
  SendTextPayload,
  SendTextStatusPayload,
  SessionConnectionResult,
  TransportSendResult,
  normalizePhoneToDigits,
} from "./transport-provider.interface";

function headers(apiKey: string) {
  return {
    "Content-Type": "application/json",
    apikey: apiKey,
  };
}

function cleanBase(baseUrl: string): string {
  return String(baseUrl || "").trim().replace(/\/+$/, "");
}

export async function evolutionConnect(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
  sessionId: string
): Promise<SessionConnectionResult> {
  const base = cleanBase(baseUrl);
  if (!base || !apiKey) {
    throw new Error("Evolution API Base URL and API Key are required");
  }

  // Try creating instance (idempotent ignore if already exists)
  await fetch(`${base}/instance/create`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      instanceName,
      qrcode: true,
      integration: "WHATSAPP-BAILEYS",
    }),
  }).catch(() => {});

  const res = await fetch(`${base}/instance/connect/${encodeURIComponent(instanceName)}`, {
    headers: headers(apiKey),
  });
  const data = (await res.json()) as any;
  const qrCode = data?.code || data?.qrcode?.base64 || data?.base64 || null;
  const connected = data?.instance?.state === "open" || data?.state === "open";

  return {
    sessionId,
    provider: "evolution",
    status: connected ? "connected" : qrCode ? "qr_pending" : "disconnected",
    qrCode,
  };
}

export async function evolutionSendText(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
  payload: SendTextPayload
): Promise<TransportSendResult> {
  const res = await fetch(`${cleanBase(baseUrl)}/message/sendText/${encodeURIComponent(instanceName)}`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      number: normalizePhoneToDigits(payload.to),
      text: payload.text,
    }),
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    return { success: false, provider: "evolution", error: data?.message || `HTTP ${res.status}` };
  }
  return { success: true, provider: "evolution", messageId: data?.key?.id };
}

export async function evolutionSendMedia(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
  payload: SendMediaPayload
): Promise<TransportSendResult> {
  const res = await fetch(`${cleanBase(baseUrl)}/message/sendMedia/${encodeURIComponent(instanceName)}`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      number: normalizePhoneToDigits(payload.to),
      mediatype: payload.mediaType,
      media: payload.mediaUrl,
      caption: payload.caption || "",
      fileName: payload.fileName,
    }),
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    return { success: false, provider: "evolution", error: data?.message || `HTTP ${res.status}` };
  }
  return { success: true, provider: "evolution", messageId: data?.key?.id };
}

export async function evolutionSendStatus(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
  payload: SendTextStatusPayload | (SendMediaStatusPayload & { isMedia: true })
): Promise<TransportSendResult> {
  const isMedia = "isMedia" in payload && payload.isMedia;
  const body = isMedia
    ? {
        type: payload.mediaType,
        content: payload.mediaUrl,
        caption: payload.caption || "",
        allContacts: true,
      }
    : {
        type: "text",
        content: payload.text,
        backgroundColor: payload.backgroundColor || "#075E54",
        font: payload.font ?? 1,
        allContacts: true,
      };

  const res = await fetch(`${cleanBase(baseUrl)}/message/sendStatus/${encodeURIComponent(instanceName)}`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    return { success: false, provider: "evolution", error: data?.message || `HTTP ${res.status}` };
  }
  return { success: true, provider: "evolution", messageId: data?.key?.id };
}
