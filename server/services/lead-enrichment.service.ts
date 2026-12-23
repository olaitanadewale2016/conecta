import dns from "dns/promises";
import { generateAICompletion, getActiveAISettingsForChannel } from "./ai.service";

export interface EnrichedLeadCandidate {
  company_name: string;
  contact_name: string;
  role_title: string;
  industry: string;
  location: string;
  phone: string;
  email: string;
  email_verified: boolean;
  website: string;
  linkedin_url: string;
  avatar_url: string;
  source_url: string;
  score: "hot" | "warm" | "cold";
  notes: string;
  source: string;
  enrichment_data?: Record<string, any>;
}

interface SearchHit {
  url: string;
  title: string;
  description: string;
  markdown?: string;
  metadata?: Record<string, any>;
}

// ─── Firecrawl Cloud Key Round-Robin Pool ───────────────────────────────────
let fcKeyCursor = 0;
const fcCooldowns = new Map<string, number>();

export function getFirecrawlApiKeys(): string[] {
  const keys: string[] = [];
  const push = (val?: string | null) => {
    if (!val) return;
    for (const part of String(val).split(/[,;\n]+/)) {
      const k = part.trim();
      if (k && !keys.includes(k)) keys.push(k);
    }
  };
  push(process.env.FIRECRAWL_API_KEYS);
  push(process.env.FIRECRAWL_API_KEY);
  for (let i = 1; i <= 10; i++) {
    push(process.env[`FIRECRAWL_API_KEY_${i}`]);
  }
  return keys;
}

export function getFirecrawlBaseUrl(): string {
  return (process.env.FIRECRAWL_BASE_URL || "https://api.firecrawl.dev").trim().replace(/\/+$/, "");
}

export function getEnrichmentStatus() {
  const fcKeys = getFirecrawlApiKeys();
  const searxngUrl = (process.env.SEARXNG_URL || "").trim();
  return {
    firecrawlConfigured: fcKeys.length > 0,
    firecrawlKeyCount: fcKeys.length,
    firecrawlBaseUrl: getFirecrawlBaseUrl(),
    searxngConfigured: Boolean(searxngUrl),
    mode: fcKeys.length > 0 ? "firecrawl" : searxngUrl ? "searxng" : "ai_only",
  };
}

function getOrderedFirecrawlKeys(): string[] {
  const all = getFirecrawlApiKeys();
  if (all.length === 0) return [];
  const now = Date.now();
  const start = fcKeyCursor % all.length;
  fcKeyCursor = (fcKeyCursor + 1) % all.length;

  const rotated = [...all.slice(start), ...all.slice(0, start)];
  const ready = rotated.filter((k) => (fcCooldowns.get(k) || 0) <= now);
  return ready.length > 0 ? ready : rotated;
}

async function firecrawlFetch(path: string, body: Record<string, any>, timeoutMs = 25_000): Promise<any> {
  const keys = getOrderedFirecrawlKeys();
  if (keys.length === 0) {
    throw new Error("FIRECRAWL_API_KEY is not configured.");
  }
  const baseUrl = getFirecrawlBaseUrl();
  let lastError = "Firecrawl request failed";

  for (const key of keys) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (res.ok) {
        const json = await res.json();
        fcCooldowns.delete(key);
        return json;
      }

      const txt = await res.text().catch(() => "");
      lastError = `Firecrawl HTTP ${res.status}: ${txt.slice(0, 180)}`;

      if (res.status === 429 || res.status === 402 || res.status === 401 || res.status >= 500) {
        const cooldownMs = res.status === 401 || res.status === 402 ? 15 * 60_000 : 90_000;
        fcCooldowns.set(key, Date.now() + cooldownMs);
        continue;
      }
      throw new Error(lastError);
    } catch (err: any) {
      if (err?.name === "AbortError") {
        lastError = "Firecrawl request timed out";
      } else {
        lastError = err?.message || lastError;
      }
      fcCooldowns.set(key, Date.now() + 60_000);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(lastError);
}

// ─── Search Providers (Firecrawl Cloud Search + optional SearXNG fallback) ──
export async function searchWebLeads(query: string, limit = 6): Promise<SearchHit[]> {
  if (getFirecrawlApiKeys().length > 0) {
    try {
      const json = await firecrawlFetch("/v1/search", {
        query,
        limit,
        scrapeOptions: {
          formats: ["markdown"],
          onlyMainContent: true,
        },
      });
      const data = Array.isArray(json?.data) ? json.data : [];
      return data
        .filter((d: any) => d?.url)
        .map((d: any) => ({
          url: String(d.url),
          title: String(d.title || d.metadata?.title || ""),
          description: String(d.description || d.metadata?.description || ""),
          markdown: typeof d.markdown === "string" ? d.markdown : undefined,
          metadata: d.metadata && typeof d.metadata === "object" ? d.metadata : undefined,
        }));
    } catch (err: any) {
      console.warn("[LeadEnrich] Firecrawl search failed, checking fallback:", err?.message);
    }
  }

  const searxUrl = (process.env.SEARXNG_URL || "").trim().replace(/\/+$/, "");
  if (searxUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const url = `${searxUrl}/search?q=${encodeURIComponent(query)}&format=json&language=en`;
      const res = await fetch(url, { signal: controller.signal });
      if (res.ok) {
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        return results.slice(0, limit).map((r: any) => ({
          url: String(r.url || ""),
          title: String(r.title || ""),
          description: String(r.content || ""),
        })).filter((r: SearchHit) => r.url);
      }
    } catch (err: any) {
      console.warn("[LeadEnrich] SearXNG search failed:", err?.message);
    } finally {
      clearTimeout(timer);
    }
  }

  return [];
}

export async function scrapePageWithFirecrawl(url: string): Promise<{ markdown: string; metadata: Record<string, any> } | null> {
  if (!url || getFirecrawlApiKeys().length === 0) return null;
  if (/linkedin\.com/i.test(url)) return null; // Never scrape LinkedIn pages directly
  try {
    const normalized = url.startsWith("http") ? url : `https://${url}`;
    const json = await firecrawlFetch("/v1/scrape", {
      url: normalized,
      formats: ["markdown"],
      onlyMainContent: false,
    });
    const data = json?.data || {};
    return {
      markdown: String(data.markdown || "").slice(0, 12_000),
      metadata: data.metadata && typeof data.metadata === "object" ? data.metadata : {},
    };
  } catch (err: any) {
    console.warn("[LeadEnrich] Firecrawl scrape skipped for", url, err?.message);
    return null;
  }
}

// ─── Extractors (Emails, Mobile/WhatsApp, LinkedIn, Avatars) ───────────────
const IGNORED_EMAIL_DOMAINS = [
  "example.com",
  "domain.com",
  "email.com",
  "sentry.io",
  "wixpress.com",
  "w3.org",
  "schema.org",
  "googleapis.com",
  "googleusercontent.com",
  "cloudflare.com",
];

export function extractPublicEmails(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g) || [];
  const out: string[] = [];
  for (const raw of matches) {
    const email = raw.toLowerCase().trim().replace(/[.,;:)>\]'"]+$/, "");
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js|ico|woff|woff2)$/i.test(email)) continue;
    const domain = email.split("@")[1] || "";
    if (!domain || IGNORED_EMAIL_DOMAINS.some((d) => domain.endsWith(d))) continue;
    if (!out.includes(email)) out.push(email);
  }
  return out.slice(0, 12);
}

export function extractPublicPhones(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  const pushClean = (raw: string) => {
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return;
    // Filter out obvious year/date/timestamp numbers
    if (/^20\d{2}(0[1-9]|1[0-2])/.test(digits)) return;
    let normalized = digits;
    if (normalized.length === 11 && /^0[789][01]\d{8}$/.test(normalized)) {
      normalized = `234${normalized.slice(1)}`;
    }
    if (!out.includes(normalized)) out.push(normalized);
  };

  // Priority 1: explicit WhatsApp links
  const waLinks = text.match(/(?:wa\.me\/|api\.whatsapp\.com\/send\?[^\s)"']*phone=)\+?[\d\s()-]{10,18}/gi) || [];
  for (const m of waLinks) pushClean(m.replace(/.*?(?:wa\.me\/|phone=)/i, ""));

  // Priority 2: explicit tel: links
  const telLinks = text.match(/tel:\+?[\d\s()-]{10,20}/gi) || [];
  for (const m of telLinks) pushClean(m.replace(/^tel:/i, ""));

  // Priority 3: Nigerian & international mobile formats in text
  const intlMatches = text.match(/(?:\+|00)\d{1,3}[\s.-]?(?:\(?\d{2,4}\)?[\s.-]?)\d{3,4}[\s.-]?\d{3,4}/g) || [];
  for (const m of intlMatches) pushClean(m);

  const ngLocal = text.match(/\b0[789][01]\d[\s.-]?\d{3}[\s.-]?\d{4}\b/g) || [];
  for (const m of ngLocal) pushClean(m);

  return out.slice(0, 8);
}

export function extractLinkedInUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|company)\/[a-zA-Z0-9_%-]+\/?/gi) || [];
  const unique: string[] = [];
  for (const m of matches) {
    const clean = m.split("?")[0].replace(/\/+$/, "");
    if (!unique.includes(clean)) unique.push(clean);
  }
  return unique.slice(0, 5);
}

export function getDomainFromUrl(url: string): string {
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function pickSafeAvatarUrl(websiteUrl: string, metadata?: Record<string, any>): string {
  const og = String(metadata?.ogImage || metadata?.["og:image"] || metadata?.twitterImage || "").trim();
  if (og && /^https?:\/\//i.test(og) && !og.startsWith("data:") && og.length < 500) {
    return og;
  }
  const domain = getDomainFromUrl(websiteUrl);
  if (domain && !domain.includes("linkedin.com") && !domain.includes("facebook.com")) {
    return `https://unavatar.io/${domain}`;
  }
  return "";
}

// ─── Free Email Domain MX Verification ──────────────────────────────────────
const mxCache = new Map<string, { ok: boolean; expiresAt: number }>();

export async function verifyEmailDomain(email: string): Promise<boolean> {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean.includes("@")) return false;
  const domain = clean.split("@")[1];
  if (!domain || !domain.includes(".")) return false;

  const cached = mxCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) return cached.ok;

  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("MX timeout")), 3500)),
    ]);
    const ok = Array.isArray(records) && records.length > 0;
    mxCache.set(domain, { ok, expiresAt: Date.now() + 60 * 60_000 });
    return ok;
  } catch {
    mxCache.set(domain, { ok: false, expiresAt: Date.now() + 15 * 60_000 });
    return false;
  }
}

// ─── High-Level Decision-Maker Discovery Pipeline ───────────────────────────
export async function discoverEnrichedLeads(params: {
  query: string;
  location: string;
  targetRoles: string;
  icpSummary: Record<string, any>;
}): Promise<{ leads: EnrichedLeadCandidate[]; mode: string }> {
  const status = getEnrichmentStatus();
  const aiConfig = await getActiveAISettingsForChannel(null);
  if (!aiConfig?.apiKey) {
    throw new Error("AI service is not configured yet.");
  }

  const targetRoles =
    params.targetRoles.trim() ||
    "Founder, CEO, Managing Director, Director, HR Manager, Head of HR";
  const location = params.location.trim() || "Lagos, Nigeria";
  const coreQuery =
    params.query.trim() ||
    (Array.isArray(params.icpSummary?.targetIndustries) && params.icpSummary.targetIndustries[0]) ||
    "B2B companies";

  // Stage 1: If Firecrawl Cloud or SearXNG is configured, run real web + public LinkedIn searches
  if (status.mode !== "ai_only") {
    const roleTerms = targetRoles
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean)
      .slice(0, 4)
      .map((r) => `"${r}"`)
      .join(" OR ");

    const [companyHits, linkedinHits] = await Promise.all([
      searchWebLeads(`${coreQuery} ${location} contact email phone whatsapp`, 6),
      searchWebLeads(`site:linkedin.com/in (${roleTerms}) "${coreQuery}" "${location}"`, 5),
    ]);

    const allHits = [...companyHits, ...linkedinHits];
    if (allHits.length > 0) {
      const enrichedEvidence = allHits.slice(0, 10).map((hit, idx) => {
        const textBlob = `${hit.title}\n${hit.description}\n${(hit.markdown || "").slice(0, 2800)}`;
        const emails = extractPublicEmails(textBlob);
        const phones = extractPublicPhones(textBlob);
        const linkedInLinks = extractLinkedInUrls(`${hit.url}\n${textBlob}`);
        const avatar = pickSafeAvatarUrl(hit.url, hit.metadata);
        return {
          idx: idx + 1,
          url: hit.url,
          title: hit.title,
          description: hit.description.slice(0, 400),
          foundEmails: emails,
          foundPhones: phones,
          foundLinkedIn: linkedInLinks,
          avatarUrl: avatar,
          excerpt: (hit.markdown || "").slice(0, 1200),
        };
      });

      const raw = await generateAICompletion(
        aiConfig,
        [
          {
            role: "system",
            content: `You are a B2B lead enrichment engine. Extract real companies and top decision-makers (${targetRoles}) STRICTLY from the search & scraped evidence below.
CRITICAL RULES:
- NEVER invent, guess, or fabricate phone numbers or email addresses.
- ONLY copy phone numbers that appear in "foundPhones" or "excerpt". Leave "" if not found.
- ONLY copy email addresses that appear in "foundEmails" or "excerpt". Leave "" if not found.
- Prefer Founder, CEO, Managing Director, Director, HR Manager, or Head of HR contacts when present.
- Preserve exact LinkedIn URLs, source URLs, and avatar URLs from the evidence.
Return ONLY valid JSON:
{
  "leads": [
    {
      "company_name": "Company Name",
      "contact_name": "Full Name if found in evidence else empty",
      "role_title": "Founder / Director / HR / CEO etc.",
      "industry": "Industry",
      "location": "City, Country",
      "phone": "Exact phone from evidence or empty",
      "email": "Exact email from evidence or empty",
      "website": "Company website URL",
      "linkedin_url": "LinkedIn URL if found else empty",
      "avatar_url": "avatarUrl from evidence or empty",
      "source_url": "Source URL",
      "score": "hot",
      "notes": "Why they match the ICP + summary of public contact info found"
    }
  ]
}`,
          },
          {
            role: "user",
            content: `ICP: ${JSON.stringify(params.icpSummary)}
Target Query: ${coreQuery}
Location: ${location}
Target Decision-Makers: ${targetRoles}

Web & Public LinkedIn Evidence:
${JSON.stringify(enrichedEvidence, null, 2)}`,
          },
        ],
        { jsonMode: true, timeoutMs: 45_000 }
      );

      const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
      const list = Array.isArray(parsed?.leads) ? parsed.leads.slice(0, 8) : [];

      const candidates: EnrichedLeadCandidate[] = [];
      for (const l of list) {
        if (!l?.company_name) continue;
        const email = String(l.email || "").trim().toLowerCase();
        const emailVerified = email ? await verifyEmailDomain(email) : false;
        const sourceUrl = String(l.source_url || l.website || "").trim();
        const website = String(l.website || (!/linkedin\.com/i.test(sourceUrl) ? sourceUrl : "")).trim();
        candidates.push({
          company_name: String(l.company_name).trim(),
          contact_name: String(l.contact_name || "").trim(),
          role_title: String(l.role_title || "").trim(),
          industry: String(l.industry || "").trim(),
          location: String(l.location || location).trim(),
          phone: String(l.phone || "").trim(),
          email,
          email_verified: emailVerified,
          website,
          linkedin_url: String(l.linkedin_url || "").trim(),
          avatar_url: String(l.avatar_url || pickSafeAvatarUrl(website)).trim(),
          source_url: sourceUrl,
          score: ["hot", "warm", "cold"].includes(l.score) ? l.score : "warm",
          notes: String(l.notes || "").trim(),
          source: status.mode === "firecrawl" ? "firecrawl_web" : "searxng_web",
          enrichment_data: {
            enrichedAt: new Date().toISOString(),
            provider: status.mode,
            targetRoles,
          },
        });
      }

      if (candidates.length > 0) {
        return { leads: candidates, mode: status.mode };
      }
    }
  }

  // Fallback: AI ICP profile suggestions (honestly leaves phone/email empty until web enrichment runs)
  const raw = await generateAICompletion(
    aiConfig,
    [
      {
        role: "system",
        content: `You are a B2B sales research assistant. Based on the user's ICP and target decision-makers (${targetRoles}), return ONLY valid JSON listing 5 target buyer profiles. Do NOT invent real phone numbers or emails (leave phone and email empty).
{
  "leads": [
    {
      "company_name": "Target Company Profile Name",
      "contact_name": "",
      "role_title": "Founder / Managing Director / HR Manager / etc.",
      "industry": "Industry",
      "location": "City, Country",
      "score": "hot",
      "notes": "Why this buyer profile is a strong match and what to search on LinkedIn/Google to get their verified contact"
    }
  ]
}`,
      },
      {
        role: "user",
        content: `ICP: ${JSON.stringify(params.icpSummary)}\nTarget Query: ${coreQuery}\nLocation: ${location}\nTarget Decision-Makers: ${targetRoles}`,
      },
    ],
    { jsonMode: true, timeoutMs: 40_000 }
  );

  const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
  const suggested = Array.isArray(parsed?.leads) ? parsed.leads.slice(0, 8) : [];

  return {
    mode: "ai_only",
    leads: suggested
      .filter((l: any) => l?.company_name)
      .map((l: any) => ({
        company_name: String(l.company_name).trim(),
        contact_name: String(l.contact_name || "").trim(),
        role_title: String(l.role_title || "").trim(),
        industry: String(l.industry || "").trim(),
        location: String(l.location || location).trim(),
        phone: "",
        email: "",
        email_verified: false,
        website: "",
        linkedin_url: "",
        avatar_url: "",
        source_url: "",
        score: ["hot", "warm", "cold"].includes(l.score) ? l.score : "warm",
        notes: String(l.notes || "").trim(),
        source: "ai_discovery",
      })),
  };
}

// ─── Single-Lead Deep Enrichment (Website + Public LinkedIn + Email MX) ─────
export async function enrichSingleLead(lead: {
  company_name: string;
  contact_name?: string;
  role_title?: string;
  location?: string;
  website?: string;
  phone?: string;
  email?: string;
  linkedin_url?: string;
  avatar_url?: string;
  source_url?: string;
}): Promise<Partial<EnrichedLeadCandidate> & { enrichment_data: Record<string, any> }> {
  const status = getEnrichmentStatus();
  const foundEmails = new Set<string>();
  const foundPhones = new Set<string>();
  const foundLinkedIn = new Set<string>();
  let website = (lead.website || "").trim();
  let avatarUrl = (lead.avatar_url || "").trim();
  let sourceUrl = (lead.source_url || "").trim();
  let evidenceText = "";

  // 1. Scrape existing website directly if provided
  if (website) {
    const scraped = await scrapePageWithFirecrawl(website);
    if (scraped) {
      evidenceText += `\n[Homepage ${website}]\n${scraped.markdown.slice(0, 4500)}`;
      extractPublicEmails(scraped.markdown).forEach((e) => foundEmails.add(e));
      extractPublicPhones(scraped.markdown).forEach((p) => foundPhones.add(p));
      extractLinkedInUrls(scraped.markdown).forEach((l) => foundLinkedIn.add(l));
      if (!avatarUrl) avatarUrl = pickSafeAvatarUrl(website, scraped.metadata);
      sourceUrl = sourceUrl || website;

      // Also check common /contact and /about pages if phone or email is still missing
      if (foundEmails.size === 0 || foundPhones.size === 0) {
        const origin = website.startsWith("http") ? new URL(website).origin : `https://${website}`;
        const contactRes = await scrapePageWithFirecrawl(`${origin}/contact`);
        if (contactRes) {
          evidenceText += `\n[Contact Page]\n${contactRes.markdown.slice(0, 3000)}`;
          extractPublicEmails(contactRes.markdown).forEach((e) => foundEmails.add(e));
          extractPublicPhones(contactRes.markdown).forEach((p) => foundPhones.add(p));
          extractLinkedInUrls(contactRes.markdown).forEach((l) => foundLinkedIn.add(l));
        }
      }
    }
  }

  // 2. Search web & public LinkedIn for decision-makers (Founder, Director, HR, CEO)
  if (status.mode !== "ai_only") {
    const loc = lead.location || "";
    const roleHint = lead.role_title || '"Founder" OR "Director" OR "HR" OR "CEO"';
    const [webHits, liHits] = await Promise.all([
      searchWebLeads(`"${lead.company_name}" ${loc} contact email phone whatsapp`, 4),
      searchWebLeads(`site:linkedin.com/in "${lead.company_name}" (${roleHint})`, 4),
    ]);

    for (const hit of [...webHits, ...liHits]) {
      const chunk = `${hit.title}\n${hit.description}\n${(hit.markdown || "").slice(0, 1800)}`;
      evidenceText += `\n[Search ${hit.url}]\n${chunk.slice(0, 1500)}`;
      extractPublicEmails(chunk).forEach((e) => foundEmails.add(e));
      extractPublicPhones(chunk).forEach((p) => foundPhones.add(p));
      extractLinkedInUrls(`${hit.url}\n${chunk}`).forEach((l) => foundLinkedIn.add(l));
      if (!website && !/linkedin\.com/i.test(hit.url) && !/facebook\.com|instagram\.com|twitter\.com|x\.com/i.test(hit.url)) {
        website = hit.url;
      }
      if (!avatarUrl && hit.metadata) {
        avatarUrl = pickSafeAvatarUrl(hit.url, hit.metadata);
      }
      if (!sourceUrl) sourceUrl = hit.url;
    }
  }

  // 3. Use Gemini to pick the best decision-maker & verified contact from evidence
  let contactName = (lead.contact_name || "").trim();
  let roleTitle = (lead.role_title || "").trim();
  let email = (lead.email || "").trim().toLowerCase();
  let phone = (lead.phone || "").trim();
  let linkedinUrl = (lead.linkedin_url || "").trim();

  if (evidenceText.trim()) {
    try {
      const aiConfig = await getActiveAISettingsForChannel(null);
      if (aiConfig?.apiKey) {
        const raw = await generateAICompletion(
          aiConfig,
          [
            {
              role: "system",
              content: `Extract the top decision-maker (Founder, CEO, Managing Director, Director, or HR Manager) and public contact details strictly from the provided evidence. NEVER invent emails or phone numbers. Return ONLY JSON:
{
  "contact_name": "",
  "role_title": "",
  "email": "",
  "phone": "",
  "linkedin_url": ""
}`,
            },
            {
              role: "user",
              content: `Company: ${lead.company_name}\nExisting emails found: ${Array.from(foundEmails).join(", ")}\nExisting phones found: ${Array.from(foundPhones).join(", ")}\nLinkedIn URLs found: ${Array.from(foundLinkedIn).join(", ")}\n\nEvidence:\n${evidenceText.slice(0, 7000)}`,
            },
          ],
          { jsonMode: true, timeoutMs: 30_000 }
        );
        const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
        if (!contactName && parsed.contact_name) contactName = String(parsed.contact_name).trim();
        if (!roleTitle && parsed.role_title) roleTitle = String(parsed.role_title).trim();
        if (!email && parsed.email && foundEmails.has(String(parsed.email).toLowerCase())) {
          email = String(parsed.email).toLowerCase().trim();
        }
        if (!phone && parsed.phone) {
          const digits = String(parsed.phone).replace(/\D/g, "");
          if (Array.from(foundPhones).some((p) => p.endsWith(digits.slice(-8)))) {
            phone = digits;
          }
        }
        if (!linkedinUrl && parsed.linkedin_url) linkedinUrl = String(parsed.linkedin_url).trim();
      }
    } catch (err: any) {
      console.warn("[LeadEnrich] Gemini merge skipped:", err?.message);
    }
  }

  // Fallback directly to extracted sets
  if (!email && foundEmails.size > 0) email = Array.from(foundEmails)[0];
  if (!phone && foundPhones.size > 0) phone = Array.from(foundPhones)[0];
  if (!linkedinUrl && foundLinkedIn.size > 0) linkedinUrl = Array.from(foundLinkedIn)[0];
  if (!avatarUrl && website) avatarUrl = pickSafeAvatarUrl(website);

  const emailVerified = email ? await verifyEmailDomain(email) : false;

  return {
    contact_name: contactName,
    role_title: roleTitle,
    email,
    email_verified: emailVerified,
    phone,
    website,
    linkedin_url: linkedinUrl,
    avatar_url: avatarUrl,
    source_url: sourceUrl,
    enrichment_data: {
      enrichedAt: new Date().toISOString(),
      provider: status.mode,
      allEmailsFound: Array.from(foundEmails),
      allPhonesFound: Array.from(foundPhones),
      allLinkedInFound: Array.from(foundLinkedIn),
    },
  };
}
