import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { requireAuth } from "../middlewares/auth.middleware";
import {
  checkUserLeadAgentQuota,
  getUserActivePlan,
  recordLeadAgentRequest,
} from "../services/plan-limits.service";
import { generateAICompletion, getActiveAISettingsForChannel } from "../services/ai.service";
import { scrapeUrl } from "../services/training.service";
import { storage } from "../storage";
import { WhatsAppApiService } from "../services/whatsapp-api";
import { verifyWhatsAppNumbersForChannel } from "../services/whatsapp-transport/transport-dispatcher.service";
import {
  crawlCompanySiteDeep,
  discoverEnrichedLeads,
  enrichSingleLead,
  getDomainFromUrl,
  verifyEmailDomain,
} from "../services/lead-enrichment.service";
import ExcelJS from "exceljs";
import crypto from "crypto";

function getSessionUser(req: Request): { id: string; role: string; createdBy?: string | null; email?: string; firstName?: string; lastName?: string } | null {
  return ((req as any).session?.user ?? (req as any).user ?? null) as any;
}

function getOwnerId(user: { id: string; role: string; createdBy?: string | null }): string {
  return user.role === "team" && user.createdBy ? user.createdBy : user.id;
}

function normalizeCompanyName(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/\b(ltd|limited|llc|inc|plc|corp|group|nigeria|company)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function slugify(input: string): string {
  return String(input || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

async function isPaidUser(user: { id: string; role: string; createdBy?: string | null }): Promise<{ allowed: boolean; planName: string }> {
  if (user.role === "superadmin") return { allowed: true, planName: "Superadmin" };
  const ownerId = getOwnerId(user);
  const plan = await getUserActivePlan(ownerId);
  const name = String(plan?.name || "Free").trim();
  const leadPerm = String(plan?.permissions?.leadRequestsPerMonth ?? "").trim().toLowerCase();
  if (leadPerm === "0") {
    return { allowed: false, planName: name };
  }
  if (leadPerm === "unlimited" || Number(leadPerm) > 0) {
    return { allowed: true, planName: name };
  }
  const allowed = name.toLowerCase() !== "free";
  return { allowed, planName: name };
}

let tablesReady = false;
async function ensureLeadAgentTables() {
  if (tablesReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_agent_profiles (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR NOT NULL UNIQUE,
      business_name TEXT DEFAULT '',
      sender_name TEXT DEFAULT '',
      sender_title TEXT DEFAULT '',
      website_url TEXT DEFAULT '',
      instructions TEXT DEFAULT '',
      use_knowledge_base BOOLEAN DEFAULT true,
      icp_summary JSONB DEFAULT '{}'::jsonb,
      booking_slug VARCHAR(80) UNIQUE,
      external_booking_url TEXT DEFAULT '',
      meeting_duration_min INTEGER DEFAULT 30,
      meeting_location TEXT DEFAULT 'WhatsApp / Google Meet Call',
      slot_start_hour INTEGER DEFAULT 9,
      slot_end_hour INTEGER DEFAULT 17,
      availability_days JSONB DEFAULT '["Mon","Tue","Wed","Thu","Fri"]'::jsonb,
      follow_up_delay_hours INTEGER DEFAULT 48,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS ai_lead_agents (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR NOT NULL,
      created_by_user_id VARCHAR,
      sender_name TEXT DEFAULT '',
      name TEXT NOT NULL,
      goal_prompt TEXT NOT NULL,
      target_query TEXT DEFAULT '',
      target_location TEXT DEFAULT '',
      target_roles TEXT DEFAULT 'Founder, CEO, Managing Director, Director, HR Manager',
      message_tone VARCHAR(32) DEFAULT 'consultative',
      status VARCHAR(24) DEFAULT 'active',
      auto_find_leads BOOLEAN DEFAULT true,
      auto_verify_whatsapp BOOLEAN DEFAULT true,
      auto_send_outreach BOOLEAN DEFAULT false,
      auto_follow_up BOOLEAN DEFAULT true,
      follow_up_delay_hours INTEGER DEFAULT 24,
      max_daily_sends INTEGER DEFAULT 15,
      last_run_at TIMESTAMP WITH TIME ZONE,
      next_run_at TIMESTAMP WITH TIME ZONE,
      last_run_summary TEXT DEFAULT '',
      stats JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS b2b_leads (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR NOT NULL,
      agent_id INTEGER,
      company_name TEXT NOT NULL,
      contact_name TEXT DEFAULT '',
      role_title TEXT DEFAULT '',
      industry TEXT DEFAULT '',
      location TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      website TEXT DEFAULT '',
      score VARCHAR(20) DEFAULT 'warm',
      status VARCHAR(32) DEFAULT 'new',
      personalized_message TEXT DEFAULT '',
      follow_up_message TEXT DEFAULT '',
      follow_up_count INTEGER DEFAULT 0,
      last_contacted_at TIMESTAMP WITH TIME ZONE,
      next_follow_up_at TIMESTAMP WITH TIME ZONE,
      notes TEXT DEFAULT '',
      source VARCHAR(32) DEFAULT 'manual',
      avatar_url TEXT DEFAULT '',
      linkedin_url TEXT DEFAULT '',
      source_url TEXT DEFAULT '',
      email_verified BOOLEAN DEFAULT false,
      whatsapp_status VARCHAR(24) DEFAULT 'unverified',
      whatsapp_checked_at TIMESTAMP WITH TIME ZONE,
      enrichment_data JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );

    ALTER TABLE lead_agent_profiles ADD COLUMN IF NOT EXISTS sender_name TEXT DEFAULT '';
    ALTER TABLE lead_agent_profiles ADD COLUMN IF NOT EXISTS sender_title TEXT DEFAULT '';
    ALTER TABLE ai_lead_agents ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR;
    ALTER TABLE ai_lead_agents ADD COLUMN IF NOT EXISTS sender_name TEXT DEFAULT '';
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS agent_id INTEGER;
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS outreach_reason TEXT DEFAULT '';
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT '';
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS linkedin_url TEXT DEFAULT '';
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS source_url TEXT DEFAULT '';
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT false;
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS whatsapp_status VARCHAR(24) DEFAULT 'unverified';
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS whatsapp_checked_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE b2b_leads ADD COLUMN IF NOT EXISTS enrichment_data JSONB DEFAULT '{}'::jsonb;

    CREATE TABLE IF NOT EXISTS call_bookings (
      id SERIAL PRIMARY KEY,
      owner_user_id VARCHAR NOT NULL,
      lead_id INTEGER REFERENCES b2b_leads(id) ON DELETE SET NULL,
      visitor_name TEXT NOT NULL,
      company_name TEXT DEFAULT '',
      phone TEXT NOT NULL,
      email TEXT DEFAULT '',
      scheduled_date VARCHAR(20) NOT NULL,
      scheduled_time VARCHAR(20) NOT NULL,
      status VARCHAR(24) DEFAULT 'scheduled',
      notes TEXT DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
  `);
  tablesReady = true;
}

async function getUserFullName(userId?: string | null, sessionUser?: { firstName?: string; lastName?: string; username?: string } | null): Promise<string> {
  const fromSess = [sessionUser?.firstName, sessionUser?.lastName].filter(Boolean).join(" ").trim();
  if (fromSess) return fromSess;
  if (userId) {
    try {
      const r = await pool.query(`SELECT first_name, last_name, username FROM users WHERE id = $1 LIMIT 1`, [userId]);
      if (r.rows[0]) {
        const full = [r.rows[0].first_name, r.rows[0].last_name].filter(Boolean).join(" ").trim();
        if (full) return full;
        if (r.rows[0].username) return String(r.rows[0].username);
      }
    } catch {}
  }
  return sessionUser?.username || "";
}

async function getOrCreateProfile(userId: string, fallbackSlugSeed = "call") {
  await ensureLeadAgentTables();
  const existing = await pool.query(`SELECT * FROM lead_agent_profiles WHERE user_id = $1 LIMIT 1`, [userId]);
  if (existing.rows[0]) return existing.rows[0];

  const baseSlug = slugify(fallbackSlugSeed) || "call";
  const uniqueSlug = `${baseSlug}-${userId.slice(0, 6).toLowerCase()}`;
  const inserted = await pool.query(
    `INSERT INTO lead_agent_profiles (user_id, booking_slug, business_name)
     VALUES ($1, $2, '')
     ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
     RETURNING *`,
    [userId, uniqueSlug]
  );
  return inserted.rows[0];
}

function getEffectiveBookingUrlFromOrigin(origin: string, profile: any): string {
  if (profile?.external_booking_url?.trim()) {
    return profile.external_booking_url.trim();
  }
  const cleanOrigin = (process.env.APP_URL?.trim() || origin || "https://conecta.app").replace(/\/+$/, "");
  return `${cleanOrigin}/book/${profile.booking_slug}`;
}

function getEffectiveBookingUrl(req: Request, profile: any): string {
  if (profile?.external_booking_url?.trim()) {
    return profile.external_booking_url.trim();
  }
  const origin =
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    `${req.protocol}://${req.get("host")}`;
  return `${origin}/book/${profile.booking_slug}`;
}

export function registerLeadAgentRoutes(app: Express) {
  // ─── Check plan entitlement & fetch profile ─────────────────────────────
  app.get("/api/lead-agent/profile", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      const ownerId = getOwnerId(user);
      const leadQuota = await checkUserLeadAgentQuota(ownerId, user.role);
      const profile = await getOrCreateProfile(ownerId, user.firstName || "call");
      const accountName = await getUserFullName(user.id, user as any);
      const cleanCompany =
        profile.business_name && profile.business_name !== "conecta-user" ? profile.business_name : "";
      const effectiveSenderName = profile.sender_name?.trim() || accountName;
      return res.json({
        success: true,
        entitlement,
        leadQuota,
        data: {
          ...profile,
          business_name: cleanCompany,
          effectiveSenderName,
          effectiveCompanyName: cleanCompany,
          bookingUrl: getEffectiveBookingUrl(req, profile),
          internalBookingUrl: `${(process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "")}/book/${profile.booking_slug}`,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.put("/api/lead-agent/profile", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({
          success: false,
          upgradeRequired: true,
          error: "AI Lead Agent & Call Booking is available on Professional and Enterprise plans.",
        });
      }
      const ownerId = getOwnerId(user);
      const cur = await getOrCreateProfile(ownerId, user.firstName || "conecta-user");
      const b = req.body || {};

      let newSlug = cur.booking_slug;
      if (b.bookingSlug !== undefined && String(b.bookingSlug).trim()) {
        const candidate = slugify(b.bookingSlug);
        if (candidate && candidate !== cur.booking_slug) {
          const taken = await pool.query(
            `SELECT id FROM lead_agent_profiles WHERE booking_slug = $1 AND user_id != $2`,
            [candidate, ownerId]
          );
          if (taken.rows.length > 0) {
            return res.status(400).json({ success: false, error: "That booking link slug is already taken." });
          }
          newSlug = candidate;
        }
      }

      const updated = await pool.query(
        `UPDATE lead_agent_profiles
         SET business_name = $1,
             sender_name = $2,
             sender_title = $3,
             website_url = $4,
             instructions = $5,
             use_knowledge_base = $6,
             booking_slug = $7,
             external_booking_url = $8,
             meeting_duration_min = $9,
             meeting_location = $10,
             slot_start_hour = $11,
             slot_end_hour = $12,
             follow_up_delay_hours = $13,
             updated_at = NOW()
         WHERE user_id = $14
         RETURNING *`,
        [
          b.business_name !== undefined ? String(b.business_name).trim() : cur.business_name,
          b.sender_name !== undefined ? String(b.sender_name).trim() : (cur.sender_name || ""),
          b.sender_title !== undefined ? String(b.sender_title).trim() : (cur.sender_title || ""),
          b.website_url !== undefined ? String(b.website_url).trim() : cur.website_url,
          b.instructions !== undefined ? String(b.instructions).trim() : cur.instructions,
          b.use_knowledge_base !== undefined ? Boolean(b.use_knowledge_base) : cur.use_knowledge_base,
          newSlug,
          b.external_booking_url !== undefined ? String(b.external_booking_url).trim() : cur.external_booking_url,
          Math.max(15, Math.min(120, Number(b.meeting_duration_min ?? cur.meeting_duration_min ?? 30))),
          b.meeting_location !== undefined ? String(b.meeting_location).trim() : cur.meeting_location,
          Math.max(6, Math.min(20, Number(b.slot_start_hour ?? cur.slot_start_hour ?? 9))),
          Math.max(8, Math.min(22, Number(b.slot_end_hour ?? cur.slot_end_hour ?? 17))),
          Math.max(4, Math.min(336, Number(b.follow_up_delay_hours ?? cur.follow_up_delay_hours ?? 48))),
          ownerId,
        ]
      );
      return res.json({
        success: true,
        data: {
          ...updated.rows[0],
          bookingUrl: getEffectiveBookingUrl(req, updated.rows[0]),
        },
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  // ─── AI Business Analyzer (Website URL / Instructions -> ICP) ────────────
  app.post("/api/lead-agent/analyze-business", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({
          success: false,
          upgradeRequired: true,
          error: "Upgrade to Professional or Enterprise to use the AI Lead Agent.",
        });
      }

      const ownerId = getOwnerId(user);
      const quota = await checkUserLeadAgentQuota(ownerId, user.role);
      if (!quota.allowed) {
        return res.status(403).json({
          success: false,
          upgradeRequired: true,
          quotaExceeded: true,
          leadQuota: quota,
          error:
            quota.message ||
            "Monthly AI Lead Generation limit reached. Upgrade to Enterprise for unlimited searches.",
        });
      }
      const profile = await getOrCreateProfile(ownerId, user.firstName || "business");
      const websiteUrl = String(req.body?.websiteUrl ?? profile.website_url ?? "").trim();
      const instructions = String(req.body?.instructions ?? profile.instructions ?? "").trim();
      const businessName = String(req.body?.businessName ?? profile.business_name ?? "").trim();

      let siteContent = "";
      if (websiteUrl) {
        try {
          const normalized = websiteUrl.startsWith("http") ? websiteUrl : `https://${websiteUrl}`;
          const deep = await crawlCompanySiteDeep(normalized);
          if (deep?.textSnippet) {
            siteContent = deep.textSnippet.slice(0, 4500);
          } else {
            siteContent = (await scrapeUrl(normalized)).slice(0, 3500);
          }
        } catch (err: any) {
          console.warn("[LeadAgent] Website scrape skipped:", err?.message);
        }
      }

      if (!siteContent && !instructions && !businessName) {
        return res.status(400).json({
          success: false,
          error: "Provide your website URL or a brief description of your business.",
        });
      }

      const aiConfig = await getActiveAISettingsForChannel(null);
      if (!aiConfig?.apiKey) {
        return res.status(400).json({ success: false, error: "AI service is not configured yet." });
      }

      const raw = await generateAICompletion(
        aiConfig,
        [
          {
            role: "system",
            content: `You are an elite B2B outbound sales strategist. Analyze the business and return ONLY valid JSON:
{
  "summary": "2-sentence overview of what the business sells and its core advantage",
  "targetIndustries": ["Industry 1", "Industry 2", "Industry 3", "Industry 4"],
  "buyerTitles": ["Decision Maker Title 1", "Title 2", "Title 3"],
  "targetLocations": ["City/Region 1", "City/Region 2"],
  "painPoints": ["Pain point 1", "Pain point 2", "Pain point 3"],
  "whatsappOpenerTemplate": "Short warm WhatsApp opener using {{contact_name}}, {{company_name}}, and {{booking_link}}",
  "followUpTemplate": "Polite WhatsApp follow-up nudging for a quick call with {{booking_link}}",
  "googleSearchQueries": ["3 exact search queries to find verified B2B buyer phone numbers on Google Maps / web"]
}`,
          },
          {
            role: "user",
            content: `Business Name: ${businessName || "Unknown"}\nWebsite: ${websiteUrl || "N/A"}\nInstructions: ${instructions || "N/A"}\nScraped Website Content:\n${siteContent || "N/A"}`,
          },
        ],
        { jsonMode: true, timeoutMs: 45_000 }
      );

      if (!raw) throw new Error("AI returned an empty analysis.");
      const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      const icp = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);

      const updated = await pool.query(
        `UPDATE lead_agent_profiles
         SET business_name = $1, website_url = $2, instructions = $3, icp_summary = $4::jsonb, updated_at = NOW()
         WHERE user_id = $5
         RETURNING *`,
        [businessName || profile.business_name, websiteUrl, instructions, JSON.stringify(icp), ownerId]
      );

      return res.json({ success: true, data: updated.rows[0], icp });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Analysis failed" });
    }
  });

  // ─── AI + Firecrawl Cloud Lead Discovery (Decision-Makers & Contacts) ───
  app.post("/api/lead-agent/discover-leads", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({
          success: false,
          upgradeRequired: true,
          error: "Upgrade to Professional or Enterprise to discover B2B leads.",
        });
      }

      const ownerId = getOwnerId(user);
      const quota = await checkUserLeadAgentQuota(ownerId, user.role);
      if (!quota.allowed) {
        return res.status(403).json({
          success: false,
          upgradeRequired: true,
          quotaExceeded: true,
          leadQuota: quota,
          error:
            quota.message ||
            "Monthly AI Lead Generation limit reached. Upgrade to Enterprise for unlimited searches.",
        });
      }
      const profile = await getOrCreateProfile(ownerId, user.firstName || "business");
      const query = String(req.body?.query || "").trim();
      const location = String(req.body?.location || "Lagos, Nigeria").trim();
      const targetRoles = String(
        req.body?.targetRoles || "Founder, CEO, Managing Director, Director, HR Manager, Head of HR"
      ).trim();
      const icp = profile.icp_summary || {};

      // Load ALL existing leads for this user so we never return duplicates
      await ensureLeadAgentTables();
      const existingRows = (
        await pool.query(
          `SELECT company_name, website, phone FROM b2b_leads WHERE user_id = $1`,
          [ownerId]
        )
      ).rows;
      const excludeCompanies = existingRows.map((r) => String(r.company_name || "")).filter(Boolean);
      const excludeDomains = existingRows.map((r) => getDomainFromUrl(String(r.website || ""))).filter(Boolean);
      const excludePhones = existingRows.map((r) => String(r.phone || "")).filter(Boolean);

      const existingNameSet = new Set(excludeCompanies.map(normalizeCompanyName).filter(Boolean));
      const existingDomainSet = new Set(excludeDomains);
      const existingPhoneSet = new Set(
        excludePhones.map((p) => p.replace(/\D/g, "").slice(-10)).filter((p) => p.length >= 8)
      );

      const { leads: discovered } = await discoverEnrichedLeads({
        query,
        location,
        targetRoles,
        icpSummary: icp,
        excludeCompanies,
        excludeDomains,
        excludePhones,
      });

      // Auto-verify discovered phone numbers on WhatsApp if user has a connected channel
      const channel =
        (await storage.getActiveChannelByUserId(ownerId)) ||
        (await storage.getChannelsByUserId(ownerId))[0];
      const candidatePhones = discovered
        .flatMap((l) => [l.phone, ...(Array.isArray(l.enrichment_data?.allPhonesFound) ? l.enrichment_data.allPhonesFound : [])])
        .filter((p): p is string => Boolean(p && String(p).replace(/\D/g, "").length >= 10))
        .slice(0, 15);
      let waCheckMap: Record<string, { exists: boolean; normalizedPhone: string }> = {};
      if (channel && candidatePhones.length > 0) {
        try {
          const vRes = await verifyWhatsAppNumbersForChannel(channel, candidatePhones);
          if (vRes.connected) waCheckMap = vRes.results;
        } catch {}
      }

      const agentId = req.body?.agentId ? parseInt(req.body.agentId, 10) : null;
      const outreachReason = String(
        req.body?.outreachReason || query || icp?.summary || ""
      ).trim();
      const inserted: any[] = [];
      for (const l of discovered) {
        if (!l?.company_name) continue;
        const nKey = normalizeCompanyName(l.company_name);
        const dKey = getDomainFromUrl(l.website || "");
        let bestPhone = l.phone;

        // If company had multiple phones found, automatically promote the first one on WhatsApp
        const allPhones: string[] = Array.from(
          new Set([l.phone, ...(l.enrichment_data?.allPhonesFound || [])].filter(Boolean))
        );
        const waMatch = allPhones.find((p) => waCheckMap[p]?.exists === true);
        if (waMatch) bestPhone = waMatch;

        const pKey = String(bestPhone || "").replace(/\D/g, "").slice(-10);
        if ((nKey && existingNameSet.has(nKey)) || (dKey && existingDomainSet.has(dKey)) || (pKey.length >= 8 && existingPhoneSet.has(pKey))) {
          continue;
        }
        if (nKey) existingNameSet.add(nKey);
        if (dKey) existingDomainSet.add(dKey);
        if (pKey.length >= 8) existingPhoneSet.add(pKey);

        let waStatus = "unverified";
        if (bestPhone && waCheckMap[bestPhone] !== undefined) {
          waStatus = waCheckMap[bestPhone].exists ? "verified" : "not_on_whatsapp";
        }

        const r = await pool.query(
          `INSERT INTO b2b_leads (
             user_id, agent_id, outreach_reason, company_name, contact_name, role_title, industry, location,
             phone, email, email_verified, whatsapp_status, whatsapp_checked_at,
             website, linkedin_url, avatar_url, source_url, score, status, notes, source, enrichment_data
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'new',$19,$20,$21::jsonb)
           RETURNING *`,
          [
            ownerId,
            agentId,
            outreachReason,
            l.company_name,
            l.contact_name,
            l.role_title,
            l.industry,
            l.location || location,
            bestPhone,
            l.email,
            Boolean(l.email_verified),
            waStatus,
            waStatus !== "unverified" ? new Date() : null,
            l.website,
            l.linkedin_url,
            l.avatar_url,
            l.source_url,
            waStatus === "verified" ? "hot" : l.score,
            l.notes,
            "conecta_ai",
            JSON.stringify(l.enrichment_data || {}),
          ]
        );
        inserted.push(r.rows[0]);
      }

      if (discovered.length > 0) {
        await recordLeadAgentRequest(ownerId, query, location, inserted.length);
      }
      const updatedQuota = await checkUserLeadAgentQuota(ownerId, user.role);

      return res.json({ success: true, leadQuota: updatedQuota, data: inserted });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Lead discovery failed" });
    }
  });

  // ─── Single-Lead Deep Enrichment (Firecrawl + Public LinkedIn + MX) ────
  app.post("/api/lead-agent/leads/:id/enrich", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({ success: false, upgradeRequired: true, error: "Paid plan required." });
      }
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const leadRes = await pool.query(`SELECT * FROM b2b_leads WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      const lead = leadRes.rows[0];
      if (!lead) return res.status(404).json({ success: false, error: "Lead not found" });

      const enriched = await enrichSingleLead({
        company_name: lead.company_name,
        contact_name: lead.contact_name,
        role_title: lead.role_title,
        location: lead.location,
        website: lead.website,
        phone: lead.phone,
        email: lead.email,
        linkedin_url: lead.linkedin_url,
        avatar_url: lead.avatar_url,
        source_url: lead.source_url,
      });

      const updated = await pool.query(
        `UPDATE b2b_leads
         SET contact_name = $1,
             role_title = $2,
             email = $3,
             email_verified = $4,
             phone = $5,
             website = $6,
             linkedin_url = $7,
             avatar_url = $8,
             source_url = $9,
             enrichment_data = $10::jsonb,
             updated_at = NOW()
         WHERE id = $11 AND user_id = $12
         RETURNING *`,
        [
          enriched.contact_name ?? lead.contact_name,
          enriched.role_title ?? lead.role_title,
          enriched.email ?? lead.email,
          Boolean(enriched.email_verified ?? lead.email_verified),
          enriched.phone ?? lead.phone,
          enriched.website ?? lead.website,
          enriched.linkedin_url ?? lead.linkedin_url,
          enriched.avatar_url ?? lead.avatar_url,
          enriched.source_url ?? lead.source_url,
          JSON.stringify(enriched.enrichment_data || lead.enrichment_data || {}),
          id,
          ownerId,
        ]
      );

      return res.json({ success: true, data: updated.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Enrichment failed" });
    }
  });

  // ─── Export Leads (CSV or Excel XLSX) ──────────────────────────────────
  app.get("/api/lead-agent/leads/export", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const format = String(req.query.format || "csv").toLowerCase();
      const rows = (
        await pool.query(
          `SELECT * FROM b2b_leads WHERE user_id = $1 ORDER BY created_at DESC LIMIT 2000`,
          [ownerId]
        )
      ).rows;

      const columns = [
        { header: "Company Name", key: "company_name", width: 28 },
        { header: "Contact Name", key: "contact_name", width: 22 },
        { header: "Role / Title", key: "role_title", width: 22 },
        { header: "Industry", key: "industry", width: 18 },
        { header: "Location", key: "location", width: 22 },
        { header: "WhatsApp / Mobile", key: "phone", width: 18 },
        { header: "On WhatsApp", key: "whatsapp_status", width: 16 },
        { header: "Email", key: "email", width: 28 },
        { header: "Email MX Verified", key: "email_verified", width: 16 },
        { header: "Website", key: "website", width: 30 },
        { header: "LinkedIn URL", key: "linkedin_url", width: 34 },
        { header: "Score", key: "score", width: 10 },
        { header: "Status", key: "status", width: 16 },
        { header: "Promo / Outreach Reason", key: "outreach_reason", width: 34 },
        { header: "Source", key: "source", width: 18 },
        { header: "Notes", key: "notes", width: 40 },
        { header: "Created At", key: "created_at", width: 22 },
      ];

      if (format === "xlsx" || format === "excel") {
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet("B2B Leads");
        sheet.columns = columns;
        sheet.getRow(1).font = { bold: true };
        for (const r of rows) {
          sheet.addRow({
            company_name: r.company_name || "",
            contact_name: r.contact_name || "",
            role_title: r.role_title || "",
            industry: r.industry || "",
            location: r.location || "",
            phone: r.phone || "",
            whatsapp_status: r.whatsapp_status || "unverified",
            email: r.email || "",
            email_verified: r.email_verified ? "Yes" : "No",
            website: r.website || "",
            linkedin_url: r.linkedin_url || "",
            score: r.score || "warm",
            status: r.status || "new",
            outreach_reason: r.outreach_reason || "",
            source: r.source || "",
            notes: r.notes || "",
            created_at: r.created_at ? new Date(r.created_at).toISOString() : "",
          });
        }
        const buffer = await workbook.xlsx.writeBuffer();
        res.setHeader(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        res.setHeader("Content-Disposition", `attachment; filename="conecta-b2b-leads.xlsx"`);
        return res.send(Buffer.from(buffer));
      }

      const escapeCsv = (val: any) => {
        const s = String(val ?? "");
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        columns.map((c) => escapeCsv(c.header)).join(","),
        ...rows.map((r) =>
          columns
            .map((c) => {
              if (c.key === "email_verified") return escapeCsv(r.email_verified ? "Yes" : "No");
              if (c.key === "created_at") {
                return escapeCsv(r.created_at ? new Date(r.created_at).toISOString() : "");
              }
              return escapeCsv(r[c.key]);
            })
            .join(",")
        ),
      ];
      // Include UTF-8 BOM so Excel opens international/Unicode characters cleanly
      const csvBody = "\uFEFF" + lines.join("\r\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="conecta-b2b-leads.csv"`);
      return res.send(csvBody);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Export failed" });
    }
  });

  // ─── Verify All Lead Phone Numbers on WhatsApp ─────────────────────────
  app.post("/api/lead-agent/leads/verify-whatsapp", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);

      const channel =
        (await storage.getActiveChannelByUserId(ownerId)) ||
        (await storage.getChannelsByUserId(ownerId))[0];
      if (!channel) {
        return res.status(400).json({
          success: false,
          error: "No WhatsApp channel connected. Link a WhatsApp number in Settings first.",
        });
      }

      const leadIds: number[] = Array.isArray(req.body?.leadIds) ? req.body.leadIds : [];
      const rows = (
        leadIds.length > 0
          ? await pool.query(`SELECT * FROM b2b_leads WHERE user_id = $1 AND id = ANY($2::int[])`, [ownerId, leadIds])
          : await pool.query(`SELECT * FROM b2b_leads WHERE user_id = $1 ORDER BY created_at DESC LIMIT 300`, [ownerId])
      ).rows;

      const allPhonesToCheck = Array.from(
        new Set(
          rows.flatMap((l) => [
            l.phone,
            ...(Array.isArray(l.enrichment_data?.allPhonesFound) ? l.enrichment_data.allPhonesFound : []),
          ]).filter((p): p is string => Boolean(p && String(p).replace(/\D/g, "").length >= 10))
        )
      );

      if (allPhonesToCheck.length === 0) {
        return res.json({
          success: true,
          connected: true,
          totalChecked: 0,
          onWhatsApp: 0,
          notOnWhatsApp: 0,
          skippedNoPhone: rows.length,
        });
      }

      const checkRes = await verifyWhatsAppNumbersForChannel(channel, allPhonesToCheck);
      if (!checkRes.connected) {
        return res.status(400).json({
          success: false,
          error: "Your WhatsApp session is not actively connected right now. Reconnect in Settings → Channels.",
        });
      }

      let onWhatsApp = 0;
      let notOnWhatsApp = 0;
      let skippedNoPhone = 0;

      for (const lead of rows) {
        const candidates: string[] = Array.from(
          new Set([
            lead.phone,
            ...(Array.isArray(lead.enrichment_data?.allPhonesFound) ? lead.enrichment_data.allPhonesFound : []),
          ].filter(Boolean))
        );
        if (candidates.length === 0) {
          skippedNoPhone++;
          continue;
        }

        const firstWhatsApp = candidates.find((p) => checkRes.results[p]?.exists === true);
        if (firstWhatsApp) {
          onWhatsApp++;
          await pool.query(
            `UPDATE b2b_leads
             SET phone = $1, whatsapp_status = 'verified', whatsapp_checked_at = NOW(), updated_at = NOW()
             WHERE id = $2 AND user_id = $3`,
            [firstWhatsApp, lead.id, ownerId]
          );
        } else if (lead.phone && checkRes.results[lead.phone] !== undefined) {
          notOnWhatsApp++;
          await pool.query(
            `UPDATE b2b_leads
             SET whatsapp_status = 'not_on_whatsapp', whatsapp_checked_at = NOW(), updated_at = NOW()
             WHERE id = $1 AND user_id = $2`,
            [lead.id, ownerId]
          );
        }
      }

      return res.json({
        success: true,
        connected: true,
        totalChecked: onWhatsApp + notOnWhatsApp,
        onWhatsApp,
        notOnWhatsApp,
        skippedNoPhone,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Verification failed" });
    }
  });

  // ─── Bulk Enrich Missing Leads ──────────────────────────────────────────
  app.post("/api/lead-agent/leads/enrich-all", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({ success: false, upgradeRequired: true, error: "Paid plan required." });
      }
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const pending = (
        await pool.query(
          `SELECT * FROM b2b_leads
           WHERE user_id = $1 AND (COALESCE(phone, '') = '' OR COALESCE(email, '') = '')
           ORDER BY created_at DESC LIMIT 8`,
          [ownerId]
        )
      ).rows;

      let enrichedCount = 0;
      for (const lead of pending) {
        try {
          const enriched = await enrichSingleLead({
            company_name: lead.company_name,
            contact_name: lead.contact_name,
            role_title: lead.role_title,
            location: lead.location,
            website: lead.website,
            phone: lead.phone,
            email: lead.email,
            linkedin_url: lead.linkedin_url,
            avatar_url: lead.avatar_url,
            source_url: lead.source_url,
          });
          await pool.query(
            `UPDATE b2b_leads
             SET contact_name = COALESCE(NULLIF($1, ''), contact_name),
                 role_title = COALESCE(NULLIF($2, ''), role_title),
                 email = COALESCE(NULLIF($3, ''), email),
                 email_verified = $4,
                 phone = COALESCE(NULLIF($5, ''), phone),
                 website = COALESCE(NULLIF($6, ''), website),
                 linkedin_url = COALESCE(NULLIF($7, ''), linkedin_url),
                 avatar_url = COALESCE(NULLIF($8, ''), avatar_url),
                 source_url = COALESCE(NULLIF($9, ''), source_url),
                 enrichment_data = $10::jsonb,
                 updated_at = NOW()
             WHERE id = $11 AND user_id = $12`,
            [
              enriched.contact_name || "",
              enriched.role_title || "",
              enriched.email || "",
              Boolean(enriched.email_verified ?? lead.email_verified),
              enriched.phone || "",
              enriched.website || "",
              enriched.linkedin_url || "",
              enriched.avatar_url || "",
              enriched.source_url || "",
              JSON.stringify(enriched.enrichment_data || {}),
              lead.id,
              ownerId,
            ]
          );
          if (enriched.phone || enriched.email) enrichedCount++;
        } catch {}
      }

      return res.json({
        success: true,
        processed: pending.length,
        enriched: enrichedCount,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Bulk enrich failed" });
    }
  });

  // ─── Push Leads to Conecta WhatsApp Contacts ────────────────────────────
  app.post("/api/lead-agent/leads/import-to-contacts", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const channel =
        (await storage.getActiveChannelByUserId(ownerId)) ||
        (await storage.getChannelsByUserId(ownerId))[0];
      if (!channel) {
        return res.status(400).json({
          success: false,
          error: "Connect a WhatsApp channel in Settings first before importing contacts.",
        });
      }

      const leadIds: number[] = Array.isArray(req.body?.leadIds) ? req.body.leadIds : [];
      const rows = (
        leadIds.length > 0
          ? await pool.query(
              `SELECT * FROM b2b_leads WHERE user_id = $1 AND id = ANY($2::int[])`,
              [ownerId, leadIds]
            )
          : await pool.query(
              `SELECT * FROM b2b_leads WHERE user_id = $1 AND COALESCE(phone, '') <> ''`,
              [ownerId]
            )
      ).rows;

      let imported = 0;
      let skipped = 0;
      for (const l of rows) {
        if (l.whatsapp_status === "not_on_whatsapp") {
          skipped++;
          continue;
        }
        const cleanPhone = String(l.phone || "").replace(/\D/g, "");
        if (cleanPhone.length < 10) {
          skipped++;
          continue;
        }
        const existing = await pool.query(
          `SELECT id FROM contacts WHERE channel_id = $1 AND regexp_replace(phone, '\\D', '', 'g') LIKE $2 LIMIT 1`,
          [channel.id, `%${cleanPhone.slice(-10)}`]
        );
        if (existing.rows.length > 0) {
          skipped++;
          continue;
        }
        const displayName = l.contact_name
          ? `${l.contact_name} (${l.company_name})`
          : l.company_name;
        await pool.query(
          `INSERT INTO contacts (channel_id, name, phone, email, tags, groups, status, source, created_by)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'active', 'lead_agent', $7)`,
          [
            channel.id,
            displayName,
            cleanPhone,
            l.email || null,
            JSON.stringify(["ai-lead-agent", l.score || "warm"].filter(Boolean)),
            JSON.stringify(["B2B Leads"]),
            ownerId,
          ]
        );
        imported++;
      }

      return res.json({ success: true, imported, skipped });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Import to contacts failed" });
    }
  });

  // ─── Leads CRUD ──────────────────────────────────────────────────────────
  app.get("/api/lead-agent/leads", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const rows = await pool.query(
        `SELECT * FROM b2b_leads WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500`,
        [ownerId]
      );
      return res.json({ success: true, data: rows.rows });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/lead-agent/leads", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({ success: false, upgradeRequired: true, error: "Paid plan required." });
      }
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const b = req.body || {};
      if (!String(b.company_name || "").trim()) {
        return res.status(400).json({ success: false, error: "Company name is required." });
      }
      const email = String(b.email || "").trim().toLowerCase();
      const emailVerified = email ? await verifyEmailDomain(email) : false;
      const r = await pool.query(
        `INSERT INTO b2b_leads (user_id, company_name, contact_name, role_title, industry, location, phone, email, email_verified, website, linkedin_url, score, notes, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'manual')
         RETURNING *`,
        [
          ownerId,
          String(b.company_name).trim(),
          String(b.contact_name || "").trim(),
          String(b.role_title || "").trim(),
          String(b.industry || "").trim(),
          String(b.location || "").trim(),
          String(b.phone || "").trim(),
          email,
          emailVerified,
          String(b.website || "").trim(),
          String(b.linkedin_url || "").trim(),
          ["hot", "warm", "cold"].includes(b.score) ? b.score : "warm",
          String(b.notes || "").trim(),
        ]
      );
      return res.status(201).json({ success: true, data: r.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.put("/api/lead-agent/leads/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const curRes = await pool.query(`SELECT * FROM b2b_leads WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      if (!curRes.rows[0]) return res.status(404).json({ success: false, error: "Lead not found" });
      const cur = curRes.rows[0];
      const b = req.body || {};

      const nextEmail = String(b.email ?? cur.email ?? "").trim().toLowerCase();
      const emailChanged = b.email !== undefined && nextEmail !== String(cur.email || "").toLowerCase();
      const nextEmailVerified = emailChanged
        ? nextEmail
          ? await verifyEmailDomain(nextEmail)
          : false
        : Boolean(cur.email_verified);

      const nextPhone = String(b.phone ?? cur.phone ?? "").trim();
      const phoneChanged = b.phone !== undefined && nextPhone !== String(cur.phone || "").trim();
      const nextWaStatus = phoneChanged ? "unverified" : (cur.whatsapp_status || "unverified");

      const updated = await pool.query(
        `UPDATE b2b_leads
         SET company_name = $1, contact_name = $2, role_title = $3, industry = $4,
             location = $5, phone = $6, whatsapp_status = $7, email = $8, email_verified = $9, website = $10,
             linkedin_url = $11, score = $12, status = $13,
             personalized_message = $14, follow_up_message = $15, notes = $16, updated_at = NOW()
         WHERE id = $17 AND user_id = $18
         RETURNING *`,
        [
          b.company_name ?? cur.company_name,
          b.contact_name ?? cur.contact_name,
          b.role_title ?? cur.role_title,
          b.industry ?? cur.industry,
          b.location ?? cur.location,
          nextPhone,
          nextWaStatus,
          nextEmail,
          nextEmailVerified,
          b.website ?? cur.website,
          b.linkedin_url ?? cur.linkedin_url,
          b.score ?? cur.score,
          b.status ?? cur.status,
          b.personalized_message ?? cur.personalized_message,
          b.follow_up_message ?? cur.follow_up_message,
          b.notes ?? cur.notes,
          id,
          ownerId,
        ]
      );
      return res.json({ success: true, data: updated.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.delete("/api/lead-agent/leads/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      await pool.query(`DELETE FROM b2b_leads WHERE id = $1 AND user_id = $2`, [
        parseInt(req.params.id, 10),
        getOwnerId(user),
      ]);
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  // ─── AI Personalized WhatsApp Message + Follow-Up Generator ──────────────
  app.post("/api/lead-agent/leads/:id/generate-message", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({ success: false, upgradeRequired: true, error: "Paid plan required." });
      }
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const leadRes = await pool.query(`SELECT * FROM b2b_leads WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      const lead = leadRes.rows[0];
      if (!lead) return res.status(404).json({ success: false, error: "Lead not found" });

      const profile = await getOrCreateProfile(ownerId, user.firstName || "call");
      const linkedAgent = lead.agent_id
        ? (
            await pool.query(
              `SELECT * FROM ai_lead_agents WHERE id = $1 AND user_id = $2 LIMIT 1`,
              [lead.agent_id, ownerId]
            )
          ).rows[0] || null
        : null;

      const customReason = String(req.body?.customReason || "").trim();
      const promoReason =
        customReason ||
        String(lead.outreach_reason || "").trim() ||
        String(linkedAgent?.goal_prompt || "").trim() ||
        String(profile.instructions || "").trim();
      const tone = String(req.body?.tone || linkedAgent?.message_tone || "consultative").trim();

      const senderName =
        String(req.body?.senderName || linkedAgent?.sender_name || profile.sender_name || "").trim() ||
        (await getUserFullName(user.id, user as any)) ||
        "our team";
      const companyName =
        profile.business_name && profile.business_name !== "conecta-user"
          ? profile.business_name.trim()
          : "";
      const bookingUrl = getEffectiveBookingUrl(req, profile);
      const aiConfig = await getActiveAISettingsForChannel(null);
      if (!aiConfig?.apiKey) {
        return res.status(400).json({ success: false, error: "AI service is not configured yet." });
      }

      const raw = await generateAICompletion(
        aiConfig,
        [
          {
            role: "system",
            content: `Write concise, warm, non-spammy B2B WhatsApp outreach messages ON BEHALF OF the team member below with a "${tone}" tone.
CRITICAL RULES:
- Write in FIRST PERSON as the team member (${senderName}${profile.sender_title ? `, ${profile.sender_title}` : ""}).
- Introduce yourself naturally by name${companyName ? ` and state the company you work for ("I'm ${senderName} from ${companyName}")` : ` (Company is optional/not set — do NOT invent any company name, just speak as "${senderName}")`}.
- Understand and directly reflect the EXACT promo / reason why this lead was generated. Tailor the pitch, benefit, and call-to-action specifically to that promo/reason.
- Mention the prospect's company/role, deliver clear value, and invite a quick call using the exact booking link.
Return ONLY valid JSON:
{
  "personalized_message": "First WhatsApp message (under 75 words) speaking as ${senderName}${companyName ? ` from ${companyName}` : ""}, tailored to the promo/reason, including the booking link.",
  "follow_up_message": "Short polite follow-up message (under 45 words) sent later as ${senderName} referencing the same promo/reason and nudging for a quick call with the booking link."
}`,
          },
          {
            role: "user",
            content: `Sender Name: ${senderName}${profile.sender_title ? ` (${profile.sender_title})` : ""}
Sender Company: ${companyName || "(not specified — do not mention a company name)"}
Promo / Reason This Lead Was Generated: ${promoReason || "General B2B outreach"}
Offer / Business Context: ${profile.icp_summary?.summary || profile.instructions || "B2B solutions"}
Booking Link (MUST include): ${bookingUrl}
Target Lead: ${lead.contact_name || "Decision Maker"} (${lead.role_title || "Team Lead"}) at ${lead.company_name} (${lead.industry || "Business"}, ${lead.location || ""})
Notes: ${lead.notes || ""}`,
          },
        ],
        { jsonMode: true, timeoutMs: 35_000 }
      );

      const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);

      const updated = await pool.query(
        `UPDATE b2b_leads
         SET personalized_message = $1,
             follow_up_message = $2,
             outreach_reason = CASE WHEN $3 <> '' THEN $3 ELSE outreach_reason END,
             updated_at = NOW()
         WHERE id = $4 AND user_id = $5
         RETURNING *`,
        [
          String(parsed.personalized_message || "").trim(),
          String(parsed.follow_up_message || "").trim(),
          customReason,
          id,
          ownerId,
        ]
      );
      return res.json({ success: true, data: updated.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to generate message" });
    }
  });

  // ─── Send WhatsApp Outreach / Follow-Up (via active channel) ─────────────
  app.post("/api/lead-agent/leads/:id/send-whatsapp", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({ success: false, upgradeRequired: true, error: "Paid plan required." });
      }
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const isFollowUp = Boolean(req.body?.isFollowUp);
      const leadRes = await pool.query(`SELECT * FROM b2b_leads WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      const lead = leadRes.rows[0];
      if (!lead) return res.status(404).json({ success: false, error: "Lead not found" });

      const cleanPhone = String(lead.phone || "").replace(/\D/g, "");
      if (cleanPhone.length < 10) {
        return res.status(400).json({
          success: false,
          error: "Add a valid WhatsApp phone number (with country code) to this lead before sending.",
        });
      }

      const textToSend = String(
        req.body?.message ||
          (isFollowUp ? lead.follow_up_message : lead.personalized_message) ||
          ""
      ).trim();
      if (!textToSend) {
        return res.status(400).json({ success: false, error: "Generate or enter a message first." });
      }

      const channel =
        (await storage.getActiveChannelByUserId(ownerId)) ||
        (await storage.getChannelsByUserId(ownerId))[0];
      if (!channel) {
        return res.status(400).json({
          success: false,
          error: "No WhatsApp channel connected yet. Link your number in Settings → Channels.",
        });
      }

      // Enforce WhatsApp-only outreach: verify number before sending
      if (lead.whatsapp_status === "not_on_whatsapp") {
        return res.status(400).json({
          success: false,
          error: `Number ${lead.phone} is not registered on WhatsApp. Switch or update to an active WhatsApp mobile number first.`,
        });
      }

      const verifyRes = await verifyWhatsAppNumbersForChannel(channel, [cleanPhone]);
      if (verifyRes.connected && verifyRes.results[cleanPhone] !== undefined) {
        const isRegistered = verifyRes.results[cleanPhone].exists;
        await pool.query(
          `UPDATE b2b_leads SET whatsapp_status = $1, whatsapp_checked_at = NOW(), updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [isRegistered ? "verified" : "not_on_whatsapp", id, ownerId]
        );
        if (!isRegistered) {
          return res.status(400).json({
            success: false,
            error: `Number ${lead.phone} is NOT registered on WhatsApp. Update it with a valid WhatsApp mobile number before messaging.`,
          });
        }
      }

      const wa = new WhatsAppApiService(channel);
      await wa.sendDirectMessage({
        messaging_product: "whatsapp",
        to: cleanPhone,
        type: "text",
        text: { body: textToSend },
      });

      const profile = await getOrCreateProfile(ownerId, user.firstName || "business");
      const delayHours = Number(profile.follow_up_delay_hours || 48);
      const nextFollowUp = new Date(Date.now() + delayHours * 60 * 60 * 1000);

      const updated = await pool.query(
        `UPDATE b2b_leads
         SET status = $1,
             follow_up_count = follow_up_count + $2,
             last_contacted_at = NOW(),
             next_follow_up_at = $3,
             updated_at = NOW()
         WHERE id = $4 AND user_id = $5
         RETURNING *`,
        [
          isFollowUp ? "follow_up_sent" : "contacted",
          isFollowUp ? 1 : 0,
          nextFollowUp,
          id,
          ownerId,
        ]
      );

      return res.json({ success: true, data: updated.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to send WhatsApp message" });
    }
  });

  // ─── Call Bookings Tracker (Private per user) ────────────────────────────
  app.get("/api/lead-agent/bookings", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const rows = await pool.query(
        `SELECT * FROM call_bookings WHERE owner_user_id = $1 ORDER BY scheduled_date DESC, scheduled_time DESC LIMIT 200`,
        [getOwnerId(user)]
      );
      return res.json({ success: true, data: rows.rows });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.put("/api/lead-agent/bookings/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const allowedStatuses = ["scheduled", "completed", "no_show", "cancelled"];
      const status = allowedStatuses.includes(req.body?.status) ? req.body.status : "scheduled";
      const updated = await pool.query(
        `UPDATE call_bookings SET status = $1, updated_at = NOW() WHERE id = $2 AND owner_user_id = $3 RETURNING *`,
        [status, parseInt(req.params.id, 10), getOwnerId(user)]
      );
      if (!updated.rows[0]) return res.status(404).json({ success: false, error: "Booking not found" });
      return res.json({ success: true, data: updated.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  // ─── PUBLIC Booking Link Page (/book/:slug) ──────────────────────────────
  app.get("/api/public/book/:slug", async (req: Request, res: Response) => {
    try {
      await ensureLeadAgentTables();
      const r = await pool.query(
        `SELECT business_name, booking_slug, meeting_duration_min, meeting_location, slot_start_hour, slot_end_hour, availability_days
         FROM lead_agent_profiles WHERE booking_slug = $1 LIMIT 1`,
        [String(req.params.slug || "").trim().toLowerCase()]
      );
      if (!r.rows[0]) return res.status(404).json({ success: false, error: "Booking link not found" });
      return res.json({ success: true, data: r.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/public/book/:slug", async (req: Request, res: Response) => {
    try {
      await ensureLeadAgentTables();
      const slug = String(req.params.slug || "").trim().toLowerCase();
      const profRes = await pool.query(
        `SELECT * FROM lead_agent_profiles WHERE booking_slug = $1 LIMIT 1`,
        [slug]
      );
      const profile = profRes.rows[0];
      if (!profile) return res.status(404).json({ success: false, error: "Booking link not found" });

      const { visitorName, companyName, phone, email, scheduledDate, scheduledTime, notes } = req.body || {};
      if (!visitorName || !phone || !scheduledDate || !scheduledTime) {
        return res.status(400).json({
          success: false,
          error: "Name, phone number, date, and time slot are required.",
        });
      }

      // Link to an existing lead if phone matches
      const cleanPhone = String(phone).replace(/\D/g, "");
      let leadId: number | null = null;
      if (cleanPhone.length >= 8) {
        const matchLead = await pool.query(
          `SELECT id FROM b2b_leads WHERE user_id = $1 AND regexp_replace(phone, '\\D', '', 'g') LIKE $2 LIMIT 1`,
          [profile.user_id, `%${cleanPhone.slice(-8)}`]
        );
        if (matchLead.rows[0]) {
          leadId = matchLead.rows[0].id;
          await pool.query(
            `UPDATE b2b_leads SET status = 'booked', updated_at = NOW() WHERE id = $1`,
            [leadId]
          );
        }
      }

      const inserted = await pool.query(
        `INSERT INTO call_bookings (owner_user_id, lead_id, visitor_name, company_name, phone, email, scheduled_date, scheduled_time, notes, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'scheduled')
         RETURNING id, visitor_name, company_name, phone, scheduled_date, scheduled_time, status`,
        [
          profile.user_id,
          leadId,
          String(visitorName).trim(),
          String(companyName || "").trim(),
          String(phone).trim(),
          String(email || "").trim(),
          String(scheduledDate).trim(),
          String(scheduledTime).trim(),
          String(notes || "").trim(),
        ]
      );

      // Automatically confirm the booking via WhatsApp in the background
      if (cleanPhone.length >= 10) {
        void (async () => {
          try {
            const channel =
              (await storage.getActiveChannelByUserId(profile.user_id)) ||
              (await storage.getChannelsByUserId(profile.user_id))[0];
            if (!channel) return;
            const wa = new WhatsAppApiService(channel);
            const hostLabel =
              profile.business_name && profile.business_name !== "conecta-user"
                ? profile.sender_name
                  ? `${profile.sender_name} (${profile.business_name})`
                  : profile.business_name
                : profile.sender_name || (await getUserFullName(profile.user_id)) || "our team";
            const confirmMsg = `Hi ${String(visitorName).trim()}, your ${profile.meeting_duration_min || 30}-min call with ${hostLabel} is confirmed for ${scheduledDate} at ${scheduledTime} (${profile.meeting_location || "WhatsApp Call"}). Looking forward to speaking with you!`;
            await wa.sendDirectMessage({
              messaging_product: "whatsapp",
              to: cleanPhone,
              type: "text",
              text: { body: confirmMsg },
            });
          } catch {}
        })();
      }

      void crypto;

      return res.status(201).json({ success: true, data: inserted.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to confirm booking" });
    }
  });

  // ─── Send / Resend WhatsApp Booking Confirmation ─────────────────────────
  app.post("/api/lead-agent/bookings/:id/confirm-whatsapp", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const bRes = await pool.query(
        `SELECT * FROM call_bookings WHERE id = $1 AND owner_user_id = $2 LIMIT 1`,
        [id, ownerId]
      );
      const booking = bRes.rows[0];
      if (!booking) return res.status(404).json({ success: false, error: "Booking not found" });
      const cleanPhone = String(booking.phone || "").replace(/\D/g, "");
      if (cleanPhone.length < 10) {
        return res.status(400).json({ success: false, error: "No valid phone number on this booking." });
      }
      const channel =
        (await storage.getActiveChannelByUserId(ownerId)) ||
        (await storage.getChannelsByUserId(ownerId))[0];
      if (!channel) {
        return res.status(400).json({ success: false, error: "No WhatsApp channel connected yet." });
      }
      const profile = await getOrCreateProfile(ownerId, user.firstName || "team");
      const senderLabel =
        profile.sender_name?.trim() || (await getUserFullName(user.id, user as any)) || "our team";
      const companyLabel =
        profile.business_name && profile.business_name !== "conecta-user"
          ? profile.business_name.trim()
          : "";
      const hostLabel = companyLabel ? `${senderLabel} from ${companyLabel}` : senderLabel;
      const msg =
        String(req.body?.message || "").trim() ||
        `Hi ${booking.visitor_name}, this is ${hostLabel} confirming your upcoming ${profile.meeting_duration_min || 30}-min call on ${booking.scheduled_date} at ${booking.scheduled_time} (${profile.meeting_location || "WhatsApp Call"}). Reply here if you need to reschedule.`;

      const wa = new WhatsAppApiService(channel);
      await wa.sendDirectMessage({
        messaging_product: "whatsapp",
        to: cleanPhone,
        type: "text",
        text: { body: msg },
      });
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to send confirmation" });
    }
  });

  // ─── Multi-Agent AI Lead Workflows CRUD & Autonomous Runner ─────────────
  app.get("/api/lead-agent/agents", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const agents = (
        await pool.query(
          `SELECT a.*,
            COALESCE(c.total_leads, 0)::int AS total_leads,
            COALESCE(c.verified_wa, 0)::int AS verified_wa,
            COALESCE(c.messaged, 0)::int AS messaged,
            COALESCE(c.followed_up, 0)::int AS followed_up,
            COALESCE(c.booked, 0)::int AS booked
           FROM ai_lead_agents a
           LEFT JOIN (
             SELECT agent_id,
               COUNT(*) AS total_leads,
               COUNT(*) FILTER (WHERE whatsapp_status = 'verified') AS verified_wa,
               COUNT(*) FILTER (WHERE status IN ('contacted','follow_up_sent','replied','booked')) AS messaged,
               COUNT(*) FILTER (WHERE follow_up_count > 0 OR status = 'follow_up_sent') AS followed_up,
               COUNT(*) FILTER (WHERE status = 'booked') AS booked
             FROM b2b_leads
             WHERE user_id = $1 AND agent_id IS NOT NULL
             GROUP BY agent_id
           ) c ON c.agent_id = a.id
           WHERE a.user_id = $1
           ORDER BY a.created_at DESC`,
          [ownerId]
        )
      ).rows;
      return res.json({ success: true, data: agents });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/lead-agent/agents", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({
          success: false,
          upgradeRequired: true,
          error: "Upgrade to Professional or Enterprise to create AI Lead Agents.",
        });
      }
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const goalPrompt = String(req.body?.goalPrompt || "").trim();
      if (!goalPrompt) {
        return res.status(400).json({ success: false, error: "Describe what you want this agent to achieve." });
      }

      const profile = await getOrCreateProfile(ownerId, user.firstName || "business");

      // Parse natural language goalPrompt into structured agent workflow parameters
      let parsedPlan: any = {};
      try {
        const aiConfig = await getActiveAISettingsForChannel(null);
        if (aiConfig?.apiKey) {
          const raw = await generateAICompletion(
            aiConfig,
            [
              {
                role: "system",
                content: `Convert the business goal instruction into a structured B2B WhatsApp lead agent config. Return ONLY valid JSON:
{
  "name": "Short 2-4 word agent name",
  "target_query": "Concise industry/business search term",
  "target_location": "Target city/country",
  "target_roles": "Decision maker roles comma-separated (e.g. Founder, CEO, Director, HR Manager)",
  "message_tone": "consultative",
  "follow_up_delay_hours": 24
}`,
              },
              {
                role: "user",
                content: `Business: ${profile.business_name || "Our Business"}\nBusiness Offer: ${profile.instructions || ""}\nUser Agent Prompt: ${goalPrompt}`,
              },
            ],
            { jsonMode: true, timeoutMs: 25_000 }
          );
          const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
          parsedPlan = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
        }
      } catch {}

      const name = String(req.body?.name || parsedPlan.name || goalPrompt.slice(0, 38)).trim();
      const targetQuery = String(req.body?.targetQuery || parsedPlan.target_query || goalPrompt.slice(0, 80)).trim();
      const targetLocation = String(req.body?.targetLocation || parsedPlan.target_location || "Lagos, Nigeria").trim();
      const targetRoles = String(
        req.body?.targetRoles || parsedPlan.target_roles || "Founder, CEO, Managing Director, Director, HR Manager"
      ).trim();
      const messageTone = String(req.body?.messageTone || parsedPlan.message_tone || "consultative").trim();
      const delayHours = Math.max(4, Math.min(168, Number(req.body?.followUpDelayHours ?? parsedPlan.follow_up_delay_hours ?? 24)));
      const autoFind = req.body?.autoFindLeads !== undefined ? Boolean(req.body.autoFindLeads) : true;
      const autoVerify = req.body?.autoVerifyWhatsapp !== undefined ? Boolean(req.body.autoVerifyWhatsapp) : true;
      const autoSend = req.body?.autoSendOutreach !== undefined ? Boolean(req.body.autoSendOutreach) : false;
      const autoFollowUp = req.body?.autoFollowUp !== undefined ? Boolean(req.body.autoFollowUp) : true;
      const maxDailySends = Math.max(1, Math.min(50, Number(req.body?.maxDailySends ?? 15)));

      const agentSenderName =
        String(req.body?.senderName || profile.sender_name || "").trim() ||
        (await getUserFullName(user.id, user as any)) ||
        "";

      const inserted = await pool.query(
        `INSERT INTO ai_lead_agents (
           user_id, created_by_user_id, sender_name, name, goal_prompt, target_query, target_location, target_roles,
           message_tone, status, auto_find_leads, auto_verify_whatsapp, auto_send_outreach,
           auto_follow_up, follow_up_delay_hours, max_daily_sends, next_run_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11,$12,$13,$14,$15, NOW() + interval '6 hours')
         RETURNING *`,
        [
          ownerId,
          user.id,
          agentSenderName,
          name,
          goalPrompt,
          targetQuery,
          targetLocation,
          targetRoles,
          messageTone,
          autoFind,
          autoVerify,
          autoSend,
          autoFollowUp,
          delayHours,
          maxDailySends,
        ]
      );
      const agent = inserted.rows[0];

      let cycleSummary: any = null;
      if (req.body?.runNow !== false) {
        try {
          const origin = `${req.protocol}://${req.get("host")}`;
          cycleSummary = await executeAgentCycle(agent, user.role, origin);
        } catch (err: any) {
          cycleSummary = { error: err?.message };
        }
      }

      const freshAgent = (
        await pool.query(`SELECT * FROM ai_lead_agents WHERE id = $1`, [agent.id])
      ).rows[0];
      const updatedQuota = await checkUserLeadAgentQuota(ownerId, user.role);

      return res.status(201).json({
        success: true,
        data: freshAgent,
        cycleSummary,
        leadQuota: updatedQuota,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to create agent" });
    }
  });

  app.put("/api/lead-agent/agents/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const curRes = await pool.query(`SELECT * FROM ai_lead_agents WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      const cur = curRes.rows[0];
      if (!cur) return res.status(404).json({ success: false, error: "Agent not found" });
      const b = req.body || {};

      const updated = await pool.query(
        `UPDATE ai_lead_agents
         SET name = $1,
             goal_prompt = $2,
             target_query = $3,
             target_location = $4,
             target_roles = $5,
             status = $6,
             auto_find_leads = $7,
             auto_verify_whatsapp = $8,
             auto_send_outreach = $9,
             auto_follow_up = $10,
             follow_up_delay_hours = $11,
             max_daily_sends = $12,
             updated_at = NOW()
         WHERE id = $13 AND user_id = $14
         RETURNING *`,
        [
          b.name ?? cur.name,
          b.goal_prompt ?? b.goalPrompt ?? cur.goal_prompt,
          b.target_query ?? b.targetQuery ?? cur.target_query,
          b.target_location ?? b.targetLocation ?? cur.target_location,
          b.target_roles ?? b.targetRoles ?? cur.target_roles,
          b.status === "paused" || b.status === "active" ? b.status : cur.status,
          b.auto_find_leads !== undefined ? Boolean(b.auto_find_leads) : cur.auto_find_leads,
          b.auto_verify_whatsapp !== undefined ? Boolean(b.auto_verify_whatsapp) : cur.auto_verify_whatsapp,
          b.auto_send_outreach !== undefined ? Boolean(b.auto_send_outreach) : cur.auto_send_outreach,
          b.auto_follow_up !== undefined ? Boolean(b.auto_follow_up) : cur.auto_follow_up,
          Math.max(4, Math.min(168, Number(b.follow_up_delay_hours ?? cur.follow_up_delay_hours ?? 24))),
          Math.max(1, Math.min(50, Number(b.max_daily_sends ?? cur.max_daily_sends ?? 15))),
          id,
          ownerId,
        ]
      );
      return res.json({ success: true, data: updated.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.delete("/api/lead-agent/agents/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      await pool.query(`UPDATE b2b_leads SET agent_id = NULL WHERE agent_id = $1 AND user_id = $2`, [id, ownerId]);
      await pool.query(`DELETE FROM ai_lead_agents WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  app.post("/api/lead-agent/agents/:id/run", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = getSessionUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const entitlement = await isPaidUser(user);
      if (!entitlement.allowed) {
        return res.status(403).json({ success: false, upgradeRequired: true, error: "Paid plan required." });
      }
      await ensureLeadAgentTables();
      const ownerId = getOwnerId(user);
      const id = parseInt(req.params.id, 10);
      const agentRes = await pool.query(`SELECT * FROM ai_lead_agents WHERE id = $1 AND user_id = $2`, [id, ownerId]);
      const agent = agentRes.rows[0];
      if (!agent) return res.status(404).json({ success: false, error: "Agent not found" });

      const origin = `${req.protocol}://${req.get("host")}`;
      const summary = await executeAgentCycle(agent, user.role, origin);
      const freshAgent = (await pool.query(`SELECT * FROM ai_lead_agents WHERE id = $1`, [id])).rows[0];
      const updatedQuota = await checkUserLeadAgentQuota(ownerId, user.role);

      return res.json({ success: true, data: freshAgent, summary, leadQuota: updatedQuota });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Agent execution failed" });
    }
  });
}

// ─── Autonomous Multi-Step Agent Workflow Executor ──────────────────────────
async function executeAgentCycle(
  agent: any,
  userRole?: string | null,
  origin?: string
): Promise<{
  discovered: number;
  verifiedOnWhatsApp: number;
  messagesPrepared: number;
  messagesSent: number;
  followUpsSent: number;
  summaryText: string;
}> {
  await ensureLeadAgentTables();
  const ownerId = String(agent.user_id);
  const profile = await getOrCreateProfile(ownerId, "business");
  const bookingUrl = getEffectiveBookingUrlFromOrigin(origin || "", profile);
  const channel =
    (await storage.getActiveChannelByUserId(ownerId)) ||
    (await storage.getChannelsByUserId(ownerId))[0];

  let discoveredCount = 0;
  let verifiedOnWa = 0;
  let messagesPrepared = 0;
  let messagesSent = 0;
  let followUpsSent = 0;

  // 1. Scale / Discover fresh non-duplicate leads if enabled & within plan quota
  if (agent.auto_find_leads) {
    const quota = await checkUserLeadAgentQuota(ownerId, userRole);
    if (quota.allowed) {
      const existingRows = (
        await pool.query(`SELECT company_name, website, phone FROM b2b_leads WHERE user_id = $1`, [ownerId])
      ).rows;
      const excludeCompanies = existingRows.map((r) => String(r.company_name || "")).filter(Boolean);
      const excludeDomains = existingRows.map((r) => getDomainFromUrl(String(r.website || ""))).filter(Boolean);
      const excludePhones = existingRows.map((r) => String(r.phone || "")).filter(Boolean);

      try {
        const { leads: discovered } = await discoverEnrichedLeads({
          query: agent.target_query || agent.goal_prompt,
          location: agent.target_location || "Lagos, Nigeria",
          targetRoles: agent.target_roles || "Founder, CEO, Director, HR Manager",
          icpSummary: profile.icp_summary || {},
          excludeCompanies,
          excludeDomains,
          excludePhones,
        });

        const phonesToCheck = discovered
          .flatMap((l) => [l.phone, ...(Array.isArray(l.enrichment_data?.allPhonesFound) ? l.enrichment_data.allPhonesFound : [])])
          .filter((p): p is string => Boolean(p && String(p).replace(/\D/g, "").length >= 10))
          .slice(0, 12);
        let waMap: Record<string, { exists: boolean; normalizedPhone: string }> = {};
        if (channel && agent.auto_verify_whatsapp && phonesToCheck.length > 0) {
          const v = await verifyWhatsAppNumbersForChannel(channel, phonesToCheck);
          if (v.connected) waMap = v.results;
        }

        const existingNameSet = new Set(excludeCompanies.map((n) => normalizeCompanyName(n)).filter(Boolean));
        const existingDomainSet = new Set(excludeDomains.filter(Boolean));
        const existingPhoneSet = new Set(
          excludePhones.map((p) => String(p).replace(/\D/g, "").slice(-10)).filter((p) => p.length >= 8)
        );
        const agentReason = String(agent.goal_prompt || agent.target_query || "").trim();

        for (const l of discovered) {
          if (!l?.company_name) continue;
          const nKey = normalizeCompanyName(l.company_name);
          const dKey = getDomainFromUrl(l.website || "");
          const allPhones: string[] = Array.from(
            new Set([l.phone, ...(l.enrichment_data?.allPhonesFound || [])].filter(Boolean))
          );
          const bestPhone = allPhones.find((p) => waMap[p]?.exists === true) || l.phone;
          const pKey = String(bestPhone || "").replace(/\D/g, "").slice(-10);
          if (
            (nKey && existingNameSet.has(nKey)) ||
            (dKey && existingDomainSet.has(dKey)) ||
            (pKey.length >= 8 && existingPhoneSet.has(pKey))
          ) {
            continue;
          }
          if (nKey) existingNameSet.add(nKey);
          if (dKey) existingDomainSet.add(dKey);
          if (pKey.length >= 8) existingPhoneSet.add(pKey);

          let waStatus = "unverified";
          if (bestPhone && waMap[bestPhone] !== undefined) {
            waStatus = waMap[bestPhone].exists ? "verified" : "not_on_whatsapp";
            if (waStatus === "verified") verifiedOnWa++;
          }

          await pool.query(
            `INSERT INTO b2b_leads (
               user_id, agent_id, outreach_reason, company_name, contact_name, role_title, industry, location,
               phone, email, email_verified, whatsapp_status, whatsapp_checked_at,
               website, linkedin_url, avatar_url, source_url, score, status, notes, source, enrichment_data
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'new',$19,'conecta_ai',$20::jsonb)`,
            [
              ownerId,
              agent.id,
              agentReason,
              l.company_name,
              l.contact_name,
              l.role_title,
              l.industry,
              l.location || agent.target_location,
              bestPhone,
              l.email,
              Boolean(l.email_verified),
              waStatus,
              waStatus !== "unverified" ? new Date() : null,
              l.website,
              l.linkedin_url,
              l.avatar_url,
              l.source_url,
              waStatus === "verified" ? "hot" : l.score,
              l.notes,
              JSON.stringify(l.enrichment_data || {}),
            ]
          );
          discoveredCount++;
        }

        if (discovered.length > 0) {
          await recordLeadAgentRequest(ownerId, agent.target_query || agent.goal_prompt, agent.target_location || "", discoveredCount);
        }
      } catch (err: any) {
        console.warn("[LeadAgentCycle] Discovery warning:", err?.message);
      }
    }
  }

  // 2. Only draft AI messages during agent cycle when auto-send / auto-follow-up is explicitly enabled.
  // Otherwise, messages are generated strictly on-demand when the user clicks "Write Message".
  const shouldAutoDraft = Boolean(agent.auto_send_outreach || agent.auto_follow_up);
  const aiConfig = shouldAutoDraft ? await getActiveAISettingsForChannel(null) : null;
  const effectiveSender =
    String(agent.sender_name || profile.sender_name || "").trim() ||
    (await getUserFullName(agent.created_by_user_id || ownerId)) ||
    "our team";
  const effectiveCompany =
    profile.business_name && profile.business_name !== "conecta-user"
      ? profile.business_name.trim()
      : "";

  if (shouldAutoDraft && aiConfig?.apiKey) {
    const needCopy = (
      await pool.query(
        `SELECT * FROM b2b_leads
         WHERE user_id = $1 AND agent_id = $2
           AND COALESCE(personalized_message, '') = ''
           AND whatsapp_status != 'not_on_whatsapp'
         ORDER BY created_at DESC LIMIT 6`,
        [ownerId, agent.id]
      )
    ).rows;

    for (const lead of needCopy) {
      try {
        const raw = await generateAICompletion(
          aiConfig,
          [
            {
              role: "system",
              content: `Write concise B2B WhatsApp outreach messages ON BEHALF OF the team member with tone "${agent.message_tone || "consultative"}".
CRITICAL RULES:
- Speak in FIRST PERSON as ${effectiveSender}${profile.sender_title ? ` (${profile.sender_title})` : ""}.
- Introduce yourself naturally by name${effectiveCompany ? ` and state the company you work for ("I'm ${effectiveSender} from ${effectiveCompany}")` : ` (Company not specified — do NOT invent any company name, just address as "${effectiveSender}")`}.
- Mention the prospect's company/role, align with the goal, and include the booking link.
Return ONLY JSON:
{
  "personalized_message": "First WhatsApp opener under 65 words speaking as ${effectiveSender}${effectiveCompany ? ` from ${effectiveCompany}` : ""}, with booking link.",
  "follow_up_message": "Polite follow-up under 45 words as ${effectiveSender} nudging to pick a call slot on the booking link."
}`,
            },
            {
              role: "user",
              content: `Sender Name: ${effectiveSender}
Sender Company: ${effectiveCompany || "(not specified)"}
Promo / Reason This Lead Was Generated: ${lead.outreach_reason || agent.goal_prompt}
Offer / Business Context: ${profile.icp_summary?.summary || profile.instructions || "B2B solutions"}
Booking Link (MUST include): ${bookingUrl}
Target: ${lead.contact_name || "Decision Maker"} (${lead.role_title || "Executive"}) at ${lead.company_name} (${lead.industry || ""})`,
            },
          ],
          { jsonMode: true, timeoutMs: 25_000 }
        );
        const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
        await pool.query(
          `UPDATE b2b_leads SET personalized_message = $1, follow_up_message = $2, updated_at = NOW() WHERE id = $3`,
          [String(parsed.personalized_message || "").trim(), String(parsed.follow_up_message || "").trim(), lead.id]
        );
        messagesPrepared++;
      } catch {}
    }
  }

  // 3. Auto-send initial outreach strictly to WhatsApp-verified numbers within safe daily pacing cap
  if (channel) {
    const wa = new WhatsAppApiService(channel);
    const delayHours = Number(agent.follow_up_delay_hours || 24);
    const channelAgeDays = (channel as any)?.createdAt
      ? Math.max(0, Math.floor((Date.now() - new Date((channel as any).createdAt).getTime()) / (1000 * 60 * 60 * 24)))
      : 0;
    const safeAgeCap = channelAgeDays < 3 ? 5 : channelAgeDays < 7 ? 10 : 15;
    const maxSends = Math.max(1, Math.min(safeAgeCap, Number(agent.max_daily_sends || 5)));

    const sentTodayRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM b2b_leads
       WHERE user_id = $1 AND agent_id = $2 AND last_contacted_at >= CURRENT_DATE`,
      [ownerId, agent.id]
    );
    let remainingDaily = Math.max(0, maxSends - Number(sentTodayRes.rows[0]?.cnt || 0));

    if (agent.auto_send_outreach && remainingDaily > 0) {
      const readyToSend = (
        await pool.query(
          `SELECT * FROM b2b_leads
           WHERE user_id = $1 AND agent_id = $2
             AND status = 'new'
             AND whatsapp_status = 'verified'
             AND COALESCE(phone, '') <> ''
             AND COALESCE(personalized_message, '') <> ''
           ORDER BY created_at ASC LIMIT $3`,
          [ownerId, agent.id, Math.min(3, remainingDaily)]
        )
      ).rows;

      for (const lead of readyToSend) {
        const cleanPhone = String(lead.phone || "").replace(/\D/g, "");
        if (cleanPhone.length < 10) continue;
        try {
          await wa.sendDirectMessage({
            messaging_product: "whatsapp",
            to: cleanPhone,
            type: "text",
            text: { body: lead.personalized_message },
          });
          await pool.query(
            `UPDATE b2b_leads
             SET status = 'contacted',
                 last_contacted_at = NOW(),
                 next_follow_up_at = NOW() + ($1 || ' hours')::interval,
                 updated_at = NOW()
             WHERE id = $2`,
            [String(delayHours), lead.id]
          );
          messagesSent++;
          remainingDaily--;
          // Human-like randomized delay (20-45s) between cold outreach messages
          await new Promise((r) => setTimeout(r, 20_000 + Math.floor(Math.random() * 25_000)));
        } catch {}
      }
    }

    // 4. Auto follow-up on contacted leads whose follow-up timer is due
    if (agent.auto_follow_up && remainingDaily > 0) {
      const dueFollowUps = (
        await pool.query(
          `SELECT * FROM b2b_leads
           WHERE user_id = $1 AND agent_id = $2
             AND status IN ('contacted', 'follow_up_sent')
             AND whatsapp_status = 'verified'
             AND follow_up_count < 2
             AND next_follow_up_at IS NOT NULL
             AND next_follow_up_at <= NOW()
             AND COALESCE(follow_up_message, '') <> ''
           ORDER BY next_follow_up_at ASC LIMIT $3`,
          [ownerId, agent.id, Math.min(3, remainingDaily)]
        )
      ).rows;

      for (const lead of dueFollowUps) {
        const cleanPhone = String(lead.phone || "").replace(/\D/g, "");
        if (cleanPhone.length < 10) continue;
        try {
          await wa.sendDirectMessage({
            messaging_product: "whatsapp",
            to: cleanPhone,
            type: "text",
            text: { body: lead.follow_up_message },
          });
          await pool.query(
            `UPDATE b2b_leads
             SET status = 'follow_up_sent',
                 follow_up_count = follow_up_count + 1,
                 last_contacted_at = NOW(),
                 next_follow_up_at = NOW() + ($1 || ' hours')::interval,
                 updated_at = NOW()
             WHERE id = $2`,
            [String(delayHours * 2), lead.id]
          );
          followUpsSent++;
          remainingDaily--;
          // Human-like randomized delay (20-45s) between automated follow-ups
          await new Promise((r) => setTimeout(r, 20_000 + Math.floor(Math.random() * 25_000)));
        } catch {}
      }
    }
  }

  const summaryText = `Discovered ${discoveredCount} leads (${verifiedOnWa} on WhatsApp) • ${messagesPrepared} drafts • ${messagesSent} sent • ${followUpsSent} follow-ups`;
  await pool.query(
    `UPDATE ai_lead_agents
     SET last_run_at = NOW(),
         next_run_at = NOW() + interval '6 hours',
         last_run_summary = $1,
         updated_at = NOW()
     WHERE id = $2`,
    [summaryText, agent.id]
  );

  return {
    discovered: discoveredCount,
    verifiedOnWhatsApp: verifiedOnWa,
    messagesPrepared,
    messagesSent,
    followUpsSent,
    summaryText,
  };
}

let leadAgentCronTimer: NodeJS.Timeout | null = null;
export function startLeadAgentCron() {
  if (leadAgentCronTimer) return;
  leadAgentCronTimer = setInterval(async () => {
    try {
      await ensureLeadAgentTables();
      const dueAgents = (
        await pool.query(
          `SELECT * FROM ai_lead_agents
           WHERE status = 'active' AND (next_run_at IS NULL OR next_run_at <= NOW())
           ORDER BY last_run_at ASC NULLS FIRST LIMIT 3`
        )
      ).rows;

      for (const agent of dueAgents) {
        try {
          await executeAgentCycle(agent, "admin");
        } catch (err: any) {
          console.warn("[LeadAgentCron] Agent cycle warning:", err?.message);
        }
      }
    } catch {}
  }, 10 * 60_000);
}
