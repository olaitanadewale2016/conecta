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
  getEnrichmentStatus,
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

    CREATE TABLE IF NOT EXISTS b2b_leads (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR NOT NULL,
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

async function getOrCreateProfile(userId: string, fallbackName = "my-business") {
  await ensureLeadAgentTables();
  const existing = await pool.query(`SELECT * FROM lead_agent_profiles WHERE user_id = $1 LIMIT 1`, [userId]);
  if (existing.rows[0]) return existing.rows[0];

  const baseSlug = slugify(fallbackName) || "call";
  const uniqueSlug = `${baseSlug}-${userId.slice(0, 6).toLowerCase()}`;
  const inserted = await pool.query(
    `INSERT INTO lead_agent_profiles (user_id, booking_slug, business_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
     RETURNING *`,
    [userId, uniqueSlug, fallbackName]
  );
  return inserted.rows[0];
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
      const profile = await getOrCreateProfile(ownerId, user.firstName || "conecta-user");
      return res.json({
        success: true,
        entitlement,
        leadQuota,
        enrichment: getEnrichmentStatus(),
        data: {
          ...profile,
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
             website_url = $2,
             instructions = $3,
             use_knowledge_base = $4,
             booking_slug = $5,
             external_booking_url = $6,
             meeting_duration_min = $7,
             meeting_location = $8,
             slot_start_hour = $9,
             slot_end_hour = $10,
             follow_up_delay_hours = $11,
             updated_at = NOW()
         WHERE user_id = $12
         RETURNING *`,
        [
          b.business_name !== undefined ? String(b.business_name).trim() : cur.business_name,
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

      const normalizeName = (s: string) =>
        s.toLowerCase().replace(/\b(ltd|limited|llc|inc|plc|corp|group|nigeria|company)\b/g, "").replace(/[^a-z0-9]/g, "");
      const existingNameSet = new Set(excludeCompanies.map(normalizeName).filter(Boolean));
      const existingDomainSet = new Set(excludeDomains);
      const existingPhoneSet = new Set(
        excludePhones.map((p) => p.replace(/\D/g, "").slice(-10)).filter((p) => p.length >= 8)
      );

      const { leads: discovered, mode, sourcesUsed } = await discoverEnrichedLeads({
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
        .filter((p): p is string => Boolean(p && String(p).replace(/\D/g, "").length >= 10));
      let waCheckMap: Record<string, { exists: boolean; normalizedPhone: string }> = {};
      if (channel && candidatePhones.length > 0) {
        try {
          const vRes = await verifyWhatsAppNumbersForChannel(channel, candidatePhones);
          if (vRes.connected) waCheckMap = vRes.results;
        } catch {}
      }

      const inserted: any[] = [];
      for (const l of discovered) {
        if (!l?.company_name) continue;
        const nKey = normalizeName(l.company_name);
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
             user_id, company_name, contact_name, role_title, industry, location,
             phone, email, email_verified, whatsapp_status, whatsapp_checked_at,
             website, linkedin_url, avatar_url, source_url, score, status, notes, source, enrichment_data
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'new',$17,$18,$19::jsonb)
           RETURNING *`,
          [
            ownerId,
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
            l.source,
            JSON.stringify(l.enrichment_data || {}),
          ]
        );
        inserted.push(r.rows[0]);
      }

      if (discovered.length > 0) {
        await recordLeadAgentRequest(ownerId, query, location, inserted.length);
      }
      const updatedQuota = await checkUserLeadAgentQuota(ownerId, user.role);

      return res.json({ success: true, mode, sourcesUsed, leadQuota: updatedQuota, data: inserted });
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

      const profile = await getOrCreateProfile(ownerId, user.firstName || "business");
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
            content: `Write concise, warm, non-spammy B2B WhatsApp outreach messages for a Nigerian/global business. Return ONLY valid JSON:
{
  "personalized_message": "First WhatsApp message (under 70 words) mentioning the prospect's company/role, clear value, and inviting a quick call with the booking link.",
  "follow_up_message": "Short polite follow-up message (under 45 words) sent 48 hours later including the booking link."
}`,
          },
          {
            role: "user",
            content: `My Business: ${profile.business_name || "Our company"}
About Us: ${profile.icp_summary?.summary || profile.instructions || "B2B solutions"}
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
         SET personalized_message = $1, follow_up_message = $2, updated_at = NOW()
         WHERE id = $3 AND user_id = $4
         RETURNING *`,
        [
          String(parsed.personalized_message || "").trim(),
          String(parsed.follow_up_message || "").trim(),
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
         RETURNING id, visitor_name, company_name, scheduled_date, scheduled_time, status`,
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

      // Avoid unused crypto import warning if not used
      void crypto;

      return res.status(201).json({ success: true, data: inserted.rows[0] });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to confirm booking" });
    }
  });
}
