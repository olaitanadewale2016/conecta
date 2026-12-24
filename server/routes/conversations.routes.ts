/**
 * ============================================================
 * © 2025 Diploy — a brand of Bisht Technologies Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Distributed under the Envato / CodeCanyon License Agreement.
 * Licensed to the purchaser for use as defined by the
 * Envato Market (CodeCanyon) Regular or Extended License.
 *
 * You are NOT permitted to redistribute, resell, sublicense,
 * or share this source code, in whole or in part.
 * Respect the author's rights and Envato licensing terms.
 * ============================================================
 */

import type { Express } from "express";
import { diployLogger, HTTP_STATUS, DIPLOY_BRAND } from "@diploy/core";
import * as conversationsController from "../controllers/conversations.controller";
import * as conversationPinsController from "../controllers/conversation-pins.controller";
import { validateRequest } from "../middlewares/validation.middleware";
import { insertConversationSchema,PERMISSIONS } from "@shared/schema";
import { extractChannelId } from "../middlewares/channel.middleware";
import { storage } from "../storage";
import { requireAuth, requirePermission } from "../middlewares/auth.middleware";
import { cancelConversationAutomation, getConversationAutomationStatus } from "server/controllers/webhooks.controller";

export function registerConversationRoutes(app: Express) {
  // Get unread count
  app.get('/api/conversations/unread-count', requireAuth, async (req, res) => {
    try {
      const activeChannel = await storage.getActiveChannel();
      if (!activeChannel) {
        return res.json({ count: 0 });
      }
      
      const conversations = await storage.getConversationsByChannel(activeChannel.id);
      const unreadCount = conversations.reduce((sum, conv) => sum + (conv.unreadCount || 0), 0);
      
      res.json({ count: unreadCount });
    } catch (error) {
      console.error('Error getting unread count:', error);
      res.json({ count: 0 });
    }
  });
  
  // Get all conversations
  app.get("/api/conversations",
    requireAuth,
    extractChannelId,
    conversationsController.getConversations
  );

  // Pinned conversations (per user)
  app.get("/api/conversations/pins", requireAuth, conversationPinsController.listPins);
  app.post("/api/conversations/:id/pin", requireAuth, conversationPinsController.pinConversation);
  app.delete("/api/conversations/:id/pin", requireAuth, conversationPinsController.unpinConversation);

  // Start or open a direct WhatsApp chat with any phone number, lead, or existing contact
  app.post("/api/conversations/start", requireAuth, async (req, res) => {
    try {
      const sessionUser = ((req as any).session?.user ?? req.user) as any;
      const userId = sessionUser?.id;
      const ownerId =
        sessionUser?.role === "team" && sessionUser?.createdBy
          ? sessionUser.createdBy
          : userId;

      const requestedChannelId = req.body?.channelId ? String(req.body.channelId) : null;
      let channel = requestedChannelId ? await storage.getChannel(requestedChannelId) : undefined;
      if (!channel && ownerId) {
        channel =
          (await storage.getActiveChannelByUserId(ownerId)) ||
          (await storage.getChannelsByUserId(ownerId))[0];
      }
      if (!channel) {
        channel = await storage.getActiveChannel();
      }
      if (!channel) {
        return res.status(400).json({
          success: false,
          message: "No active WhatsApp channel found. Connect your WhatsApp number first.",
        });
      }

      const rawPhone = String(req.body?.phone || "").trim();
      const rawName = String(req.body?.name || "").trim();
      const requestedContactId = req.body?.contactId ? String(req.body.contactId) : null;

      let contact: any = null;
      if (requestedContactId) {
        contact = await storage.getContact(requestedContactId);
      }

      let cleanPhone = rawPhone.replace(/\D/g, "");
      if (contact && !cleanPhone) {
        cleanPhone = String(contact.phone || "").replace(/\D/g, "");
      }

      if (!contact && cleanPhone.length < 7) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid phone number (with country code) or select a contact.",
        });
      }

      if (!contact) {
        contact = await storage.getContactByPhoneAndChannel(cleanPhone, channel.id);
      }
      if (!contact && cleanPhone) {
        const allChannelContacts = await storage.getContactsByChannel(channel.id);
        const tail10 = cleanPhone.slice(-10);
        contact = allChannelContacts.find(
          (c) => String(c.phone || "").replace(/\D/g, "").endsWith(tail10)
        );
      }
      if (!contact) {
        contact = await storage.createContact({
          channelId: channel.id,
          name: rawName || cleanPhone,
          phone: cleanPhone,
          source: "direct_chat",
        } as any);
      }

      const existingConvs = await storage.getConversationsByChannel(channel.id);
      const tail10 = cleanPhone.slice(-10);
      let conversation = existingConvs.find((c) => {
        if (contact && c.contactId === contact.id) return true;
        const convDigits = String(c.contactPhone || "").replace(/\D/g, "");
        return Boolean(tail10 && convDigits && convDigits.endsWith(tail10));
      });

      if (!conversation) {
        conversation = await storage.createConversation({
          channelId: channel.id,
          contactId: contact.id,
          contactPhone: contact.phone || cleanPhone,
          contactName: contact.name || rawName || cleanPhone,
          status: "open",
          type: "whatsapp",
          unreadCount: 0,
        } as any);
      }

      return res.json({
        success: true,
        data: conversation,
        contact,
      });
    } catch (error: any) {
      console.error("Error starting direct conversation:", error);
      return res.status(500).json({
        success: false,
        message: error?.message || "Failed to start conversation",
      });
    }
  });

  // Get single conversation
  app.get("/api/conversations/:id", requireAuth, conversationsController.getConversation);

  // Create conversation
  app.post("/api/conversations",
    requireAuth,
    validateRequest(insertConversationSchema),
    conversationsController.createConversation
  );

  // Update conversation
  app.put("/api/conversations/:id",
    requireAuth,
    requirePermission(PERMISSIONS.INBOX_ASSIGN),
    conversationsController.updateConversation
  );

  // Delete conversation
  app.delete("/api/conversations/:id", requireAuth, conversationsController.deleteConversation);

  // Mark conversation as read
  app.put("/api/conversations/:id/read", requireAuth, conversationsController.markAsRead);

  // Live typing indicator bridge (Inbox composer -> Baileys WhatsApp presence)
  app.post("/api/conversations/:id/typing", requireAuth, async (req, res) => {
    try {
      const conversation = await storage.getConversation(req.params.id);
      if (!conversation || !conversation.channelId || !conversation.contactPhone) {
        return res.json({ ok: false });
      }
      const channel = await storage.getChannel(conversation.channelId);
      if (!channel) return res.json({ ok: false });

      const { getActiveBaileysSessionForChannel } = await import(
        "../services/whatsapp-transport/transport-dispatcher.service"
      );
      const { sendBaileysTypingIndicator } = await import(
        "../services/whatsapp-transport/baileys.adapter"
      );
      const session = await getActiveBaileysSessionForChannel(channel);
      if (!session) return res.json({ ok: false });

      const state = req.body?.typing ? "composing" : "paused";
      const sent = await sendBaileysTypingIndicator(
        session.id,
        conversation.contactPhone,
        state
      );
      return res.json({ ok: sent, state });
    } catch {
      return res.json({ ok: false });
    }
  });

  // Update conversation status
  app.patch("/api/conversations/:id/status", requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;
      
      if (!['open', 'resolved', 'closed'].includes(status)) {
        return res.status(400).json({ 
          message: 'Invalid status. Must be open, resolved, or closed' 
        });
      }
      
      await storage.updateConversation(id, { status });
      res.json({ success: true });
    } catch (error) {
      console.error('Error updating conversation status:', error);
      res.status(500).json({ message: 'Failed to update conversation status' });
    }
  });



  app.get('/api/conversations/:conversationId/automation-status', requireAuth, getConversationAutomationStatus);
  app.post('/api/conversations/:conversationId/cancel-automation', requireAuth, cancelConversationAutomation);

}