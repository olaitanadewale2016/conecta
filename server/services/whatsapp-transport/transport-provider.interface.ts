/**
 * Unified WhatsApp Transport Interface.
 * Allows WhatsWay to run on free QR-linked engines (Baileys embedded default,
 * Evolution API v2, WAHA Core) for BOTH Status posting AND core messaging,
 * while letting admins switch back to Meta's Official Cloud API at any time.
 */

export type WhatsAppTransportProvider =
  | "baileys"
  | "evolution"
  | "waha"
  | "cloud_api";

export interface SendTextPayload {
  to: string;
  text: string;
  quotedMessageId?: string;
}

export interface SendPollPayload {
  to: string;
  name: string;
  values: string[];
  selectableCount?: number;
}

export interface SendLocationPayload {
  to: string;
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

export interface SendMediaPayload {
  to: string;
  mediaUrl?: string;
  buffer?: Buffer;
  mediaType: "image" | "video" | "audio" | "document";
  caption?: string;
  fileName?: string;
  mimeType?: string;
}

export interface SendTextStatusPayload {
  text: string;
  backgroundColor?: string;
  font?: number;
  /** Optional explicit recipient JID list for reliable delivery on Baileys. */
  statusJidList?: string[];
}

export interface SendMediaStatusPayload {
  mediaUrl: string;
  mediaType: "image" | "video";
  caption?: string;
  statusJidList?: string[];
}

export interface TransportSendResult {
  success: boolean;
  provider: WhatsAppTransportProvider;
  messageId?: string;
  error?: string;
  rateLimited?: boolean;
  loggedOut?: boolean;
  unsupported?: boolean;
}

export interface SessionConnectionResult {
  sessionId: string;
  provider: WhatsAppTransportProvider;
  status: "disconnected" | "qr_pending" | "connected" | "paused" | "error";
  qrCode?: string | null;
  phoneNumber?: string | null;
  error?: string | null;
}

export interface NormalizedInboundMessage {
  provider: WhatsAppTransportProvider;
  instanceName: string;
  messageId: string;
  from: string; // E.164 digits without @s.whatsapp.net
  pushName?: string;
  timestamp: number;
  type: "text" | "image" | "video" | "audio" | "document" | "unknown";
  text: string;
  fromMe: boolean;
}

export function normalizePhoneToDigits(phone: string): string {
  return String(phone || "").replace(/@.+$/, "").replace(/\D/g, "");
}

export function toWhatsAppJid(phone: string): string {
  if (phone.includes("@")) return phone;
  return `${normalizePhoneToDigits(phone)}@s.whatsapp.net`;
}
