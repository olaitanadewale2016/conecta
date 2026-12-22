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

import express from "express";
import { diployLogger, HTTP_STATUS, DIPLOY_BRAND } from "@diploy/core";
import {
  getAISettings,
  createAISettings,
  updateAISettings,
  deleteAISettings,
  getAISettingByChannelId,
  getAISettingsDiagnostics,
  testAISettingsConnection
} from "../controllers/ai.settings.controller";
import { requireAuth, requireRole } from "../middlewares/auth.middleware";
import type { Express } from "express";

export function registerAISettingsRoutes(app: Express) {

// SaaS mode: Superadmin exclusively manages AI providers, models & API keys.
// Tenants can read non-sensitive status (with apiKey stripped) via the
// channel/diagnostics read endpoints, while their own optional AI training data
// automatically runs on the superadmin's configured AI key.
const superAdminOnly = requireRole("superadmin");
const readRoles = requireRole("superadmin", "admin", "user");

app.get("/api/ai-settings", requireAuth, superAdminOnly, getAISettings);
app.get("/api/ai-settings/diagnostics", requireAuth, readRoles, getAISettingsDiagnostics);
app.post("/api/ai-settings/test", requireAuth, superAdminOnly, testAISettingsConnection);
app.post("/api/ai-settings", requireAuth, superAdminOnly, createAISettings);
app.put("/api/ai-settings/:id", requireAuth, superAdminOnly, updateAISettings);
app.delete("/api/ai-settings/:id", requireAuth, superAdminOnly, deleteAISettings);
app.get("/api/ai-settings/channel/:channelId", requireAuth, readRoles, getAISettingByChannelId);

}
