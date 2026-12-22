import { storage } from "../storage";
import { diployLogger, HTTP_STATUS, DIPLOY_BRAND } from "@diploy/core";
import { AppError } from "../middlewares/error.middleware";
import { db } from "../db";
import { contacts as contactsTable, conversations as conversationsTable, messages as messagesTable } from "@shared/schema";
import { and, eq } from "drizzle-orm";


const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || "v25.0";

export async function sendBusinessMessage({
  to,
  message,
  templateName,
  parameters,
  buttonParameters,
  quickReplyPayloads,
  mediaId,
  channelId,
  conversationId,
}: {
  to: string;
  message?: string;
  templateName?: string;
  parameters?: string[];
  buttonParameters?: string[];
  quickReplyPayloads?: string[];
  mediaId?: string | null;
  channelId?: string;
  conversationId?: string;
}) {
  /* ───── Resolve channel ───── */
  if (!channelId) {
    const active = await storage.getActiveChannel();
    if (!active) throw new AppError(400, "No active channel");
    channelId = active.id;
  }

  const channel = await storage.getChannel(channelId);
  if (!channel) throw new AppError(404, "Channel not found");

  let result;
  let sentText = message || "";

  /* ───────── TEMPLATE MESSAGE ───────── */
  if (templateName) {
    const components: any[] = [];

    // HEADER IMAGE
    if (mediaId) {
      components.push({
        type: "header",
        parameters: [
          {
            type: "image",
            image: { id: mediaId },
          },
        ],
      });
    }

    // BODY VARIABLES
    if (parameters && parameters.length > 0) {
      components.push({
        type: "body",
        parameters: parameters.map((val) => ({
          type: "text",
          text: String(val),
        })),
      });
    }


    // URL BUTTON VARIABLES
if (buttonParameters?.length) {
  buttonParameters.forEach((value) => {
    components.push({
      type: "button",
      sub_type: "url",
      index: String(components.filter(c => c.type === "button").length),
      parameters: [
        {
          type: "text",
          text: value,
        },
      ],
    });
  });
}


if (quickReplyPayloads?.length) {
  quickReplyPayloads.forEach((payload, idx) => {
    components.push({
      type: "button",
      sub_type: "quick_reply",
      index: String(components.filter(c => c.type === "button").length),
      parameters: [{ type: "payload", payload }],
    });
  });
}
    const payload = {
      messaging_product: "whatsapp",
      to: to.replace(/\D/g, ""),
      type: "template",
      template: {
        name: templateName,
        language: { code: "en_US" },
        ...(components.length > 0 ? { components } : {}), // ✅ SAFE
      },
    };

    console.log(
      "🚀 FINAL WhatsApp TEMPLATE PAYLOAD:",
      JSON.stringify(payload, null, 2)
    );

    const {
      getActiveBaileysSessionForChannel,
      dispatchTemplateViaBaileys,
      formatMetaMessageResponse,
    } = await import("./whatsapp-transport/transport-dispatcher.service");
    const baileysSession = await getActiveBaileysSessionForChannel(channel);

    if (baileysSession) {
      let templateRow: any = templateName ? { name: templateName, body: message } : null;
      if (templateName) {
        try {
          const { storage } = await import("../storage");
          templateRow =
            (await storage.getTemplateByNameAndChannel(templateName, channel.id)) ||
            (await storage.getTemplatesByName(templateName))[0] ||
            templateRow;
        } catch {}
      }
      const sendRes = await dispatchTemplateViaBaileys(
        baileysSession.id,
        to.replace(/\D/g, ""),
        templateRow,
        { components, fallbackName: templateName }
      );
      if (!sendRes.success) {
        throw new Error(sendRes.error || "Template send failed via Baileys");
      }
      result = formatMetaMessageResponse(to, sendRes.messageId, "baileys");
      sentText = sendRes.renderedText;
    } else {
      const response = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${channel.phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${channel.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }
      );

      if (!response.ok) {
        const err = await response.json();
        console.error("WhatsApp API Error:", err);
        throw new Error(err.error?.message || "Template send failed");
      }

      result = await response.json();
      sentText = templateName; // fallback for conversation
    }
  }

  /* ───────── TEXT MESSAGE ───────── */
  else {
    const {
      getActiveBaileysSessionForChannel,
      dispatchTextMessage,
      formatMetaMessageResponse,
    } = await import("./whatsapp-transport/transport-dispatcher.service");
    const baileysSession = await getActiveBaileysSessionForChannel(channel);

    if (baileysSession) {
      const sendRes = await dispatchTextMessage(baileysSession.id, {
        to: to.replace(/\D/g, ""),
        text: message || "Test message",
      });
      if (!sendRes.success) {
        throw new Error(sendRes.error || "Text send failed via Baileys");
      }
      result = formatMetaMessageResponse(to, sendRes.messageId, "baileys");
    } else {
      const payload = {
        messaging_product: "whatsapp",
        to: to.replace(/\D/g, ""),
        type: "text",
        text: { body: message || "Test message" },
      };

      const response = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${channel.phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${channel.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }
      );

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error?.message || "Text send failed");
      }

      result = await response.json();
    }
  }

  /* ───── Conversation handling (transactional) ─────
   * Wrap contact-resolve, conversation-create, message-insert and the
   * conversation last-message status update in a single DB transaction.
   * If anything in this block fails, we don't end up with an orphan
   * contact or conversation that has no message attached.
   */
  const { conversation, createdMessage } = await db.transaction(async (tx) => {
    let conv: any = null;
    if (conversationId) {
      const [row] = await tx.select().from(conversationsTable).where(eq(conversationsTable.id, conversationId)).limit(1);
      conv = row || null;
    } else {
      const [row] = await tx.select().from(conversationsTable).where(eq(conversationsTable.contactPhone, to)).limit(1);
      conv = row || null;
    }

    if (!conv) {
      let [contact] = await tx.select().from(contactsTable).where(eq(contactsTable.phone, to)).limit(1);
      if (!contact) {
        // Tenant-scope the new contact to the channel owner so it shows up in
        // tenant-aware queries like getContactsByTenant. createdBy is set to
        // the same id so audit/ownership matches the tenant.
        const ownerId = (channel as any)?.createdBy || "";
        [contact] = await tx.insert(contactsTable).values({
          name: to,
          phone: to,
          channelId: channelId!,
          tenantId: ownerId || null,
          createdBy: ownerId || "",
        }).returning();
      }

      [conv] = await tx.insert(conversationsTable).values({
        contactId: contact.id,
        contactPhone: to,
        contactName: contact.name || to,
        channelId: channelId!,
        unreadCount: 0,
      }).returning();
    }

    const [msg] = await tx.insert(messagesTable).values({
      conversationId: conv.id,
      content: sentText,
      status: "sent",
      whatsappMessageId: result.messages?.[0]?.id,
    }).returning();

    await tx.update(conversationsTable)
      .set({ lastMessageAt: new Date(), lastMessageText: sentText })
      .where(eq(conversationsTable.id, conv.id));

    return { conversation: conv, createdMessage: msg };
  });

  if ((global as any).broadcastToConversation) {
    (global as any).broadcastToConversation(conversation.id, {
      type: "new-message",
      message: createdMessage,
    });
  }

  return {
    success: true,
    messageId: result.messages?.[0]?.id,
    conversationId: conversation.id,
  };
}
