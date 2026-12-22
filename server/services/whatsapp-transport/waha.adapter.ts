/**
 * Optional WAHA (WhatsApp HTTP API) Core REST Adapter.
 * Activated only when admin switches WhatsApp Engine to WAHA.
 */

import {
  SendMediaStatusPayload,
  SendTextPayload,
  SendTextStatusPayload,
  TransportSendResult,
  normalizePhoneToDigits,
} from "./transport-provider.interface";

function headers(apiKey: string) {
  return {
    "Content-Type": "application/json",
    ...(apiKey ? { "X-Api-Key": apiKey } : {}),
  };
}

function cleanBase(baseUrl: string): string {
  return String(baseUrl || "").trim().replace(/\/+$/, "");
}

export async function wahaSendText(
  baseUrl: string,
  apiKey: string,
  sessionName: string,
  payload: SendTextPayload
): Promise<TransportSendResult> {
  const res = await fetch(`${cleanBase(baseUrl)}/api/sendText`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      session: sessionName || "default",
      chatId: `${normalizePhoneToDigits(payload.to)}@c.us`,
      text: payload.text,
    }),
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    return { success: false, provider: "waha", error: data?.message || `HTTP ${res.status}` };
  }
  return { success: true, provider: "waha", messageId: data?.id };
}

export async function wahaSendTextStatus(
  baseUrl: string,
  apiKey: string,
  sessionName: string,
  payload: SendTextStatusPayload
): Promise<TransportSendResult> {
  const res = await fetch(`${cleanBase(baseUrl)}/api/${encodeURIComponent(sessionName || "default")}/status/text`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      text: payload.text,
      backgroundColor: payload.backgroundColor || "#075E54",
      font: payload.font ?? 1,
    }),
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    return { success: false, provider: "waha", error: data?.message || `HTTP ${res.status}` };
  }
  return { success: true, provider: "waha", messageId: data?.id };
}

export async function wahaSendMediaStatus(
  baseUrl: string,
  apiKey: string,
  sessionName: string,
  payload: SendMediaStatusPayload
): Promise<TransportSendResult> {
  const path = payload.mediaType === "video" ? "video" : "image";
  const res = await fetch(`${cleanBase(baseUrl)}/api/${encodeURIComponent(sessionName || "default")}/status/${path}`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      file: { url: payload.mediaUrl },
      caption: payload.caption || "",
    }),
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    return { success: false, provider: "waha", error: data?.message || `HTTP ${res.status}` };
  }
  return { success: true, provider: "waha", messageId: data?.id };
}
