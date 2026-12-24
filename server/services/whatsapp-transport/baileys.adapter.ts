/**
 * Embedded Baileys (@whiskeysockets/baileys) WhatsApp Web Adapter.
 *
 * Key anti-flag & reliability design choices:
 * - Encrypted PostgreSQL-backed auth state (survives restarts; avoids repeated QR re-pairing).
 * - Conservative client fingerprint: markOnlineOnConnect=false, syncFullHistory=false.
 * - Serialized per-session send queue (mutex) so concurrent requests never burst.
 * - Humanized typing indicator (`composing` -> proportional delay -> `paused`) before DMs.
 * - Exponential reconnect backoff (5s -> 15s -> 45s -> 2m -> 10m max). Never hammers WhatsApp.
 * - Stops immediately on `loggedOut` / `forbidden` (401/403) requiring fresh QR scan.
 * - Detects rate-limit errors and triggers the safety circuit breaker.
 * - Supports text Status (`status@broadcast` with backgroundColor & font) + image/video Status.
 */

import pino from "pino";
import { db } from "../../db";
import { channels as channelsTable, whatsappSessions } from "@shared/schema";
import { and, eq } from "drizzle-orm";
import {
  decryptAuthState,
  encryptAuthState,
  enforceOutboundDmPacing,
  getCachedJidExists,
  getStatusProviderSettings,
  getTypingDurationMs,
  isDuplicateOutboundMessage,
  isRecipientOptedOut,
  markRecipientOptOutIfKeyword,
  recordOutboundMessageHash,
  recordSessionSendError,
  recordSessionSendSuccess,
  recordStatusReplyReceived,
  runWithSessionMutex,
  setCachedJidExists,
  sleep,
} from "./anti-ban-safety";
import {
  SendLocationPayload,
  SendMediaPayload,
  SendMediaStatusPayload,
  SendPollPayload,
  SendTextPayload,
  SendTextStatusPayload,
  SessionConnectionResult,
  TransportSendResult,
  toWhatsAppJid,
} from "./transport-provider.interface";

type StoredPollRecord = {
  message: any;
  name: string;
  values: string[];
  remoteJid: string;
  pollUpdates: any[];
};

const MAX_STORED_POLLS = 500;
const sentPollsStore = new Map<string, StoredPollRecord>();

function rememberSentPoll(messageId: string | undefined, record: StoredPollRecord) {
  if (!messageId) return;
  if (sentPollsStore.size >= MAX_STORED_POLLS) {
    const oldestKey = sentPollsStore.keys().next().value;
    if (oldestKey) sentPollsStore.delete(oldestKey);
  }
  sentPollsStore.set(messageId, record);
}

type ActiveSocket = {
  sock: any;
  sessionId: string;
  userId: string;
  instanceName: string;
  reconnectAttempt: number;
  reconnectTimer: NodeJS.Timeout | null;
  status: SessionConnectionResult["status"];
  qrCode: string | null;
  phoneNumber: string | null;
  closingIntentionally: boolean;
  syncedContactJids: Set<string>;
  knownLids: Set<string>;
  lidToPnMap: Map<string, string>;
};

const activeSockets = new Map<string, ActiveSocket>();
const silentLogger = pino({ level: "silent" });

async function loadBaileysModule(): Promise<any> {
  // Dynamic import so the server can still boot gracefully if Baileys is absent
  const mod = await import("@whiskeysockets/baileys");
  return mod;
}

/**
 * Minimal PostgreSQL-backed Signal/Creds auth state using AES-256-GCM encryption.
 * Avoids storing unencrypted auth files on disk and survives container/VPS restarts.
 */
async function usePostgresAuthState(sessionId: string, baileys: any) {
  const { initAuthCreds, BufferJSON, proto } = baileys;

  const [row] = await db
    .select({ authStateEncrypted: whatsappSessions.authStateEncrypted })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  let stateData: { creds: any; keys: Record<string, Record<string, any>> } = {
    creds: initAuthCreds(),
    keys: {},
  };

  if (row?.authStateEncrypted) {
    try {
      const decrypted = decryptAuthState(row.authStateEncrypted);
      const parsed = JSON.parse(decrypted, BufferJSON.reviver);
      if (parsed?.creds) {
        stateData = {
          creds: parsed.creds,
          keys: parsed.keys || {},
        };
      }
    } catch (err) {
      console.warn(`[Baileys:${sessionId}] Failed to parse stored auth state, starting fresh`);
    }
  }

  let saveTimer: NodeJS.Timeout | null = null;
  let isPersisting = false;
  let pendingPersist = false;
  const persistState = async () => {
    if (isPersisting) {
      pendingPersist = true;
      return;
    }
    isPersisting = true;
    try {
      const serialized = JSON.stringify(stateData, BufferJSON.replacer);
      const encrypted = encryptAuthState(serialized);
      await db
        .update(whatsappSessions)
        .set({ authStateEncrypted: encrypted, updatedAt: new Date() })
        .where(eq(whatsappSessions.id, sessionId));
    } catch (err: any) {
      // Never log err.message from Drizzle directly — it includes the huge $1 encrypted auth blob!
      const safeMsg = err?.cause?.message || err?.code || "database update failed";
      console.error(`[Baileys:${sessionId}] Auth persist failed: ${String(safeMsg).slice(0, 160)}`);
    } finally {
      isPersisting = false;
      if (pendingPersist) {
        pendingPersist = false;
        schedulePersist();
      }
    }
  };

  const schedulePersist = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void persistState();
    }, 2000);
  };

  const authState = {
    creds: stateData.creds,
    keys: {
      get: async (type: string, ids: string[]) => {
        const result: Record<string, any> = {};
        const bucket = stateData.keys[type] || {};
        for (const id of ids) {
          let value = bucket[id];
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          }
          if (value !== undefined) {
            result[id] = value;
          }
        }
        return result;
      },
      set: async (data: Record<string, Record<string, any>>) => {
        for (const category of Object.keys(data)) {
          if (!stateData.keys[category]) stateData.keys[category] = {};
          for (const id of Object.keys(data[category])) {
            const val = data[category][id];
            if (val) {
              stateData.keys[category][id] = val;
            } else {
              delete stateData.keys[category][id];
            }
          }
        }
        schedulePersist();
      },
    },
  };

  return {
    state: authState,
    saveCreds: async () => {
      schedulePersist();
      await persistState();
    },
    clearState: async () => {
      if (saveTimer) clearTimeout(saveTimer);
      await db
        .update(whatsappSessions)
        .set({ authStateEncrypted: null, updatedAt: new Date() })
        .where(eq(whatsappSessions.id, sessionId));
    },
  };
}

function getBackoffDelayMs(attempt: number): number {
  const schedule = [5000, 15000, 45000, 120000, 300000, 600000];
  const base = schedule[Math.min(attempt, schedule.length - 1)];
  // Add small jitter so multiple sessions don't reconnect in a synchronized thundering herd
  return base + Math.floor(Math.random() * 2500);
}

function isRateLimitError(err: any): boolean {
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.output?.statusCode;
  return (
    status === 429 ||
    msg.includes("rate-overlimit") ||
    msg.includes("over-limit") ||
    msg.includes("too many requests") ||
    msg.includes("temporarily banned")
  );
}

export async function connectBaileysSession(sessionId: string): Promise<SessionConnectionResult> {
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.id, sessionId))
    .limit(1);

  if (!session) {
    throw new Error("WhatsApp session not found");
  }

  const existing = activeSockets.get(sessionId);
  if (existing && (existing.status === "connected" || existing.status === "qr_pending")) {
    return {
      sessionId,
      provider: "baileys",
      status: existing.status,
      qrCode: existing.qrCode,
      phoneNumber: existing.phoneNumber,
    };
  }

  if (existing?.reconnectTimer) {
    clearTimeout(existing.reconnectTimer);
  }

  const baileys = await loadBaileysModule();
  const makeWASocket = baileys.default || baileys.makeWASocket;
  const { DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;

  const { state, saveCreds, clearState } = await usePostgresAuthState(sessionId, baileys);

  let version: [number, number, number] | undefined;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest?.version;
  } catch {
    // Proceed with built-in WA Web version if version check fails
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: silentLogger,
    printQRInTerminal: false,
    browser: Browsers?.ubuntu ? Browsers.ubuntu("Chrome") : ["WhatsWay", "Chrome", "124.0.0"],
    // Anti-flag settings: behave like a normal linked desktop browser
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    keepAliveIntervalMs: 30_000,
    connectTimeoutMs: 60_000,
    defaultQueryTimeoutMs: 60_000,
    emitOwnEvents: false,
  });

  const entry: ActiveSocket = {
    sock,
    sessionId,
    userId: session.userId,
    instanceName: session.instanceName,
    reconnectAttempt: existing?.reconnectAttempt ?? 0,
    reconnectTimer: null,
    status: "qr_pending",
    qrCode: null,
    phoneNumber: session.phoneNumber,
    closingIntentionally: false,
    syncedContactJids: existing?.syncedContactJids ?? new Set<string>(),
    knownLids: existing?.knownLids ?? new Set<string>(),
    lidToPnMap: existing?.lidToPnMap ?? new Map<string, string>(),
  };
  activeSockets.set(sessionId, entry);

  sock.ev.on("lid-mapping.update", ({ lid, pn }: any) => {
    const lidDigits = String(lid || "").replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
    const pnDigits = String(pn || "").replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
    if (lidDigits) entry.knownLids.add(lidDigits);
    if (lidDigits && pnDigits) {
      entry.lidToPnMap.set(lidDigits, pnDigits);
      entry.syncedContactJids.add(`${pnDigits}@s.whatsapp.net`);
    }
  });

  const collectContactJid = (raw?: string | null) => {
    if (!raw) return;
    const jid = String(raw).trim();
    if (!jid.endsWith("@s.whatsapp.net")) return;
    const digits = jid.split("@")[0].split(":")[0].replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) {
      entry.syncedContactJids.add(`${digits}@s.whatsapp.net`);
    }
  };

  sock.ev.on("contacts.upsert", (contactsList: any[]) => {
    if (!Array.isArray(contactsList)) return;
    for (const c of contactsList) {
      collectContactJid(c?.id || c?.jid);
    }
  });

  sock.ev.on("contacts.update", (updates: any[]) => {
    if (!Array.isArray(updates)) return;
    for (const c of updates) {
      collectContactJid(c?.id || c?.jid);
    }
  });

  sock.ev.on("chats.upsert", (chatsList: any[]) => {
    if (!Array.isArray(chatsList)) return;
    for (const ch of chatsList) {
      collectContactJid(ch?.id);
    }
  });

  sock.ev.on("messaging-history.set", ({ contacts: histContacts, chats: histChats }: any) => {
    if (Array.isArray(histContacts)) {
      for (const c of histContacts) collectContactJid(c?.id || c?.jid);
    }
    if (Array.isArray(histChats)) {
      for (const ch of histChats) collectContactJid(ch?.id);
    }
    console.log(
      `[Baileys:${session.instanceName}] Synced ${entry.syncedContactJids.size} contact JID(s) for Status delivery`
    );
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update: any) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      entry.status = "qr_pending";
      entry.qrCode = qr;
      await db
        .update(whatsappSessions)
        .set({
          status: "qr_pending",
          qrCode: qr,
          lastQrAt: new Date(),
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(whatsappSessions.id, sessionId));
    }

    if (connection === "open") {
      entry.status = "connected";
      entry.qrCode = null;
      entry.reconnectAttempt = 0;

      const rawId = sock.user?.id || "";
      const phone = rawId.split(":")[0].split("@")[0].replace(/\D/g, "") || session.phoneNumber;
      entry.phoneNumber = phone || null;

      // Auto-create or sync a normal WhatsWay channel so Inbox, Campaigns,
      // AI Settings, Automations, and Channel Switcher immediately use it!
      let linkedChannelId: string | null = session.channelId || null;
      try {
        const cleanDigits = (phone || "").replace(/\D/g, "");
        const baileysPhoneId = cleanDigits ? `baileys_${cleanDigits}` : `baileys_${session.id.slice(0, 8)}`;
        let channelRow: any = null;

        if (linkedChannelId) {
          const [existingById] = await db
            .select()
            .from(channelsTable)
            .where(eq(channelsTable.id, linkedChannelId))
            .limit(1);
          channelRow = existingById || null;
        }

        if (!channelRow) {
          const [existingByPhone] = await db
            .select()
            .from(channelsTable)
            .where(
              and(
                eq(channelsTable.createdBy, session.userId),
                eq(channelsTable.phoneNumberId, baileysPhoneId)
              )
            )
            .limit(1);
          channelRow = existingByPhone || null;
        }

        const displayPhone = cleanDigits ? `+${cleanDigits}` : session.label || "WhatsApp";
        const healthDetails = {
          provider: "baileys",
          sessionId: session.id,
          connectedAt: new Date().toISOString(),
        };

        if (channelRow) {
          await db
            .update(channelsTable)
            .set({
              phoneNumber: displayPhone,
              isActive: true,
              healthStatus: "healthy",
              lastHealthCheck: new Date(),
              healthDetails,
              transportProvider: "baileys",
              updatedAt: new Date(),
            })
            .where(eq(channelsTable.id, channelRow.id));
          linkedChannelId = channelRow.id;
        } else {
          const [createdChannel] = await db
            .insert(channelsTable)
            .values({
              name: cleanDigits ? `WhatsApp (${displayPhone})` : session.label || "My WhatsApp",
              phoneNumberId: baileysPhoneId,
              accessToken: "",
              whatsappBusinessAccountId: "baileys",
              phoneNumber: displayPhone,
              isActive: true,
              healthStatus: "healthy",
              lastHealthCheck: new Date(),
              healthDetails,
              connectionMethod: "qr_baileys",
              transportProvider: "baileys",
              createdBy: session.userId,
            })
            .returning();
          linkedChannelId = createdChannel.id;
          console.log(
            `[Baileys:${session.instanceName}] Auto-created channel ${createdChannel.id} (${createdChannel.name})`
          );
        }
      } catch (chErr: any) {
        console.warn(`[Baileys:${session.instanceName}] Channel auto-link warning:`, chErr?.message);
      }

      await db
        .update(whatsappSessions)
        .set({
          channelId: linkedChannelId,
          status: "connected",
          qrCode: null,
          phoneNumber: phone || session.phoneNumber,
          firstConnectedAt: session.firstConnectedAt || new Date(),
          lastConnectedAt: new Date(),
          lastError: null,
          consecutiveErrors: 0,
          pausedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(whatsappSessions.id, sessionId));

      console.log(`[Baileys:${session.instanceName}] Connected cleanly (${phone || "unknown"})`);
    }

    if (connection === "close") {
      const statusCode =
        lastDisconnect?.error?.output?.statusCode ??
        lastDisconnect?.error?.statusCode;
      const loggedOut =
        statusCode === DisconnectReason?.loggedOut ||
        statusCode === 401 ||
        statusCode === 403;

      if (entry.closingIntentionally) {
        entry.status = "disconnected";
        activeSockets.delete(sessionId);
        return;
      }

      if (loggedOut) {
        console.warn(`[Baileys:${session.instanceName}] Logged out / forbidden (${statusCode}). Clearing auth.`);
        entry.status = "disconnected";
        entry.qrCode = null;
        activeSockets.delete(sessionId);
        await clearState();
        await db
          .update(whatsappSessions)
          .set({
            status: "disconnected",
            qrCode: null,
            lastError:
              statusCode === 403
                ? "WhatsApp blocked or restricted this link (403). Please wait before re-linking or switch to Official Cloud API."
                : "WhatsApp session logged out. Scan a fresh QR code to reconnect.",
            updatedAt: new Date(),
          })
          .where(eq(whatsappSessions.id, sessionId));
        return;
      }

      // Exponential backoff reconnect — never hammer WhatsApp on drops
      const delay = getBackoffDelayMs(entry.reconnectAttempt);
      entry.reconnectAttempt += 1;
      entry.status = "disconnected";
      console.warn(
        `[Baileys:${session.instanceName}] Disconnected (code=${statusCode}). Retrying in ${Math.round(delay / 1000)}s (attempt ${entry.reconnectAttempt})`
      );
      await db
        .update(whatsappSessions)
        .set({
          status: "disconnected",
          lastError: `Connection closed (code ${statusCode ?? "unknown"}). Reconnecting safely in ${Math.round(delay / 1000)}s.`,
          updatedAt: new Date(),
        })
        .where(eq(whatsappSessions.id, sessionId));

      entry.reconnectTimer = setTimeout(() => {
        activeSockets.delete(sessionId);
        void connectBaileysSession(sessionId).catch((err) => {
          console.error(`[Baileys:${session.instanceName}] Reconnect error:`, err?.message);
        });
      }, delay);
    }
  });

  // Helper: map Baileys delivery/read receipts into Conecta's webhook status pipeline
  // so Dashboard Delivered/Read metrics, campaign counts, and Inbox checkmarks update live.
  const forwardBaileysMessageStatus = async (
    messageId: string,
    status: "sent" | "delivered" | "read" | "failed",
    recipientJid?: string,
    timestampSec?: number
  ) => {
    if (!messageId) return;
    if (recipientJid === "status@broadcast") return;
    try {
      const channelRows = session.channelId
        ? await db
            .select()
            .from(channelsTable)
            .where(eq(channelsTable.id, session.channelId))
            .limit(1)
        : await db
            .select()
            .from(channelsTable)
            .where(eq(channelsTable.createdBy, session.userId))
            .limit(1);

      const linkedChannel = channelRows[0];
      if (!linkedChannel?.phoneNumberId) return;

      let recipientDigits = String(recipientJid || "")
        .replace(/@.+$/, "")
        .split(":")[0]
        .replace(/\D/g, "");
      if (recipientJid?.endsWith("@lid") && entry.lidToPnMap.has(recipientDigits)) {
        recipientDigits = entry.lidToPnMap.get(recipientDigits)!;
      }

      const { handleWebhook, INTERNAL_BAILEYS_WEBHOOK_SYMBOL } = await import(
        "../../controllers/webhooks.controller"
      );
      const fakeReq: any = {
        method: "POST",
        params: {},
        query: {},
        headers: { "x-conecta-transport": "baileys" },
        [INTERNAL_BAILEYS_WEBHOOK_SYMBOL]: true,
        body: {
          object: "whatsapp_business_account",
          entry: [
            {
              id: linkedChannel.whatsappBusinessAccountId || linkedChannel.id,
              changes: [
                {
                  field: "messages",
                  value: {
                    messaging_product: "whatsapp",
                    metadata: {
                      display_phone_number: entry.phoneNumber || linkedChannel.phoneNumber || "",
                      phone_number_id: linkedChannel.phoneNumberId,
                    },
                    statuses: [
                      {
                        id: messageId,
                        status,
                        timestamp: String(
                          timestampSec && Number.isFinite(timestampSec)
                            ? Math.floor(timestampSec)
                            : Math.floor(Date.now() / 1000)
                        ),
                        recipient_id: recipientDigits || undefined,
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      };
      const fakeRes: any = {
        status: () => fakeRes,
        json: () => fakeRes,
        send: () => fakeRes,
        sendStatus: () => fakeRes,
      };
      await handleWebhook(fakeReq, fakeRes);
    } catch (err: any) {
      console.warn(`[Baileys:${session.instanceName}] Receipt forward skipped:`, err?.message);
    }
  };

  // Capture Baileys delivery/read receipt events (`message-receipt.update`)
  sock.ev.on("message-receipt.update", async (receipts: any[]) => {
    if (!Array.isArray(receipts)) return;
    for (const item of receipts) {
      const key = item?.key;
      const receipt = item?.receipt;
      if (!key?.id || !key?.fromMe || !receipt) continue;
      if (receipt.readTimestamp || receipt.playedTimestamp) {
        const ts = Number(receipt.readTimestamp || receipt.playedTimestamp);
        void forwardBaileysMessageStatus(key.id, "read", key.remoteJid, ts);
      } else if (receipt.receiptTimestamp) {
        void forwardBaileysMessageStatus(
          key.id,
          "delivered",
          key.remoteJid,
          Number(receipt.receiptTimestamp)
        );
      }
    }
  });

  // Capture native WhatsApp Poll votes AND outbound delivery/read status updates
  sock.ev.on("messages.update", async (updates: any[]) => {
    if (!Array.isArray(updates)) return;
    for (const { key, update } of updates) {
      if (!key?.id) continue;

      // 1. Outbound message delivery/read receipt updates (WAMessageStatus)
      if (key.fromMe && typeof update?.status === "number") {
        const statusMap: Record<number, "failed" | "sent" | "delivered" | "read"> = {
          0: "failed",
          2: "sent",
          3: "delivered",
          4: "read",
          5: "read",
        };
        const mappedStatus = statusMap[update.status];
        if (mappedStatus && mappedStatus !== "sent") {
          void forwardBaileysMessageStatus(key.id, mappedStatus, key.remoteJid);
        }
      }

      // 2. Native WhatsApp Poll votes
      if (!update?.pollUpdates) continue;
      const stored = sentPollsStore.get(key.id);
      if (!stored) continue;
      try {
        const baileys = await loadBaileysModule();
        if (typeof baileys.getAggregateVotesInPollMessage !== "function") continue;
        const aggregated = baileys.getAggregateVotesInPollMessage({
          message: stored.message?.message,
          pollUpdates: update.pollUpdates,
        });
        const selectedOption = Array.isArray(aggregated)
          ? aggregated.find((item: any) => Array.isArray(item?.voters) && item.voters.length > 0)
          : null;
        const chosenText = selectedOption?.name ? String(selectedOption.name).trim() : "";
        if (!chosenText) continue;

        const voterJid = String(
          update.pollUpdates[0]?.pollUpdateMessageKey?.participant ||
            update.pollUpdates[0]?.pollUpdateMessageKey?.remoteJid ||
            stored.remoteJid ||
            ""
        );
        if (!voterJid || voterJid === "status@broadcast" || voterJid.endsWith("@g.us")) continue;
        let voterDigits = voterJid.replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
        if (voterJid.endsWith("@lid") && entry.lidToPnMap.has(voterDigits)) {
          voterDigits = entry.lidToPnMap.get(voterDigits)!;
        }
        if (voterDigits.length < 10) continue;

        console.log(`[Baileys:${session.instanceName}] Poll vote from ${voterDigits}: ${chosenText}`);
        const channelRows = session.channelId
          ? await db
              .select()
              .from(channelsTable)
              .where(eq(channelsTable.id, session.channelId))
              .limit(1)
          : await db
              .select()
              .from(channelsTable)
              .where(eq(channelsTable.createdBy, session.userId))
              .limit(1);

        const linkedChannel = channelRows[0];
        if (!linkedChannel?.phoneNumberId) continue;

        const { handleWebhook, INTERNAL_BAILEYS_WEBHOOK_SYMBOL } = await import(
          "../../controllers/webhooks.controller"
        );
        const fakeReq: any = {
          method: "POST",
          params: {},
          query: {},
          headers: { "x-conecta-transport": "baileys" },
          [INTERNAL_BAILEYS_WEBHOOK_SYMBOL]: true,
          body: {
            object: "whatsapp_business_account",
            entry: [
              {
                id: linkedChannel.whatsappBusinessAccountId || linkedChannel.id,
                changes: [
                  {
                    field: "messages",
                    value: {
                      messaging_product: "whatsapp",
                      metadata: {
                        display_phone_number: entry.phoneNumber || linkedChannel.phoneNumber || "",
                        phone_number_id: linkedChannel.phoneNumberId,
                      },
                      contacts: [
                        {
                          profile: { name: voterDigits },
                          wa_id: voterDigits,
                        },
                      ],
                      messages: [
                        {
                          from: voterDigits,
                          id: `baileys_poll_vote_${key.id}_${Date.now()}`,
                          timestamp: String(Math.floor(Date.now() / 1000)),
                          type: "text",
                          text: { body: chosenText },
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        };
        const fakeRes: any = {
          status: () => fakeRes,
          json: () => fakeRes,
          send: () => fakeRes,
          sendStatus: () => fakeRes,
        };
        void handleWebhook(fakeReq, fakeRes).catch(() => {});
      } catch (pollErr: any) {
        console.warn(`[Baileys:${session.instanceName}] Poll vote decode skipped:`, pollErr?.message);
      }
    }
  });

  // Listen for incoming messages and log / forward into WhatsWay when channel is linked
  sock.ev.on("messages.upsert", async ({ messages, type }: any) => {
    if (type !== "notify" || !Array.isArray(messages)) return;
    for (const msg of messages) {
      if (!msg?.message || msg.key?.fromMe) continue;
      const remoteJid = String(msg.key?.remoteJid || "");
      if (remoteJid === "status@broadcast" || remoteJid.endsWith("@g.us")) continue;

      // Positive trust signal: someone replied directly to a posted WhatsApp Status!
      const quotedRemote =
        msg.message.extendedTextMessage?.contextInfo?.remoteJid ||
        msg.message.imageMessage?.contextInfo?.remoteJid ||
        msg.message.videoMessage?.contextInfo?.remoteJid ||
        "";
      if (quotedRemote === "status@broadcast") {
        void recordStatusReplyReceived(sessionId);
      }

      const text =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        msg.message.imageMessage?.caption ||
        msg.message.videoMessage?.caption ||
        "";
      if (!text.trim()) continue;
      let fromDigits = remoteJid.replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
      if (remoteJid.endsWith("@lid")) {
        entry.knownLids.add(fromDigits);
        // Resolve real phone number from Baileys v7 remoteJidAlt, lidMapping,
        // or existing Conecta contact with matching name (prevents duplicate 33... LID contacts!)
        let resolvedPn: string | null = null;
        const altJid = String(msg.key?.remoteJidAlt || msg.key?.participantAlt || "");
        if (altJid.endsWith("@s.whatsapp.net")) {
          const pnDigits = altJid.replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
          if (pnDigits.length >= 10) resolvedPn = pnDigits;
        }
        if (!resolvedPn && entry.lidToPnMap.has(fromDigits)) {
          resolvedPn = entry.lidToPnMap.get(fromDigits)!;
        }
        if (!resolvedPn && sock.signalRepository?.lidMapping?.getPNForLID) {
          try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(remoteJid);
            const pnDigits = String(pn || "").replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
            if (pnDigits.length >= 10) resolvedPn = pnDigits;
          } catch {}
        }
        if (!resolvedPn && msg.pushName) {
          try {
            const { contacts: contactsTable } = await import("@shared/schema");
            const { sql } = await import("drizzle-orm");
            const cleanName = String(msg.pushName).trim().toLowerCase();
            const matched = await db
              .select({ phone: contactsTable.phone })
              .from(contactsTable)
              .where(
                and(
                  eq(contactsTable.createdBy, session.userId),
                  sql`LOWER(TRIM(${contactsTable.name})) = ${cleanName}`
                )
              )
              .limit(1);
            const matchedDigits = String(matched[0]?.phone || "").replace(/\D/g, "");
            if (matchedDigits.length >= 10) {
              resolvedPn = matchedDigits;
            }
          } catch {}
        }
        if (resolvedPn) {
          entry.lidToPnMap.set(fromDigits, resolvedPn);
          entry.syncedContactJids.add(`${resolvedPn}@s.whatsapp.net`);
          fromDigits = resolvedPn;
        }
      }
      console.log(`[Baileys:${session.instanceName}] Inbound from ${fromDigits}: ${text.slice(0, 60)}`);

      // Respect STOP / UNSUBSCRIBE opt-out keywords to avoid spam reports
      if (markRecipientOptOutIfKeyword(sessionId, fromDigits, text)) {
        console.log(`[AntiBan:${session.instanceName}] Recipient ${fromDigits} opted out via "${text.trim()}"`);
      }

      // Forward inbound message into Conecta's existing Inbox / AI / Automation pipeline
      try {
        const channelRows = session.channelId
          ? await db
              .select()
              .from(channelsTable)
              .where(eq(channelsTable.id, session.channelId))
              .limit(1)
          : await db
              .select()
              .from(channelsTable)
              .where(eq(channelsTable.createdBy, session.userId))
              .limit(1);

        const linkedChannel = channelRows[0];
        if (linkedChannel?.phoneNumberId) {
          const { handleWebhook, INTERNAL_BAILEYS_WEBHOOK_SYMBOL } = await import(
            "../../controllers/webhooks.controller"
          );
          const fakeReq: any = {
            method: "POST",
            params: {},
            query: {},
            headers: { "x-conecta-transport": "baileys" },
            [INTERNAL_BAILEYS_WEBHOOK_SYMBOL]: true,
            body: {
              object: "whatsapp_business_account",
              entry: [
                {
                  id: linkedChannel.whatsappBusinessAccountId || linkedChannel.id,
                  changes: [
                    {
                      field: "messages",
                      value: {
                        messaging_product: "whatsapp",
                        metadata: {
                          display_phone_number: entry.phoneNumber || linkedChannel.phoneNumber || "",
                          phone_number_id: linkedChannel.phoneNumberId,
                        },
                        contacts: [
                          {
                            profile: { name: msg.pushName || fromDigits },
                            wa_id: fromDigits,
                          },
                        ],
                        messages: [
                          {
                            from: fromDigits,
                            id: msg.key?.id || `baileys_in_${Date.now()}`,
                            timestamp: String(
                              Number(msg.messageTimestamp || Math.floor(Date.now() / 1000))
                            ),
                            type: "text",
                            text: { body: text },
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          };
          const fakeRes: any = {
            status: () => fakeRes,
            json: () => fakeRes,
            send: () => fakeRes,
            sendStatus: () => fakeRes,
          };
          void handleWebhook(fakeReq, fakeRes).catch((err: any) => {
            console.warn(`[Baileys:${session.instanceName}] Inbound forward error:`, err?.message);
          });
        }
      } catch (fwdErr: any) {
        console.warn(`[Baileys:${session.instanceName}] Inbound pipeline skip:`, fwdErr?.message);
      }
    }
  });

  // Give Baileys a brief window to emit the first QR event for responsive API response
  await sleep(1500);

  return {
    sessionId,
    provider: "baileys",
    status: entry.status,
    qrCode: entry.qrCode,
    phoneNumber: entry.phoneNumber,
  };
}

export async function disconnectBaileysSession(sessionId: string): Promise<void> {
  const entry = activeSockets.get(sessionId);
  if (entry) {
    entry.closingIntentionally = true;
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    try {
      await entry.sock.logout();
    } catch {
      try {
        entry.sock.end(undefined);
      } catch {}
    }
    activeSockets.delete(sessionId);
  }

  await db
    .update(whatsappSessions)
    .set({
      status: "disconnected",
      qrCode: null,
      authStateEncrypted: null,
      updatedAt: new Date(),
    })
    .where(eq(whatsappSessions.id, sessionId));
}

export function getBaileysLiveState(sessionId: string): SessionConnectionResult | null {
  const entry = activeSockets.get(sessionId);
  if (!entry) return null;
  return {
    sessionId,
    provider: "baileys",
    status: entry.status,
    qrCode: entry.qrCode,
    phoneNumber: entry.phoneNumber,
  };
}

/**
 * Verifies whether a list of phone numbers are registered on WhatsApp
 * using the live session's `sock.onWhatsApp()` + persistent JID cache.
 */
export async function checkBaileysWhatsAppNumbers(
  sessionId: string,
  phones: string[]
): Promise<{
  connected: boolean;
  results: Record<string, { exists: boolean; normalizedPhone: string }>;
}> {
  const entry = activeSockets.get(sessionId);
  if (!entry || entry.status !== "connected" || typeof entry.sock?.onWhatsApp !== "function") {
    return { connected: false, results: {} };
  }

  const results: Record<string, { exists: boolean; normalizedPhone: string }> = {};
  const toCheck: Array<{ raw: string; digits: string }> = [];

  for (const raw of phones) {
    let digits = String(raw || "").replace(/\D/g, "");
    if (/^2340[789][01]\d{8}$/.test(digits)) {
      digits = `234${digits.slice(4)}`;
    } else if (digits.length === 11 && /^0[789][01]\d{8}$/.test(digits)) {
      digits = `234${digits.slice(1)}`;
    }
    if (digits.length < 10) {
      results[raw] = { exists: false, normalizedPhone: digits };
      continue;
    }

    const cached = getCachedJidExists(sessionId, digits);
    if (cached !== null) {
      results[raw] = { exists: cached, normalizedPhone: digits };
    } else {
      toCheck.push({ raw, digits });
    }
  }

  // Anti-ban: cap uncached onWhatsApp lookups per call and throttle small batches (3 at a time) with random jitter
  const cappedToCheck = toCheck.slice(0, 25);
  for (let i = 0; i < cappedToCheck.length; i += 3) {
    if (i > 0) {
      await sleep(2000 + Math.floor(Math.random() * 2000));
    }
    const batch = cappedToCheck.slice(i, i + 3);
    const uniqueDigits = Array.from(new Set(batch.map((b) => b.digits)));
    try {
      const checked = await entry.sock.onWhatsApp(...uniqueDigits);
      const existsMap = new Map<string, boolean>();
      if (Array.isArray(checked)) {
        for (const row of checked) {
          const jidDigits = String(row?.jid || "").replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
          if (jidDigits) {
            existsMap.set(jidDigits, Boolean(row?.exists));
            existsMap.set(jidDigits.slice(-10), Boolean(row?.exists));
          }
        }
      }
      for (const item of batch) {
        const found =
          existsMap.get(item.digits) ??
          existsMap.get(item.digits.slice(-10)) ??
          false;
        setCachedJidExists(sessionId, item.digits, found);
        results[item.raw] = { exists: found, normalizedPhone: item.digits };
      }
    } catch {
      // Fall back to individual checks if batch query errors
      for (const item of batch) {
        try {
          const single = await entry.sock.onWhatsApp(item.digits);
          const found = Array.isArray(single) && single.some((r: any) => r?.exists);
          setCachedJidExists(sessionId, item.digits, found);
          results[item.raw] = { exists: found, normalizedPhone: item.digits };
        } catch {
          // Unable to verify right now — omit rather than falsely marking absent
        }
      }
    }
  }

  return { connected: true, results };
}

async function resolveOutboundTargetJid(
  entry: ActiveSocket,
  rawTo: string,
  checkRegistered: boolean
): Promise<{ jid: string; digits: string; isLid: boolean; registered: boolean }> {
  if (rawTo.includes("@")) {
    const isLid = rawTo.endsWith("@lid");
    const digits = rawTo.replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
    return { jid: rawTo, digits, isLid, registered: true };
  }

  const digits = String(rawTo || "").replace(/\D/g, "");
  if (entry.lidToPnMap.has(digits)) {
    const pn = entry.lidToPnMap.get(digits)!;
    return { jid: `${pn}@s.whatsapp.net`, digits: pn, isLid: false, registered: true };
  }

  if (entry.knownLids.has(digits)) {
    if (entry.sock?.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const pn = await entry.sock.signalRepository.lidMapping.getPNForLID(`${digits}@lid`);
        const pnDigits = String(pn || "").replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
        if (pnDigits.length >= 10) {
          entry.lidToPnMap.set(digits, pnDigits);
          return { jid: `${pnDigits}@s.whatsapp.net`, digits: pnDigits, isLid: false, registered: true };
        }
      } catch {}
    }
    return { jid: `${digits}@lid`, digits, isLid: true, registered: true };
  }

  if (!checkRegistered) {
    if (digits.length >= 14) {
      const cached = getCachedJidExists(entry.sessionId, digits);
      if (cached === false) {
        return { jid: `${digits}@lid`, digits, isLid: true, registered: true };
      }
    }
    return { jid: toWhatsAppJid(digits), digits, isLid: false, registered: true };
  }

  let exists = getCachedJidExists(entry.sessionId, digits);
  if (exists === null && typeof entry.sock.onWhatsApp === "function" && digits.length >= 10) {
    try {
      const check = await entry.sock.onWhatsApp(digits);
      exists = Array.isArray(check) && check.some((r: any) => r?.exists);
      setCachedJidExists(entry.sessionId, digits, exists);
    } catch {
      exists = true;
    }
  }

  if (exists === false) {
    if (entry.sock?.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const pn = await entry.sock.signalRepository.lidMapping.getPNForLID(`${digits}@lid`);
        const pnDigits = String(pn || "").replace(/@.+$/, "").split(":")[0].replace(/\D/g, "");
        if (pnDigits.length >= 10) {
          entry.lidToPnMap.set(digits, pnDigits);
          return { jid: `${pnDigits}@s.whatsapp.net`, digits: pnDigits, isLid: false, registered: true };
        }
      } catch {}
    }
    if (digits.length >= 14) {
      entry.knownLids.add(digits);
      return { jid: `${digits}@lid`, digits, isLid: true, registered: true };
    }
    return { jid: `${digits}@s.whatsapp.net`, digits, isLid: false, registered: false };
  }

  return { jid: `${digits}@s.whatsapp.net`, digits, isLid: false, registered: true };
}

/**
 * Sends a live WhatsApp typing indicator ("composing" / "paused") directly
 * from Conecta's Inbox to the recipient's WhatsApp client.
 */
export async function sendBaileysTypingIndicator(
  sessionId: string,
  toPhone: string,
  state: "composing" | "paused"
): Promise<boolean> {
  const entry = activeSockets.get(sessionId);
  if (!entry || entry.status !== "connected" || !entry.sock) return false;
  const target = await resolveOutboundTargetJid(entry, toPhone, false);
  if (target.digits.length < 10) return false;
  try {
    await entry.sock.sendPresenceUpdate(state, target.jid);
    return true;
  } catch {
    return false;
  }
}

async function getConnectedSocket(sessionId: string): Promise<ActiveSocket> {
  const entry = activeSockets.get(sessionId);
  if (entry && entry.status === "connected" && entry.sock) {
    return entry;
  }
  throw new Error("Baileys WhatsApp session is not connected. Please scan the QR code in Status Studio.");
}

export async function sendBaileysTextMessage(
  sessionId: string,
  payload: SendTextPayload
): Promise<TransportSendResult> {
  return runWithSessionMutex(sessionId, async () => {
    try {
      const entry = await getConnectedSocket(sessionId);
      const settings = await getStatusProviderSettings();
      const target = await resolveOutboundTargetJid(entry, payload.to, true);
      const { jid, digits } = target;

      // 1. Respect opt-out / STOP requests (prevents spam reports & bans)
      if (isRecipientOptedOut(sessionId, digits)) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: recipient opted out (STOP).`,
        };
      }

      // 2. Reject truly invalid non-WhatsApp phone numbers (never blocks @lid privacy chats)
      if (!target.registered) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: number is not registered on WhatsApp.`,
        };
      }

      // 4. Enforce randomized inter-message spacing & burst cooldown every N messages
      await enforceOutboundDmPacing(sessionId, settings);

      // 5. Humanized typing simulation (anti-flag)
      if (settings.enableTypingSimulation) {
        try {
          await entry.sock.sendPresenceUpdate("composing", jid);
          await sleep(getTypingDurationMs(payload.text));
          await entry.sock.sendPresenceUpdate("paused", jid);
        } catch {
          // Presence errors are non-fatal
        }
      }

      const content: any = { text: payload.text };
      const options: any = {};
      if (payload.quotedMessageId) {
        options.quoted = { key: { id: payload.quotedMessageId, remoteJid: jid } };
      }

      const sent = await entry.sock.sendMessage(jid, content, options);
      recordOutboundMessageHash(sessionId, jid, payload.text);
      await recordSessionSendSuccess(sessionId, "message");
      return {
        success: true,
        provider: "baileys",
        messageId: sent?.key?.id,
      };
    } catch (err: any) {
      const rateLimited = isRateLimitError(err);
      const loggedOut = err?.output?.statusCode === 401 || err?.output?.statusCode === 403;
      await recordSessionSendError(sessionId, err?.message || "Send failed", {
        rateLimited,
        loggedOut,
      });
      return {
        success: false,
        provider: "baileys",
        error: err?.message || "Failed to send message via Baileys",
        rateLimited,
        loggedOut,
      };
    }
  });
}

export async function sendBaileysPollMessage(
  sessionId: string,
  payload: SendPollPayload
): Promise<TransportSendResult> {
  return runWithSessionMutex(sessionId, async () => {
    try {
      const entry = await getConnectedSocket(sessionId);
      const settings = await getStatusProviderSettings();
      const target = await resolveOutboundTargetJid(entry, payload.to, true);
      const { jid, digits } = target;

      const cleanValues = Array.from(
        new Set(
          (Array.isArray(payload.values) ? payload.values : [])
            .map((v) => String(v || "").trim().slice(0, 100))
            .filter(Boolean)
        )
      ).slice(0, 12);

      if (cleanValues.length < 2) {
        return {
          success: false,
          provider: "baileys",
          error: "WhatsApp polls require at least 2 distinct options.",
        };
      }

      if (isRecipientOptedOut(sessionId, digits)) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: recipient opted out (STOP).`,
        };
      }

      if (!target.registered) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: number is not registered on WhatsApp.`,
        };
      }

      await enforceOutboundDmPacing(sessionId, settings);

      const pollName = String(payload.name || "Choose an option").trim().slice(0, 255);
      const selectableCount = Math.max(
        1,
        Math.min(cleanValues.length, Number(payload.selectableCount) || 1)
      );

      const sent = await entry.sock.sendMessage(jid, {
        poll: {
          name: pollName,
          values: cleanValues,
          selectableCount,
        },
      });

      rememberSentPoll(sent?.key?.id, {
        message: sent,
        name: pollName,
        values: cleanValues,
        remoteJid: jid,
        pollUpdates: [],
      });

      await recordSessionSendSuccess(sessionId, "message");
      return {
        success: true,
        provider: "baileys",
        messageId: sent?.key?.id,
      };
    } catch (err: any) {
      const rateLimited = isRateLimitError(err);
      const loggedOut = err?.output?.statusCode === 401 || err?.output?.statusCode === 403;
      await recordSessionSendError(sessionId, err?.message || "Poll send failed", {
        rateLimited,
        loggedOut,
      });
      return {
        success: false,
        provider: "baileys",
        error: err?.message || "Failed to send poll via Baileys",
        rateLimited,
        loggedOut,
      };
    }
  });
}

export async function sendBaileysLocationMessage(
  sessionId: string,
  payload: SendLocationPayload
): Promise<TransportSendResult> {
  return runWithSessionMutex(sessionId, async () => {
    try {
      const entry = await getConnectedSocket(sessionId);
      const settings = await getStatusProviderSettings();
      const target = await resolveOutboundTargetJid(entry, payload.to, true);
      const { jid, digits } = target;

      if (isRecipientOptedOut(sessionId, digits)) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: recipient opted out (STOP).`,
        };
      }

      if (!target.registered) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: number is not registered on WhatsApp.`,
        };
      }

      await enforceOutboundDmPacing(sessionId, settings);

      const sent = await entry.sock.sendMessage(jid, {
        location: {
          degreesLatitude: Number(payload.latitude),
          degreesLongitude: Number(payload.longitude),
          name: payload.name || undefined,
          address: payload.address || undefined,
        },
      });

      await recordSessionSendSuccess(sessionId, "message");
      return {
        success: true,
        provider: "baileys",
        messageId: sent?.key?.id,
      };
    } catch (err: any) {
      const rateLimited = isRateLimitError(err);
      const loggedOut = err?.output?.statusCode === 401 || err?.output?.statusCode === 403;
      await recordSessionSendError(sessionId, err?.message || "Location send failed", {
        rateLimited,
        loggedOut,
      });
      return {
        success: false,
        provider: "baileys",
        error: err?.message || "Failed to send location via Baileys",
        rateLimited,
        loggedOut,
      };
    }
  });
}

export async function sendBaileysMediaMessage(
  sessionId: string,
  payload: SendMediaPayload
): Promise<TransportSendResult> {
  return runWithSessionMutex(sessionId, async () => {
    try {
      const entry = await getConnectedSocket(sessionId);
      const settings = await getStatusProviderSettings();
      const target = await resolveOutboundTargetJid(entry, payload.to, false);
      const { jid, digits } = target;

      if (isRecipientOptedOut(sessionId, digits)) {
        return {
          success: false,
          provider: "baileys",
          error: `Skipped ${digits}: recipient opted out (STOP).`,
        };
      }

      await enforceOutboundDmPacing(sessionId, settings);

      const mediaSource: any = payload.buffer
        ? payload.buffer
        : payload.mediaUrl
          ? { url: payload.mediaUrl }
          : null;
      if (!mediaSource) {
        return { success: false, provider: "baileys", error: "Media file buffer or URL is required." };
      }

      let messageContent: any;

      if (payload.mediaType === "image") {
        messageContent = { image: mediaSource, caption: payload.caption || undefined };
      } else if (payload.mediaType === "video") {
        messageContent = { video: mediaSource, caption: payload.caption || undefined };
      } else if (payload.mediaType === "audio") {
        messageContent = {
          audio: mediaSource,
          mimetype: payload.mimeType || "audio/mp4",
        };
      } else {
        messageContent = {
          document: mediaSource,
          fileName: payload.fileName || "document",
          mimetype: payload.mimeType || "application/octet-stream",
          caption: payload.caption || undefined,
        };
      }

      const sent = await entry.sock.sendMessage(jid, messageContent);
      await recordSessionSendSuccess(sessionId, "message");
      return {
        success: true,
        provider: "baileys",
        messageId: sent?.key?.id,
      };
    } catch (err: any) {
      const rateLimited = isRateLimitError(err);
      await recordSessionSendError(sessionId, err?.message || "Media send failed", { rateLimited });
      return {
        success: false,
        provider: "baileys",
        error: err?.message || "Failed to send media via Baileys",
        rateLimited,
      };
    }
  });
}

function buildStatusJidList(entry: ActiveSocket, extraJids?: string[]): string[] {
  const jidSet = new Set<string>();
  const meRaw = entry.sock?.user?.id || "";
  const meDigits = meRaw.split(":")[0].split("@")[0].replace(/\D/g, "") || entry.phoneNumber || "";
  if (meDigits) {
    // Always include the sender's own JID so the status reflects in "My Status"
    jidSet.add(`${meDigits}@s.whatsapp.net`);
  }
  if (Array.isArray(extraJids)) {
    for (const j of extraJids) {
      const digits = String(j || "").split("@")[0].split(":")[0].replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) {
        jidSet.add(`${digits}@s.whatsapp.net`);
      }
    }
  }
  for (const j of entry.syncedContactJids) {
    jidSet.add(j);
    if (jidSet.size >= 250) break;
  }
  return Array.from(jidSet);
}

export async function sendBaileysTextStatus(
  sessionId: string,
  payload: SendTextStatusPayload
): Promise<TransportSendResult> {
  return runWithSessionMutex(sessionId, async () => {
    try {
      const entry = await getConnectedSocket(sessionId);
      const statusJid = "status@broadcast";
      const statusJidList = buildStatusJidList(entry, payload.statusJidList);

      const options: Record<string, any> = {
        backgroundColor: payload.backgroundColor || "#075E54",
        font: typeof payload.font === "number" ? payload.font : 1,
        broadcast: true,
        statusJidList,
      };

      const sent = await entry.sock.sendMessage(
        statusJid,
        { text: payload.text },
        options
      );
      console.log(
        `[Baileys:${entry.instanceName}] Text status sent (id=${sent?.key?.id}, recipients=${statusJidList.length})`
      );
      await recordSessionSendSuccess(sessionId, "status");
      return {
        success: true,
        provider: "baileys",
        messageId: sent?.key?.id,
      };
    } catch (err: any) {
      const rateLimited = isRateLimitError(err);
      const loggedOut = err?.output?.statusCode === 401 || err?.output?.statusCode === 403;
      await recordSessionSendError(sessionId, err?.message || "Status send failed", {
        rateLimited,
        loggedOut,
      });
      return {
        success: false,
        provider: "baileys",
        error: err?.message || "Failed to post text status via Baileys",
        rateLimited,
        loggedOut,
      };
    }
  });
}

export async function sendBaileysMediaStatus(
  sessionId: string,
  payload: SendMediaStatusPayload
): Promise<TransportSendResult> {
  return runWithSessionMutex(sessionId, async () => {
    try {
      const entry = await getConnectedSocket(sessionId);
      const statusJid = "status@broadcast";
      const statusJidList = buildStatusJidList(entry, payload.statusJidList);

      const content =
        payload.mediaType === "video"
          ? { video: { url: payload.mediaUrl }, caption: payload.caption || undefined }
          : { image: { url: payload.mediaUrl }, caption: payload.caption || undefined };

      const options: Record<string, any> = {
        broadcast: true,
        statusJidList,
      };

      const sent = await entry.sock.sendMessage(statusJid, content, options);
      console.log(
        `[Baileys:${entry.instanceName}] Media status sent (id=${sent?.key?.id}, recipients=${statusJidList.length})`
      );
      await recordSessionSendSuccess(sessionId, "status");
      return {
        success: true,
        provider: "baileys",
        messageId: sent?.key?.id,
      };
    } catch (err: any) {
      const rateLimited = isRateLimitError(err);
      await recordSessionSendError(sessionId, err?.message || "Media status failed", { rateLimited });
      return {
        success: false,
        provider: "baileys",
        error: err?.message || "Failed to post media status via Baileys",
        rateLimited,
      };
    }
  });
}

/**
 * Restores previously paired Baileys sessions on server boot with staggered
 * startup delays so multiple accounts don't burst reconnect at the exact same second.
 */
export async function restoreConnectedBaileysSessions(): Promise<void> {
  try {
    const settings = await getStatusProviderSettings();
    if (!settings.isEnabled || settings.activeProvider === "cloud_api") {
      return;
    }

    const sessions = await db
      .select({
        id: whatsappSessions.id,
        providerType: whatsappSessions.providerType,
        authStateEncrypted: whatsappSessions.authStateEncrypted,
        instanceName: whatsappSessions.instanceName,
      })
      .from(whatsappSessions);

    const baileysSessions = sessions.filter(
      (s) => s.providerType === "baileys" && Boolean(s.authStateEncrypted)
    );

    if (baileysSessions.length === 0) return;

    console.log(`[Baileys] Restoring ${baileysSessions.length} paired session(s) with safe stagger...`);
    for (let i = 0; i < baileysSessions.length; i++) {
      const s = baileysSessions[i];
      setTimeout(() => {
        void connectBaileysSession(s.id).catch((err) => {
          console.error(`[Baileys:${s.instanceName}] Boot restore error:`, err?.message);
        });
      }, (i + 1) * 3500);
    }
  } catch (err: any) {
    console.warn("[Baileys] Session restore skipped:", err?.message);
  }
}
