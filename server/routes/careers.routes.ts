import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { requireAuth, requireRole } from "../middlewares/auth.middleware";

const DEFAULT_ROLES = [
  {
    title: "Customer Success & Onboarding Specialist",
    department: "support",
    location: "Lagos, Nigeria / Remote",
    type: "Full-time",
    experience: "1–3 years",
    description:
      "Help Nigerian businesses, creators, and teams connect WhatsApp, set up automated Status schedules, and succeed with Conecta.",
    requirements: [
      "Customer Support",
      "WhatsApp Business Tools",
      "Clear Communication",
      "Problem Solving",
    ],
    is_active: true,
  },
  {
    title: "Growth & Partnerships Associate",
    department: "marketing",
    location: "Lagos, Nigeria / Hybrid",
    type: "Full-time",
    experience: "2+ years",
    description:
      "Grow Conecta adoption across SMEs, e-commerce vendors, schools, and clinics in Nigeria through campaigns and community partnerships.",
    requirements: [
      "Digital Marketing",
      "Social & Content Growth",
      "Lead Generation",
      "Analytics",
    ],
    is_active: true,
  },
  {
    title: "Full Stack TypeScript Developer",
    department: "engineering",
    location: "Remote (Nigeria)",
    type: "Full-time",
    experience: "2–4 years",
    description:
      "Build reliable messaging workflows, AI automation features, Paystack billing integrations, and responsive UI across React, Node.js, and PostgreSQL.",
    requirements: ["React / TypeScript", "Node.js / Express", "PostgreSQL", "API Integrations"],
    is_active: true,
  },
  {
    title: "Sales & Account Executive",
    department: "sales",
    location: "Lagos / Abuja / Remote",
    type: "Full-time",
    experience: "1–3 years",
    description:
      "Onboard high-growth businesses onto Conecta's multi-channel Professional and Enterprise plans and manage ongoing client relationships.",
    requirements: ["B2B SaaS Sales", "Pipeline Management", "Client Demos", "Negotiation"],
    is_active: true,
  },
];

let tableReady = false;
async function ensureCareerRolesTable() {
  if (tableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS career_roles (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      department VARCHAR(64) NOT NULL DEFAULT 'general',
      location TEXT NOT NULL DEFAULT 'Lagos, Nigeria / Remote',
      type VARCHAR(64) NOT NULL DEFAULT 'Full-time',
      experience VARCHAR(64) NOT NULL DEFAULT '1–3 years',
      description TEXT NOT NULL,
      requirements JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `);

  const countRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM career_roles`);
  if ((countRes.rows[0]?.cnt ?? 0) === 0) {
    for (const r of DEFAULT_ROLES) {
      await pool.query(
        `INSERT INTO career_roles (title, department, location, type, experience, description, requirements, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
        [
          r.title,
          r.department,
          r.location,
          r.type,
          r.experience,
          r.description,
          JSON.stringify(r.requirements),
          r.is_active,
        ]
      );
    }
  }
  tableReady = true;
}

function normalizeRole(row: any) {
  return {
    id: row.id,
    title: row.title,
    department: row.department,
    location: row.location,
    type: row.type,
    experience: row.experience,
    description: row.description,
    requirements: Array.isArray(row.requirements) ? row.requirements : [],
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function registerCareersRoutes(app: Express) {
  // Public: returns open roles for the /careers page
  app.get("/api/careers/roles", async (_req: Request, res: Response) => {
    try {
      await ensureCareerRolesTable();
      const result = await pool.query(
        `SELECT * FROM career_roles WHERE is_active = true ORDER BY created_at DESC, id DESC`
      );
      return res.json({ success: true, data: result.rows.map(normalizeRole) });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to load roles" });
    }
  });

  // Superadmin: returns ALL roles (open + closed)
  app.get(
    "/api/admin/careers/roles",
    requireAuth,
    requireRole("superadmin"),
    async (_req: Request, res: Response) => {
      try {
        await ensureCareerRolesTable();
        const result = await pool.query(
          `SELECT * FROM career_roles ORDER BY created_at DESC, id DESC`
        );
        return res.json({ success: true, data: result.rows.map(normalizeRole) });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message || "Failed to load roles" });
      }
    }
  );

  // Superadmin: create new open role
  app.post(
    "/api/admin/careers/roles",
    requireAuth,
    requireRole("superadmin"),
    async (req: Request, res: Response) => {
      try {
        await ensureCareerRolesTable();
        const {
          title,
          department = "engineering",
          location = "Lagos, Nigeria / Remote",
          type = "Full-time",
          experience = "1–3 years",
          description,
          requirements = [],
          isActive = true,
        } = req.body || {};

        if (!String(title || "").trim() || !String(description || "").trim()) {
          return res
            .status(400)
            .json({ success: false, error: "Title and description are required." });
        }

        const reqList = Array.isArray(requirements)
          ? requirements.map((x: any) => String(x).trim()).filter(Boolean)
          : String(requirements || "")
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean);

        const inserted = await pool.query(
          `INSERT INTO career_roles (title, department, location, type, experience, description, requirements, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
           RETURNING *`,
          [
            String(title).trim(),
            String(department).trim().toLowerCase(),
            String(location).trim(),
            String(type).trim(),
            String(experience).trim(),
            String(description).trim(),
            JSON.stringify(reqList),
            Boolean(isActive),
          ]
        );
        return res.status(201).json({ success: true, data: normalizeRole(inserted.rows[0]) });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message || "Failed to create role" });
      }
    }
  );

  // Superadmin: update or toggle open/closed
  app.put(
    "/api/admin/careers/roles/:id",
    requireAuth,
    requireRole("superadmin"),
    async (req: Request, res: Response) => {
      try {
        await ensureCareerRolesTable();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id)) {
          return res.status(400).json({ success: false, error: "Invalid role ID" });
        }
        const existing = await pool.query(`SELECT * FROM career_roles WHERE id = $1`, [id]);
        if (existing.rows.length === 0) {
          return res.status(404).json({ success: false, error: "Role not found" });
        }
        const cur = existing.rows[0];
        const b = req.body || {};
        const reqList =
          b.requirements === undefined
            ? cur.requirements
            : Array.isArray(b.requirements)
              ? b.requirements.map((x: any) => String(x).trim()).filter(Boolean)
              : String(b.requirements || "")
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean);

        const updated = await pool.query(
          `UPDATE career_roles
           SET title = $1, department = $2, location = $3, type = $4,
               experience = $5, description = $6, requirements = $7::jsonb,
               is_active = $8, updated_at = NOW()
           WHERE id = $9
           RETURNING *`,
          [
            b.title !== undefined ? String(b.title).trim() : cur.title,
            b.department !== undefined ? String(b.department).trim().toLowerCase() : cur.department,
            b.location !== undefined ? String(b.location).trim() : cur.location,
            b.type !== undefined ? String(b.type).trim() : cur.type,
            b.experience !== undefined ? String(b.experience).trim() : cur.experience,
            b.description !== undefined ? String(b.description).trim() : cur.description,
            JSON.stringify(reqList),
            b.isActive !== undefined ? Boolean(b.isActive) : cur.is_active,
            id,
          ]
        );
        return res.json({ success: true, data: normalizeRole(updated.rows[0]) });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message || "Failed to update role" });
      }
    }
  );

  // Superadmin: delete a role
  app.delete(
    "/api/admin/careers/roles/:id",
    requireAuth,
    requireRole("superadmin"),
    async (req: Request, res: Response) => {
      try {
        await ensureCareerRolesTable();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id)) {
          return res.status(400).json({ success: false, error: "Invalid role ID" });
        }
        await pool.query(`DELETE FROM career_roles WHERE id = $1`, [id]);
        return res.json({ success: true });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message || "Failed to delete role" });
      }
    }
  );
}
