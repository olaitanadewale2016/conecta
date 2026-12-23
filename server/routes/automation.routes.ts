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

import { z } from "zod";
import { diployLogger, HTTP_STATUS, DIPLOY_BRAND } from "@diploy/core";
import type { Express } from "express";

import { insertAutomationSchema, insertAutomationNodeSchema } from "@shared/schema";
import { requireAuth } from "../middlewares/auth.middleware";
import { extractChannelId } from "../middlewares/channel.middleware";
// import * as automationController from "../controllers/automation.controller";

import {
  getAutomations,
  getAutomation,
  createAutomation,
  updateAutomation,
  deleteAutomation,
  toggleAutomation,
  saveAutomationNodes,
  saveAutomationEdges,
  startAutomationExecution,
  logAutomationNodeExecution,
  getExecutionStatus,
  getAutomationExecutions,
  triggerNewConversation,
  triggerMessageReceived,
  seedAutomationTemplates
} from "../controllers/automation.controller";
import { cleanupExpiredExecutions, getAllPendingExecutions } from "server/controllers/webhooks.controller";
import { handleDigitalOceanUpload, upload } from "server/middlewares/upload.middleware";
import { requireSubscription } from "server/middlewares/requireSubscription";

// Schema for automation + nodes (used for builder save)
const automationWithNodesSchema = z.object({
  automation: insertAutomationSchema,
  nodes: z.array(insertAutomationNodeSchema),
});





export function registerAutomationRoutes(app: Express) {
  //
  // ─── AUTOMATION CRUD ──────────────────────────────────────────────
  //


  // Get all automations
  app.get(
    "/api/automations",
    requireAuth,
    extractChannelId,
    getAutomations
  );

  // Get single automation with nodes
  app.get(
    "/api/automations/:id",
    requireAuth,
    extractChannelId,
    getAutomation
  );

  // Create automation
  app.post(
    "/api/automations",
    requireAuth,
    extractChannelId,
    requireSubscription("automation"),
    upload.any(),
    handleDigitalOceanUpload,
    createAutomation
  );

  // Update automation
  app.put(
    "/api/automations/:id",
    requireAuth,
    extractChannelId,
    upload.any(),
    handleDigitalOceanUpload,
    updateAutomation
  );

  // Delete automation
  app.delete(
    "/api/automations/:id",
    requireAuth,
    extractChannelId,
    deleteAutomation
  );

  // Toggle status active/inactive
  app.post(
    "/api/automations/:id/toggle",
    requireAuth,
    extractChannelId,
    toggleAutomation
  );

  //
  // ─── NODES (visual builder) ──────────────────────────────────────
  //

  // Save automation nodes (bulk replace from builder)
  app.post(
    "/api/automations/:automationId/nodes",
    requireAuth,
    extractChannelId,
    saveAutomationNodes
  );

    // Save automation edges (bulk replace from builder)
  app.post(
    "/api/automations/:automationId/edges",
    requireAuth,
    extractChannelId,
    saveAutomationEdges
  );

  //
  // ─── EXECUTION ───────────────────────────────────────────────────
  //

  // Start execution for a contact/conversation
  app.post(
    "/api/automations/:automationId/executions",
    requireAuth,
    extractChannelId,
    startAutomationExecution
  );

  // Log node execution (worker will call this per node)
  app.post(
    "/api/automations/executions/:executionId/logs",
    requireAuth,
    extractChannelId,
    logAutomationNodeExecution
  );

  // Alias kept for backward compatibility with older clients.
  app.post("/api/automations/:automationId/execute", requireAuth, startAutomationExecution);
  app.get("/api/automations/:id/executions", requireAuth, getAutomationExecutions);
  app.get("/api/automations/executions/:executionId/status", requireAuth, getExecutionStatus);

  app.post("/api/automations/triggers/new-conversation", requireAuth, triggerNewConversation);
  app.post("/api/automations/triggers/message-received", requireAuth, triggerMessageReceived);

  app.get('/api/automations/pending-executions', requireAuth, getAllPendingExecutions);
  app.post('/api/automations/cleanup-expired', requireAuth, cleanupExpiredExecutions);

  app.post('/api/automations/seed-templates', requireAuth, seedAutomationTemplates);

  // AI Prompt -> Automation Flow generator (uses superadmin's global Gemini/AI config)
  app.post(
    "/api/automations/ai-generate",
    requireAuth,
    extractChannelId,
    requireSubscription("automation"),
    async (req: any, res: any) => {
      try {
        const prompt = String(req.body?.prompt || "").trim();
        const channelId = req.body?.channelId || req.channelId || null;
        if (!prompt || prompt.length < 5) {
          return res.status(400).json({
            success: false,
            error: "Please describe the automation you want to create.",
          });
        }

        const { getActiveAISettingsForChannel, generateAICompletion } = await import(
          "../services/ai.service"
        );
        const aiConfig = await getActiveAISettingsForChannel(channelId);
        if (!aiConfig?.apiKey) {
          return res.status(400).json({
            success: false,
            error: "AI service is not configured yet. Please contact your administrator.",
          });
        }

        const systemPrompt = `You design WhatsApp automation workflows for Conecta.
Convert the user's request into a valid JSON object matching this EXACT schema (no markdown, no explanation):
{
  "name": "Short descriptive flow name (3-6 words)",
  "description": "One sentence explaining what this automation does",
  "trigger": "message_received",
  "triggerConfig": {
    "keywords": ["optional", "trigger", "words"],
    "matchType": "any"
  },
  "steps": [
    {
      "type": "custom_reply",
      "label": "Short node title",
      "message": "Friendly WhatsApp message text"
    },
    {
      "type": "user_reply",
      "label": "Ask Question",
      "question": "What is your name?",
      "saveAs": "customer_name"
    },
    {
      "type": "time_gap",
      "label": "Wait 10s",
      "delay": 10
    }
  ]
}

Rules:
- "trigger" must be either "new_conversation" or "message_received".
- "steps" must have 2 to 6 steps in logical order.
- Allowed step types ONLY: "custom_reply", "user_reply", "time_gap", "mark_as_read".
- Keep WhatsApp messages concise, warm, well-formatted, and natural (can use simple emojis and {{variable}} placeholders from prior user_reply saveAs fields).
- If the user mentions keywords (e.g. "price", "order", "book"), include them in triggerConfig.keywords. For general welcome flows, leave triggerConfig.keywords as [].`;

        const raw = await generateAICompletion(
          aiConfig,
          [
            { role: "system", content: systemPrompt },
            { role: "user", content: prompt },
          ],
          { jsonMode: true, timeoutMs: 45_000 }
        );

        if (!raw) {
          return res.status(502).json({
            success: false,
            error: "AI returned an empty response. Please try again.",
          });
        }

        let cleaned = raw.trim();
        cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        let parsed: any;
        try {
          parsed = JSON.parse(cleaned);
        } catch {
          const match = cleaned.match(/\{[\s\S]*\}/);
          if (!match) {
            return res.status(502).json({
              success: false,
              error: "Could not parse AI-generated flow. Please rephrase your prompt.",
            });
          }
          parsed = JSON.parse(match[0]);
        }

        const { db } = await import("../db");
        const { automations, automationNodes, automationEdges } = await import("@shared/schema");

        const userId = req.session?.user?.id || req.user?.id || null;
        const trigger =
          parsed.trigger === "new_conversation" ? "new_conversation" : "message_received";
        const keywords = Array.isArray(parsed.triggerConfig?.keywords)
          ? parsed.triggerConfig.keywords.map((k: any) => String(k).trim()).filter(Boolean)
          : [];

        const [created] = await db
          .insert(automations)
          .values({
            channelId,
            createdBy: userId,
            name: String(parsed.name || "AI Generated Flow").slice(0, 120),
            description: String(parsed.description || prompt).slice(0, 400),
            trigger,
            triggerConfig: {
              keywords,
              matchType: parsed.triggerConfig?.matchType === "all" ? "all" : "any",
            },
            status: "inactive",
            executionCount: 0,
          })
          .returning();

        const allowedTypes = new Set(["custom_reply", "user_reply", "time_gap", "mark_as_read"]);
        const rawSteps = Array.isArray(parsed.steps) ? parsed.steps.slice(0, 8) : [];
        const safeSteps = rawSteps.filter((s: any) => s && allowedTypes.has(String(s.type)));
        if (safeSteps.length === 0) {
          safeSteps.push({
            type: "custom_reply",
            label: "Auto Reply",
            message: "Hi there! Thanks for reaching out. How can we help you today?",
          });
        }

        const nodeRows: any[] = [
          {
            automationId: created.id,
            nodeId: "start",
            type: "start",
            position: { x: 300, y: 50 },
            data: { kind: "start", label: "Start" },
          },
        ];

        const edgeRows: any[] = [];
        let prevNodeId = "start";
        let y = 180;

        safeSteps.forEach((step: any, idx: number) => {
          const nodeId = `n${idx + 1}`;
          const type = String(step.type);
          let data: Record<string, any> = {
            kind: type,
            label: String(step.label || type.replace(/_/g, " ")).slice(0, 60),
          };
          if (type === "custom_reply") {
            data.message = String(step.message || "Thanks for messaging us!");
          } else if (type === "user_reply") {
            data.question = String(step.question || "How can we assist you?");
            data.saveAs = String(step.saveAs || `answer_${idx + 1}`)
              .replace(/[^a-zA-Z0-9_]/g, "_")
              .toLowerCase();
          } else if (type === "time_gap") {
            data.delay = Math.max(1, Math.min(3600, Number(step.delay) || 10));
          }
          nodeRows.push({
            automationId: created.id,
            nodeId,
            type,
            position: { x: 300, y },
            data,
          });
          edgeRows.push({
            id: `e_${created.id.slice(0, 8)}_${prevNodeId}_${nodeId}`,
            automationId: created.id,
            sourceNodeId: prevNodeId,
            targetNodeId: nodeId,
            animated: true,
          });
          prevNodeId = nodeId;
          y += 140;
        });

        nodeRows.push({
          automationId: created.id,
          nodeId: `end_${created.id.slice(0, 4)}`,
          type: "end",
          position: { x: 300, y },
          data: { kind: "end", label: "End" },
        });
        edgeRows.push({
          id: `e_${created.id.slice(0, 8)}_${prevNodeId}_end`,
          automationId: created.id,
          sourceNodeId: prevNodeId,
          targetNodeId: `end_${created.id.slice(0, 4)}`,
          animated: true,
        });

        const insertedNodes = await db
          .insert(automationNodes)
          .values(nodeRows)
          .returning();
        const insertedEdges = await db
          .insert(automationEdges)
          .values(edgeRows)
          .returning();

        return res.status(201).json({
          success: true,
          data: {
            ...created,
            automation_nodes: insertedNodes,
            automation_edges: insertedEdges,
          },
          nodeCount: insertedNodes.length,
        });
      } catch (err: any) {
        console.error("[AI Automation Generate] Error:", err?.message || err);
        return res.status(500).json({
          success: false,
          error: err?.message || "Failed to generate automation.",
        });
      }
    }
  );
}
