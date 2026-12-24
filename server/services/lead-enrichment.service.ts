import dns from "dns/promises";
import * as cheerio from "cheerio";
import {
  generateAICompletion,
  getActiveAISettingsForChannel,
  getOrderedGeminiKeysForAttempt,
  markGeminiKeyFailure,
  markGeminiKeySuccess,
} from "./ai.service";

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
  sourceEngine?: string;
}

interface DeepCrawlResult {
  website: string;
  emails: string[];
  phones: string[];
  linkedinUrls: string[];
  avatarUrl: string;
  companyName?: string;
  decisionMakers: Array<{ name: string; role: string }>;
  textSnippet: string;
  pagesCrawled: number;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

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

export function getGoogleMapsApiKeys(): string[] {
  const keys: string[] = [];
  const push = (val?: string | null) => {
    if (!val) return;
    for (const part of String(val).split(/[,;\n]+/)) {
      const k = part.trim();
      if (k && !keys.includes(k)) keys.push(k);
    }
  };
  push(process.env.GOOGLE_MAPS_API_KEYS);
  push(process.env.GOOGLE_MAPS_API_KEY);
  push(process.env.GOOGLE_PLACES_API_KEY);
  return keys;
}

export function getSerperApiKeys(): string[] {
  const keys: string[] = [];
  const push = (val?: string | null) => {
    if (!val) return;
    for (const part of String(val).split(/[,;\n]+/)) {
      const k = part.trim();
      if (k && !keys.includes(k)) keys.push(k);
    }
  };
  push(process.env.SERPER_API_KEYS);
  push(process.env.SERPER_API_KEY);
  return keys;
}

export function getEnrichmentStatus() {
  const fcKeys = getFirecrawlApiKeys();
  const gmKeys = getGoogleMapsApiKeys();
  const serperKeys = getSerperApiKeys();
  const searxngUrl = (process.env.SEARXNG_URL || "").trim();
  return {
    googleMapsConfigured: gmKeys.length > 0 || serperKeys.length > 0,
    googlePlacesConfigured: gmKeys.length > 0,
    serperConfigured: serperKeys.length > 0,
    firecrawlConfigured: fcKeys.length > 0,
    firecrawlKeyCount: fcKeys.length,
    firecrawlBaseUrl: getFirecrawlBaseUrl(),
    searxngConfigured: Boolean(searxngUrl),
    freeDirectoryEnabled: true,
    deepCrawlerEnabled: true,
    mode:
      gmKeys.length > 0 || serperKeys.length > 0
        ? "google_maps"
        : fcKeys.length > 0
        ? "firecrawl"
        : searxngUrl
        ? "searxng"
        : "openstreetmap_fallback",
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

async function firecrawlFetch(path: string, body: Record<string, any>, timeoutMs = 22_000): Promise<any> {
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
      lastError = err?.name === "AbortError" ? "Firecrawl timed out" : err?.message || lastError;
      fcCooldowns.set(key, Date.now() + 60_000);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(lastError);
}

// ─── Extractors (Emails, Mobile/WhatsApp, LinkedIn, Avatars, JSON-LD) ──────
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
  "duckduckgo.com",
  "openstreetmap.org",
];

const GENERIC_EMAIL_PREFIXES = new Set([
  "info",
  "hello",
  "contact",
  "support",
  "sales",
  "admin",
  "office",
  "enquiries",
  "enquiry",
  "help",
  "customercare",
  "noreply",
  "no-reply",
]);

export function rankEmails(emails: string[]): string[] {
  return [...emails].sort((a, b) => {
    const pa = a.split("@")[0].toLowerCase();
    const pb = b.split("@")[0].toLowerCase();
    const aExec = /^(hr|people|careers|founder|ceo|md|director)/.test(pa) ? 0 : GENERIC_EMAIL_PREFIXES.has(pa) ? 2 : 1;
    const bExec = /^(hr|people|careers|founder|ceo|md|director)/.test(pb) ? 0 : GENERIC_EMAIL_PREFIXES.has(pb) ? 2 : 1;
    return aExec - bExec;
  });
}

const VALID_TWO_PLUS_TLD = /^[a-z]{2,8}$/;
const KNOWN_LONGER_TLDS = new Set([
  "agency", "associates", "builders", "business", "capital", "careers", "center",
  "charity", "clinic", "cloud", "club", "coffee", "college", "company", "consulting",
  "dental", "design", "digital", "direct", "doctors", "education", "email", "energy",
  "engineer", "estate", "events", "expert", "finance", "financial", "fitness",
  "foundation", "global", "group", "health", "healthcare", "holdings", "hospital",
  "hotels", "houses", "industries", "institute", "insurance", "international",
  "investments", "kitchen", "legal", "limited", "logistics", "management",
  "marketing", "media", "medical", "network", "online", "partners", "pharmacy",
  "properties", "property", "realty", "rentals", "repair", "restaurant", "school",
  "schools", "security", "services", "shopping", "software", "solutions", "store",
  "studio", "supplies", "support", "systems", "technology", "training", "travel",
  "ventures", "works",
]);

export function extractPublicEmails(text: string): string[] {
  if (!text) return [];
  let decoded = text;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {}
  decoded = decoded
    .replace(/%20/gi, " ")
    .replace(/\[at\]|\(at\)/gi, "@")
    .replace(/\[dot\]|\(dot\)/gi, ".");
  const matches = decoded.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,14}/g) || [];
  const out: string[] = [];
  for (const raw of matches) {
    const email = raw
      .toLowerCase()
      .trim()
      .replace(/^20(?=[a-z])/, "")
      .replace(/^[.,;:)>\]'"\s]+|[.,;:)>\]'"\s]+$/g, "");
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js|ico|woff|woff2)$/i.test(email)) continue;
    if (/^(noreply|no-reply|donotreply|mailer-daemon)@/i.test(email)) continue;
    const domain = email.split("@")[1] || "";
    const parts = domain.split(".");
    const tld = parts[parts.length - 1] || "";
    if (!VALID_TWO_PLUS_TLD.test(tld) && !KNOWN_LONGER_TLDS.has(tld)) continue;
    // Reject obvious HTML-glued endings like ".comappointme" or ".ngtop"
    if (tld.length > 3 && !KNOWN_LONGER_TLDS.has(tld) && /^(com|net|org|ng|uk|io|co)/.test(tld)) continue;
    if (!domain || IGNORED_EMAIL_DOMAINS.some((d) => domain.endsWith(d))) continue;
    if (!out.includes(email)) out.push(email);
  }
  return rankEmails(out).slice(0, 15);
}

export function extractPublicPhones(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  const pushClean = (raw: string) => {
    let digits = raw.replace(/\D/g, "");
    // Normalize "+234 (0) 803..." -> "234803..."
    if (/^2340[789][01]\d{8}$/.test(digits)) {
      digits = `234${digits.slice(4)}`;
    }
    if (digits.length < 10 || digits.length > 15) return;
    if (/^20\d{2}(0[1-9]|1[0-2])/.test(digits)) return;
    if (/^(.)\1{7,}$/.test(digits)) return;
    let normalized = digits;
    if (normalized.length === 11 && /^0[789][01]\d{8}$/.test(normalized)) {
      normalized = `234${normalized.slice(1)}`;
    }
    if (!out.includes(normalized)) out.push(normalized);
  };

  // Priority 1: WhatsApp links
  const waLinks = text.match(/(?:wa\.me\/|api\.whatsapp\.com\/send\?[^\s)"']*phone=)\+?[\d\s()-]{10,18}/gi) || [];
  for (const m of waLinks) pushClean(m.replace(/.*?(?:wa\.me\/|phone=)/i, ""));

  // Priority 2: tel: links
  const telLinks = text.match(/tel:\+?[\d\s()-]{10,20}/gi) || [];
  for (const m of telLinks) pushClean(m.replace(/^tel:/i, ""));

  // Priority 3: International + local mobile numbers
  const intlMatches = text.match(/(?:\+|00)\d{1,3}[\s.-]?(?:\(?\d{2,4}\)?[\s.-]?)\d{3,4}[\s.-]?\d{3,4}/g) || [];
  for (const m of intlMatches) pushClean(m);

  const ngLocal = text.match(/\b0[789][01]\d[\s.-]?\d{3}[\s.-]?\d{4}\b/g) || [];
  for (const m of ngLocal) pushClean(m);

  return out.slice(0, 10);
}

export function extractLinkedInUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|company)\/[a-zA-Z0-9_%-]+\/?/gi) || [];
  const unique: string[] = [];
  for (const m of matches) {
    const clean = m.split("?")[0].replace(/\/+$/, "");
    if (!unique.includes(clean)) unique.push(clean);
  }
  return unique.slice(0, 8);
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
  if (domain && !domain.includes("linkedin.com") && !domain.includes("facebook.com") && !domain.includes("duckduckgo.com")) {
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

// ─── Free Direct HTML + Cheerio Multi-Page Crawler (Zero API Keys Required) ──
async function fetchHtmlRaw(url: string, timeoutMs = 8000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("html") && !ct.includes("text") && !ct.includes("json")) return null;
    return (await res.text()).slice(0, 250_000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseHtmlContactSignals(html: string, baseUrl: string) {
  const $ = cheerio.load(html);
  const emails = new Set<string>();
  const phones = new Set<string>();
  const linkedins = new Set<string>();
  const decisionMakers: Array<{ name: string; role: string }> = [];
  const candidateSubpages = new Set<string>();

  const ogImage =
    $('meta[property="og:image"]').attr("content") ||
    $('meta[name="twitter:image"]').attr("content") ||
    "";
  const siteTitle = $("title").first().text().trim();

  // Extract explicit links: mailto:, tel:, wa.me, linkedin, and internal contact/about/team pages
  $("a[href]").each((_, el) => {
    const href = String($(el).attr("href") || "").trim();
    if (!href) return;
    if (href.toLowerCase().startsWith("mailto:")) {
      extractPublicEmails(href.slice(7)).forEach((e) => emails.add(e));
    } else if (href.toLowerCase().startsWith("tel:")) {
      extractPublicPhones(href).forEach((p) => phones.add(p));
    } else if (/wa\.me\/|api\.whatsapp\.com/i.test(href)) {
      extractPublicPhones(href).forEach((p) => phones.add(p));
    } else if (/linkedin\.com\/(?:in|company)\//i.test(href)) {
      extractLinkedInUrls(href).forEach((l) => linkedins.add(l));
    } else if (/\/(contact|contact-us|about|about-us|team|leadership|our-team|management|people)\b/i.test(href)) {
      try {
        const resolved = new URL(href, baseUrl).toString();
        if (getDomainFromUrl(resolved) === getDomainFromUrl(baseUrl)) {
          candidateSubpages.add(resolved.split("#")[0]);
        }
      } catch {}
    }
  });

  // Parse JSON-LD structured data (Organization / LocalBusiness / Person)
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const json = JSON.parse($(el).text());
      const items = Array.isArray(json) ? json : json?.["@graph"] ? json["@graph"] : [json];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        if (item.email) extractPublicEmails(String(item.email)).forEach((e) => emails.add(e));
        if (item.telephone) extractPublicPhones(String(item.telephone)).forEach((p) => phones.add(p));
        if (Array.isArray(item.sameAs)) {
          item.sameAs.forEach((s: any) => extractLinkedInUrls(String(s)).forEach((l) => linkedins.add(l)));
        }
        if (item.founder) {
          const founders = Array.isArray(item.founder) ? item.founder : [item.founder];
          for (const f of founders) {
            if (f?.name) decisionMakers.push({ name: String(f.name).trim(), role: "Founder" });
          }
        }
        if (item["@type"] === "Person" && item.name) {
          decisionMakers.push({
            name: String(item.name).trim(),
            role: String(item.jobTitle || "Leadership").trim(),
          });
        }
      }
    } catch {}
  });

  // Add whitespace delimiters between elements so adjacent DOM text never glues onto emails/phones
  $("script, style, noscript").remove();
  $("br, p, div, li, td, th, h1, h2, h3, h4, h5, h6, span, a, strong, em").after(" ");
  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  extractPublicEmails(bodyText).forEach((e) => emails.add(e));
  extractPublicPhones(bodyText).forEach((p) => phones.add(p));

  return {
    emails: Array.from(emails),
    phones: Array.from(phones),
    linkedins: Array.from(linkedins),
    ogImage: ogImage ? new URL(ogImage, baseUrl).toString() : "",
    siteTitle,
    decisionMakers,
    candidateSubpages: Array.from(candidateSubpages),
    bodyText: bodyText.slice(0, 4000),
  };
}

export async function crawlCompanySiteDeep(rawUrl: string): Promise<DeepCrawlResult | null> {
  if (!rawUrl || /linkedin\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|youtube\.com/i.test(rawUrl)) {
    return null;
  }
  const normalized = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
  let origin = "";
  try {
    origin = new URL(normalized).origin;
  } catch {
    return null;
  }

  const emailSet = new Set<string>();
  const phoneSet = new Set<string>();
  const liSet = new Set<string>();
  const decisionMakers: Array<{ name: string; role: string }> = [];
  let avatarUrl = "";
  let companyName = "";
  let textSnippet = "";
  let pagesCrawled = 0;

  // Step 1: Fetch homepage (Firecrawl if configured, fallback to direct fetch, including www. fallback)
  let homeHtml = await fetchHtmlRaw(normalized, 8000);
  if (!homeHtml) {
    try {
      const parsedUrl = new URL(normalized);
      if (!parsedUrl.hostname.startsWith("www.")) {
        const wwwUrl = `${parsedUrl.protocol}//www.${parsedUrl.hostname}${parsedUrl.pathname}`;
        homeHtml = await fetchHtmlRaw(wwwUrl, 8000);
      }
    } catch {}
  }
  const subpagesToCheck = new Set<string>([
    `${origin}/contact`,
    `${origin}/contact-us`,
    `${origin}/about`,
    `${origin}/team`,
    `${origin}/leadership`,
  ]);

  if (homeHtml) {
    pagesCrawled++;
    const parsed = parseHtmlContactSignals(homeHtml, normalized);
    parsed.emails.forEach((e) => emailSet.add(e));
    parsed.phones.forEach((p) => phoneSet.add(p));
    parsed.linkedins.forEach((l) => liSet.add(l));
    decisionMakers.push(...parsed.decisionMakers);
    if (parsed.ogImage && /^https?:\/\//i.test(parsed.ogImage)) avatarUrl = parsed.ogImage;
    if (parsed.siteTitle) companyName = parsed.siteTitle.split(/[|\-–—]/)[0].trim();
    textSnippet += parsed.bodyText.slice(0, 2200);
    parsed.candidateSubpages.slice(0, 5).forEach((s) => subpagesToCheck.add(s));
  } else if (getFirecrawlApiKeys().length > 0) {
    const fc = await scrapePageWithFirecrawl(normalized);
    if (fc) {
      pagesCrawled++;
      extractPublicEmails(fc.markdown).forEach((e) => emailSet.add(e));
      extractPublicPhones(fc.markdown).forEach((p) => phoneSet.add(p));
      extractLinkedInUrls(fc.markdown).forEach((l) => liSet.add(l));
      avatarUrl = pickSafeAvatarUrl(normalized, fc.metadata);
      textSnippet += fc.markdown.slice(0, 2500);
    }
  }

  // Step 2: Crawl contact/about/team pages in parallel if we still want richer contact/people data
  const targets = Array.from(subpagesToCheck).filter((u) => u !== normalized).slice(0, 4);
  if (targets.length > 0) {
    const results = await Promise.allSettled(targets.map((u) => fetchHtmlRaw(u, 6500)));
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r.status !== "fulfilled" || !r.value) continue;
      pagesCrawled++;
      const parsed = parseHtmlContactSignals(r.value, targets[i]);
      parsed.emails.forEach((e) => emailSet.add(e));
      parsed.phones.forEach((p) => phoneSet.add(p));
      parsed.linkedins.forEach((l) => liSet.add(l));
      decisionMakers.push(...parsed.decisionMakers);
      if (!avatarUrl && parsed.ogImage && /^https?:\/\//i.test(parsed.ogImage)) avatarUrl = parsed.ogImage;
      textSnippet += `\n[${targets[i]}]\n${parsed.bodyText.slice(0, 1500)}`;
    }
  }

  if (pagesCrawled === 0) return null;
  if (!avatarUrl) avatarUrl = pickSafeAvatarUrl(normalized);

  return {
    website: normalized,
    emails: rankEmails(Array.from(emailSet)),
    phones: Array.from(phoneSet),
    linkedinUrls: Array.from(liSet),
    avatarUrl,
    companyName,
    decisionMakers,
    textSnippet: textSnippet.slice(0, 5000),
    pagesCrawled,
  };
}

function inferSerperGl(text = ""): string {
  const s = String(text || "").toLowerCase();
  if (/nigeria|lagos|abuja|port harcourt|ibadan|kano|enugu|benin|kaduna|lekki|ikeja|ikoyi|victoria island/.test(s)) return "ng";
  if (/ghana|accra|kumasi/.test(s)) return "gh";
  if (/kenya|nairobi|mombasa/.test(s)) return "ke";
  if (/south africa|johannesburg|cape town|durban|pretoria/.test(s)) return "za";
  if (/united kingdom|\buk\b|london|manchester|birmingham/.test(s)) return "gb";
  if (/united states|\busa\b|new york|california|texas|miami|chicago|atlanta/.test(s)) return "us";
  if (/canada|toronto|vancouver|montreal/.test(s)) return "ca";
  if (/dubai|\buae\b|abu dhabi/.test(s)) return "ae";
  if (/india|mumbai|delhi|bangalore|bengaluru|hyderabad/.test(s)) return "in";
  if (/germany|berlin|munich/.test(s)) return "de";
  if (/france|paris/.test(s)) return "fr";
  if (/australia|sydney|melbourne/.test(s)) return "au";
  return "";
}

async function fetchSerperNewsSignals(companyName: string, location = ""): Promise<string[]> {
  const q = `${companyName} ${location}`.trim();
  if (!q) return [];
  const gl = inferSerperGl(`${companyName} ${location}`);
  for (const serperKey of getSerperApiKeys()) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8_000);
      const res = await fetch("https://google.serper.dev/news", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": serperKey,
        },
        body: JSON.stringify({ q, num: 3, hl: "en", ...(gl ? { gl } : {}) }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));
      if (!res.ok) continue;
      const json: any = await res.json();
      const items: any[] = Array.isArray(json?.news) ? json.news : [];
      return items
        .slice(0, 3)
        .map((n) => {
          const title = String(n.title || "").trim();
          const date = String(n.date || "").trim();
          return title ? (date ? `${title} (${date})` : title) : "";
        })
        .filter(Boolean);
    } catch {}
  }
  return [];
}

async function fetchSerperCompanyLogo(companyName: string, location = ""): Promise<string> {
  const q = `${companyName} ${location} logo`.trim();
  if (!q) return "";
  const gl = inferSerperGl(`${companyName} ${location}`);
  for (const serperKey of getSerperApiKeys()) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7_000);
      const res = await fetch("https://google.serper.dev/images", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": serperKey,
        },
        body: JSON.stringify({ q, num: 3, hl: "en", ...(gl ? { gl } : {}) }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));
      if (!res.ok) continue;
      const json: any = await res.json();
      const imgs: any[] = Array.isArray(json?.images) ? json.images : [];
      const first = imgs.find((i) => /^https?:\/\//i.test(String(i?.imageUrl || "")));
      if (first?.imageUrl) return String(first.imageUrl);
    } catch {}
  }
  return "";
}

// ─── Real Google Maps Business Discovery (Places API New/Legacy + Serper Maps) ─
export async function searchGoogleMapsBusinesses(
  query: string,
  location: string,
  limit = 10,
  page = 1
): Promise<{ leads: EnrichedLeadCandidate[]; provider: string | null }> {
  const textQuery = `${query} in ${location}`.trim();

  // 1. Official Google Places API (GOOGLE_MAPS_API_KEY / GOOGLE_PLACES_API_KEY)
  for (const apiKey of getGoogleMapsApiKeys()) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask":
            "places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.googleMapsUri,places.primaryTypeDisplayName,places.rating,places.userRatingCount",
        },
        body: JSON.stringify({
          textQuery,
          maxResultCount: Math.min(20, Math.max(5, limit)),
          languageCode: "en",
        }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const json: any = await res.json();
        const places: any[] = Array.isArray(json?.places) ? json.places : [];
        if (places.length > 0) {
          const out: EnrichedLeadCandidate[] = places.slice(0, limit).map((p) => {
            const name = String(p.displayName?.text || "").trim();
            const phone = extractPublicPhones(
              String(p.internationalPhoneNumber || p.nationalPhoneNumber || "")
            )[0] || "";
            const website = String(p.websiteUri || "").trim();
            const address = String(p.formattedAddress || location).trim();
            const ratingNote =
              p.rating ? `Rated ${p.rating}★ (${p.userRatingCount || 0} reviews)` : "Verified Business";
            return {
              company_name: name,
              contact_name: "",
              role_title: "Founder / Director / Management",
              industry: String(p.primaryTypeDisplayName?.text || query).trim(),
              location: address,
              phone,
              email: "",
              email_verified: false,
              website,
              linkedin_url: "",
              avatar_url: website ? pickSafeAvatarUrl(website) : "",
              source_url: website || "",
              score: phone ? "hot" : "warm",
              notes: `${ratingNote} • ${address}`,
              source: "conecta_ai",
            };
          }).filter((l) => Boolean(l.company_name));
          if (out.length > 0) return { leads: out, provider: "google_maps" };
        }
      } else {
        // Legacy Google Places Text Search + Details fallback if New Places API isn't enabled yet
        const legCtrl = new AbortController();
        const legTimer = setTimeout(() => legCtrl.abort(), 12_000);
        const legRes = await fetch(
          `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(textQuery)}&key=${encodeURIComponent(apiKey)}`,
          { signal: legCtrl.signal }
        ).finally(() => clearTimeout(legTimer));
        if (legRes.ok) {
          const legJson: any = await legRes.json();
          const results: any[] = Array.isArray(legJson?.results) ? legJson.results.slice(0, limit) : [];
          if (results.length > 0) {
            const detailed = await Promise.allSettled(
              results.map(async (r) => {
                const detRes = await fetch(
                  `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(r.place_id)}&fields=name,formatted_address,formatted_phone_number,international_phone_number,website,url,rating,user_ratings_total&key=${encodeURIComponent(apiKey)}`
                );
                const detJson: any = detRes.ok ? await detRes.json() : {};
                return { base: r, detail: detJson?.result || {} };
              })
            );
            const out: EnrichedLeadCandidate[] = [];
            for (const item of detailed) {
              if (item.status !== "fulfilled") continue;
              const { base, detail } = item.value;
              const name = String(detail.name || base.name || "").trim();
              if (!name) continue;
              const phone = extractPublicPhones(
                String(detail.international_phone_number || detail.formatted_phone_number || "")
              )[0] || "";
              const website = String(detail.website || "").trim();
              const address = String(detail.formatted_address || base.formatted_address || location).trim();
              out.push({
                company_name: name,
                contact_name: "",
                role_title: "Founder / Director / Management",
                industry: query,
                location: address,
                phone,
                email: "",
                email_verified: false,
                website,
                linkedin_url: "",
                avatar_url: website ? pickSafeAvatarUrl(website) : "",
                source_url: website || "",
                score: phone ? "hot" : "warm",
                notes: `${detail.rating ? `Rated ${detail.rating}★` : "Verified Business"} • ${address}`,
                source: "conecta_ai",
              });
            }
            if (out.length > 0) return { leads: out, provider: "google_maps" };
          }
        }
      }
    } catch (err: any) {
      console.warn("[LeadEnrich] Google Places attempt failed:", err?.message);
    }
  }

  // 2. Serper.dev Google Maps API (SERPER_API_KEY)
  const mapsGl = inferSerperGl(`${query} ${location}`);
  for (const serperKey of getSerperApiKeys()) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const res = await fetch("https://google.serper.dev/maps", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": serperKey,
        },
        body: JSON.stringify({
          q: textQuery,
          page: Math.max(1, page),
          hl: "en",
          ...(mapsGl ? { gl: mapsGl } : {}),
        }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const json: any = await res.json();
        const places: any[] = Array.isArray(json?.places) ? json.places : [];
        if (places.length > 0) {
          const out: EnrichedLeadCandidate[] = places
            .slice(0, limit)
            .map((p) => {
              const name = String(p.title || "").trim();
              const phone = extractPublicPhones(String(p.phoneNumber || ""))[0] || "";
              const website = String(p.website || "").trim();
              const address = String(p.address || location).trim();
              return {
                company_name: name,
                contact_name: "",
                role_title: "Founder / Director / Management",
                industry: String(p.type || p.category || query).trim(),
                location: address,
                phone,
                email: "",
                email_verified: false,
                website,
                linkedin_url: "",
                avatar_url: website ? pickSafeAvatarUrl(website) : "",
                source_url: website || "",
                score: phone ? "hot" : "warm",
                notes: `${p.rating ? `Rated ${p.rating}★ (${p.ratingCount || 0} reviews)` : "Verified Business"} • ${address}`,
                source: "conecta_ai",
                enrichment_data: {
                  mapsDetails: {
                    cid: p.cid || null,
                    rating: p.rating ?? null,
                    ratingCount: p.ratingCount ?? null,
                    priceLevel: p.priceLevel || null,
                    openingHours: p.openingHours || null,
                    latitude: p.latitude ?? null,
                    longitude: p.longitude ?? null,
                  },
                },
              };
            })
            .filter((l) => Boolean(l.company_name));
          if (out.length > 0) return { leads: out, provider: "google_maps_serper" };
        }
      }
    } catch (err: any) {
      console.warn("[LeadEnrich] Serper Google Maps attempt failed:", err?.message);
    }
  }

  return { leads: [], provider: null };
}

// ─── Free OpenStreetMap Business Directory Discovery (Nominatim + Overpass) ─
const OSM_CATEGORY_MAP: Array<{ keywords: RegExp; tags: string[]; label: string }> = [
  { keywords: /hotel|hospitality|resort|guest|lodge/i, tags: ['tourism~"hotel|guest_house|resort"'], label: "Hospitality" },
  { keywords: /school|academy|college|university|educat/i, tags: ['amenity~"school|college|university"'], label: "Education" },
  { keywords: /clinic|hospital|medical|health|dental|doctor/i, tags: ['amenity~"hospital|clinic|doctors|dentist"'], label: "Healthcare" },
  { keywords: /pharmac|chemist|med/i, tags: ['amenity="pharmacy"'], label: "Pharmacy" },
  { keywords: /restaurant|food|cafe|cater|bakery|eatery/i, tags: ['amenity~"restaurant|cafe|fast_food"'], label: "Food & Beverage" },
  { keywords: /real estate|property|housing|developer|realtor/i, tags: ['office~"estate_agent|property_management|construction"'], label: "Real Estate" },
  { keywords: /fintech|bank|finance|insurance|microfinance|accounting/i, tags: ['amenity="bank"', 'office~"financial|insurance|accountant"'], label: "Finance" },
  { keywords: /tech|software|it|saas|startup|digital|marketing|agency|consult/i, tags: ['office~"it|company|consulting|advertising|telecommunication"'], label: "Technology & Services" },
  { keywords: /logistics|transport|shipping|courier|cargo|delivery/i, tags: ['office~"logistics|transport|courier"'], label: "Logistics" },
  { keywords: /solar|energy|power|engineer|manufactur|industrial/i, tags: ['office~"energy|engineer|company"', 'craft'], label: "Energy & Industrial" },
  { keywords: /supermarket|retail|mall|shop|store|fashion|boutique|ecommerce/i, tags: ['shop~"supermarket|mall|department_store|electronics|clothes"'], label: "Retail" },
  { keywords: /auto|car|motor|garage|mechanic/i, tags: ['shop~"car|car_repair|car_parts"'], label: "Automotive" },
  { keywords: /law|legal|solicitor|attorney/i, tags: ['office="lawyer"'], label: "Legal" },
];

export async function searchOsmBusinesses(query: string, location: string, limit = 10): Promise<EnrichedLeadCandidate[]> {
  try {
    // 1. Geocode location via Nominatim
    const geoCtrl = new AbortController();
    const geoTimer = setTimeout(() => geoCtrl.abort(), 7000);
    const geoUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(location || "Lagos, Nigeria")}`;
    const geoRes = await fetch(geoUrl, {
      headers: { "User-Agent": "ConectaLeadAgent/1.0 (https://conecta-0p54.onrender.com)" },
      signal: geoCtrl.signal,
    }).finally(() => clearTimeout(geoTimer));

    if (!geoRes.ok) return [];
    const geoData: any[] = await geoRes.json();
    const place = geoData?.[0];
    if (!place?.boundingbox) return [];

    // Clamp bounding box slightly around center so Overpass runs fast
    const lat = parseFloat(place.lat);
    const lon = parseFloat(place.lon);
    const delta = 0.22;
    const south = (lat - delta).toFixed(4);
    const north = (lat + delta).toFixed(4);
    const west = (lon - delta).toFixed(4);
    const east = (lon + delta).toFixed(4);
    const bbox = `${south},${west},${north},${east}`;

    const matchedCats = OSM_CATEGORY_MAP.filter((c) => c.keywords.test(query));
    const tagSelectors: string[] = [];
    if (matchedCats.length > 0) {
      for (const cat of matchedCats.slice(0, 2)) {
        for (const t of cat.tags) {
          tagSelectors.push(`nwr[${t}](${bbox});`);
        }
      }
    } else {
      tagSelectors.push(
        `nwr["office"]["phone"](${bbox});`,
        `nwr["office"]["website"](${bbox});`,
        `nwr["shop"]["phone"](${bbox});`,
        `nwr["amenity"~"hotel|school|clinic|hospital|restaurant"]["phone"](${bbox});`
      );
    }

    const overpassQl = `[out:json][timeout:14];(${tagSelectors.join("")});out center 45;`;
    const ovCtrl = new AbortController();
    const ovTimer = setTimeout(() => ovCtrl.abort(), 14_000);
    const ovRes = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "ConectaLeadAgent/1.0",
      },
      body: `data=${encodeURIComponent(overpassQl)}`,
      signal: ovCtrl.signal,
    }).finally(() => clearTimeout(ovTimer));

    if (!ovRes.ok) return [];
    const ovJson: any = await ovRes.json();
    const elements: any[] = Array.isArray(ovJson?.elements) ? ovJson.elements : [];

    // Prefer records that actually have phone, email, or website
    const scored = elements
      .filter((el) => el?.tags?.name)
      .map((el) => {
        const tags = el.tags || {};
        const rawPhone =
          tags["contact:whatsapp"] ||
          tags["contact:mobile"] ||
          tags["phone"] ||
          tags["contact:phone"] ||
          "";
        const rawEmail = tags["email"] || tags["contact:email"] || "";
        const rawWebsite = tags["website"] || tags["contact:website"] || tags["url"] || "";
        const phones = extractPublicPhones(String(rawPhone));
        const emails = extractPublicEmails(String(rawEmail));
        const contactScore = (phones.length > 0 ? 3 : 0) + (emails.length > 0 ? 2 : 0) + (rawWebsite ? 2 : 0);
        return { el, tags, phones, emails, rawWebsite, contactScore };
      })
      .filter((item) => item.contactScore > 0)
      .sort((a, b) => b.contactScore - a.contactScore)
      .slice(0, limit);

    const out: EnrichedLeadCandidate[] = [];
    for (const item of scored) {
      const addr = [item.tags["addr:street"], item.tags["addr:city"] || location].filter(Boolean).join(", ");
      const industry =
        matchedCats[0]?.label ||
        item.tags.office ||
        item.tags.amenity ||
        item.tags.shop ||
        "Business";
      const email = item.emails[0] || "";
      const emailVerified = email ? await verifyEmailDomain(email) : false;
      const website = String(item.rawWebsite || "").trim();
      out.push({
        company_name: String(item.tags.name).trim(),
        contact_name: "",
        role_title: "Director / Management",
        industry: String(industry).replace(/_/g, " "),
        location: addr || location,
        phone: item.phones[0] || "",
        email,
        email_verified: emailVerified,
        website,
        linkedin_url: "",
        avatar_url: website ? pickSafeAvatarUrl(website) : "",
        source_url: website || "",
        score: item.phones[0] ? "hot" : "warm",
        notes: `Verified local business${addr ? ` at ${addr}` : ""}.`,
        source: "conecta_ai",
      });
    }
    return out;
  } catch (err: any) {
    console.warn("[LeadEnrich] OSM business directory query skipped:", err?.message);
    return [];
  }
}

// ─── Free Public Web Search Fallback (DuckDuckGo HTML + Cheerio) ───────────
async function searchDuckDuckGoHtml(query: string, limit = 8): Promise<SearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      method: "GET",
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const html = await res.text();
    if (/captcha|anomaly|robot/i.test(html) && !html.includes("result__a")) {
      return [];
    }

    const $ = cheerio.load(html);
    const hits: SearchHit[] = [];
    $(".result").each((_, el) => {
      if (hits.length >= limit) return;
      const a = $(el).find("a.result__a").first();
      let href = String(a.attr("href") || "").trim();
      if (href.includes("uddg=")) {
        try {
          const parsed = new URL(href.startsWith("//") ? `https:${href}` : href);
          href = parsed.searchParams.get("uddg") || href;
        } catch {}
      }
      if (!href.startsWith("http")) return;
      const title = a.text().trim();
      const description = $(el).find(".result__snippet").first().text().trim();
      hits.push({ url: href, title, description, sourceEngine: "duckduckgo" });
    });
    return hits;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// ─── Unified Search Provider (Serper Google -> Firecrawl -> SearXNG -> DuckDuckGo) ─
export async function searchWebLeads(query: string, limit = 8): Promise<SearchHit[]> {
  const gl = inferSerperGl(query);
  for (const serperKey of getSerperApiKeys()) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      const res = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": serperKey,
        },
        body: JSON.stringify({ q: query, num: limit, hl: "en", ...(gl ? { gl } : {}) }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const json: any = await res.json();
        const combined: SearchHit[] = [];

        // Extract Google Knowledge Graph (often has official website, phone, description)
        const kg = json?.knowledgeGraph;
        if (kg && (kg.website || kg.description || kg.title)) {
          const attrs = kg.attributes && typeof kg.attributes === "object"
            ? Object.entries(kg.attributes).map(([k, v]) => `${k}: ${v}`).join(" | ")
            : "";
          combined.push({
            url: String(kg.website || kg.descriptionLink || ""),
            title: String(kg.title || "Official Profile"),
            description: [kg.type, kg.description, attrs].filter(Boolean).join(" • "),
            sourceEngine: "google_search",
          });
        }

        // Extract local pack places embedded in /search results
        const places: any[] = Array.isArray(json?.places) ? json.places : [];
        for (const p of places.slice(0, 3)) {
          if (!p?.title) continue;
          combined.push({
            url: String(p.website || ""),
            title: String(p.title),
            description: [p.category, p.address, p.phoneNumber].filter(Boolean).join(" • "),
            sourceEngine: "google_search",
          });
        }

        const organic: any[] = Array.isArray(json?.organic) ? json.organic : [];
        for (const r of organic.slice(0, limit)) {
          if (!r?.link) continue;
          combined.push({
            url: String(r.link || ""),
            title: String(r.title || ""),
            description: String(r.snippet || ""),
            sourceEngine: "google_search",
          });
        }

        const filtered = combined.filter((r) => r.url || r.description);
        if (filtered.length > 0) {
          return filtered.slice(0, limit + 2);
        }
      }
    } catch {}
  }

  if (getFirecrawlApiKeys().length > 0) {
    try {
      const json = await firecrawlFetch("/v1/search", {
        query,
        limit,
        scrapeOptions: {
          formats: ["markdown"],
          onlyMainContent: false,
        },
      });
      const data = Array.isArray(json?.data) ? json.data : [];
      if (data.length > 0) {
        return data
          .filter((d: any) => d?.url)
          .map((d: any) => ({
            url: String(d.url),
            title: String(d.title || d.metadata?.title || ""),
            description: String(d.description || d.metadata?.description || ""),
            markdown: typeof d.markdown === "string" ? d.markdown : undefined,
            metadata: d.metadata && typeof d.metadata === "object" ? d.metadata : undefined,
            sourceEngine: "firecrawl",
          }));
      }
    } catch (err: any) {
      console.warn("[LeadEnrich] Firecrawl search failed, using fallback:", err?.message);
    }
  }

  const searxUrl = (process.env.SEARXNG_URL || "").trim().replace(/\/+$/, "");
  if (searxUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const url = `${searxUrl}/search?q=${encodeURIComponent(query)}&format=json&language=en`;
      const res = await fetch(url, { signal: controller.signal });
      if (res.ok) {
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        if (results.length > 0) {
          return results
            .slice(0, limit)
            .map((r: any) => ({
              url: String(r.url || ""),
              title: String(r.title || ""),
              description: String(r.content || ""),
              sourceEngine: "searxng",
            }))
            .filter((r: SearchHit) => r.url);
        }
      }
    } catch {
    } finally {
      clearTimeout(timer);
    }
  }

  return await searchDuckDuckGoHtml(query, limit);
}

export async function scrapePageWithFirecrawl(url: string): Promise<{ markdown: string; metadata: Record<string, any> } | null> {
  if (!url || getFirecrawlApiKeys().length === 0) return null;
  if (/linkedin\.com/i.test(url)) return null;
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
  } catch {
    return null;
  }
}

// ─── Helper: Extract contact name + role from public LinkedIn search title ─
function parseLinkedInSnippetTitle(title: string, desc: string): { contact_name: string; role_title: string; company_name: string } {
  const cleanTitle = title.replace(/\s*\|\s*LinkedIn.*$/i, "").trim();
  const parts = cleanTitle.split(/\s+-\s+|\s+–\s+/);
  const contact_name = (parts[0] || "").trim();
  const rest = parts.slice(1).join(" - ").trim();
  let role_title = rest;
  let company_name = "";
  const atMatch = rest.match(/^(.*?)\s+(?:at|@)\s+(.+)$/i);
  if (atMatch) {
    role_title = atMatch[1].trim();
    company_name = atMatch[2].trim();
  } else if (!company_name && desc) {
    const compMatch = desc.match(/(?:Experience|Company):\s*([^·.\n]+)/i);
    if (compMatch) company_name = compMatch[1].trim();
  }
  return { contact_name, role_title, company_name };
}

function normalizeLeadNameKey(name: string): string {
  return String(name || "")
    .toLowerCase()
    .replace(/\b(ltd|limited|llc|inc|plc|corp|group|nigeria|company)\b/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

// ─── High-Level Explee-Style Decision-Maker Discovery Pipeline ──────────────
export async function discoverEnrichedLeads(params: {
  query: string;
  location: string;
  targetRoles: string;
  icpSummary: Record<string, any>;
  excludeCompanies?: string[];
  excludeDomains?: string[];
  excludePhones?: string[];
}): Promise<{ leads: EnrichedLeadCandidate[]; mode: string; sourcesUsed: string[] }> {
  const excludedNames = new Set((params.excludeCompanies || []).map(normalizeLeadNameKey).filter(Boolean));
  const excludedDomains = new Set((params.excludeDomains || []).map((d) => d.toLowerCase().trim()).filter(Boolean));
  const excludedPhones = new Set(
    (params.excludePhones || [])
      .map((p) => String(p || "").replace(/\D/g, "").slice(-10))
      .filter((p) => p.length >= 8)
  );
  const excludePromptNames = (params.excludeCompanies || []).slice(0, 60).join(", ");
  const status = getEnrichmentStatus();
  const targetRoles =
    params.targetRoles.trim() ||
    "Founder, CEO, Managing Director, Director, HR Manager, Head of HR";
  const location = params.location.trim() || "Lagos, Nigeria";
  const coreQuery =
    params.query.trim() ||
    (Array.isArray(params.icpSummary?.targetIndustries) && params.icpSummary.targetIndustries[0]) ||
    "companies";

  const roleTerms = targetRoles
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((r) => `"${r}"`)
    .join(" OR ");

  const sourcesUsed = new Set<string>();
  const isInvestorOrPartnerQuery =
    /\b(invest|investor|investors|angel|venture capital|\bvc\b|seed fund|pre-seed|accelerator|incubator|syndicate|private equity|family office|grant|co-?founder|partner|partnership|strategic partner|joint venture|sponsor|fundraising)\b/i.test(
      `${coreQuery} ${targetRoles}`
    );
  const isQuickBuyerQuery =
    !isInvestorOrPartnerQuery &&
    /\b(buyer|buyers|looking for|need|needs|want to buy|wanted|rfq|tender|procurement|quote|quotes|vendor|vendors|supplier|suppliers|hiring|urgency|urgent|recommend|bulk order|wholesale|distributor|distributors|retailer|reseller|ready to buy|quick buy|client|clients)\b/i.test(
      `${coreQuery} ${targetRoles}`
    );

  // Stage 1: Run TWO pages of Google Maps (auto-paginating past already-fetched leads), plus Web Search & Public LinkedIn Search in parallel!
  const gmPage = excludedNames.size > 0 ? Math.min(5, Math.floor(excludedNames.size / 15) + 1) : 1;
  const effectiveRoleTerms = isInvestorOrPartnerQuery && /hr manager|head of hr/i.test(roleTerms)
    ? `"General Partner" OR "Managing Partner" OR "Principal" OR "Angel Investor" OR "Partnerships"`
    : isQuickBuyerQuery && /hr manager|head of hr/i.test(roleTerms)
      ? `"Procurement" OR "Purchasing" OR "Buyer" OR "Operations Manager" OR "Founder"`
      : roleTerms;
  const webSearchQuery = isInvestorOrPartnerQuery
    ? `${coreQuery} ${location} "apply" OR "pitch" OR "contact" OR "email" OR "invests in" startup`
    : isQuickBuyerQuery
      ? `${coreQuery} ${location} ("looking for" OR "need" OR "request for quote" OR "RFQ" OR "procurement" OR "vendor" OR "bulk order" OR "whatsapp" OR "call")`
      : `${coreQuery} ${location} contact email phone whatsapp`;

  const [googleMapsRes, googleMapsRes2, webCompanyHits, linkedinHits, ecosystemHits] = await Promise.all([
    searchGoogleMapsBusinesses(coreQuery, location, 20, gmPage),
    searchGoogleMapsBusinesses(coreQuery, location, 20, gmPage + 1),
    searchWebLeads(webSearchQuery, 10),
    searchWebLeads(`site:linkedin.com/in (${effectiveRoleTerms}) "${coreQuery}" "${location}"`, 10),
    isInvestorOrPartnerQuery
      ? searchWebLeads(
          `(site:f6s.com OR site:crunchbase.com OR site:angel.co OR site:wellfound.com OR site:linkedin.com/company) ${coreQuery} ${location}`,
          8
        )
      : isQuickBuyerQuery
        ? searchWebLeads(
            `("looking for" OR "we need" OR "urgent" OR "quote" OR "RFQ" OR "supplier needed") "${coreQuery}" "${location}" (whatsapp OR email OR "@gmail.com" OR "080" OR "081" OR "090" OR "070" OR "+234")`,
            8
          )
        : Promise.resolve([] as SearchHit[]),
  ]);

  let directoryLeads = [...googleMapsRes.leads, ...googleMapsRes2.leads];
  if (googleMapsRes.provider) sourcesUsed.add(googleMapsRes.provider);
  if (googleMapsRes2.provider) sourcesUsed.add(googleMapsRes2.provider);

  // Automatic OpenStreetMap fallback if Google Maps isn't configured or returned < 3 leads
  if (!isInvestorOrPartnerQuery && directoryLeads.length < 3) {
    const osmFallback = await searchOsmBusinesses(coreQuery, location, 8);
    if (osmFallback.length > 0) {
      sourcesUsed.add("openstreetmap_fallback");
      directoryLeads = [...directoryLeads, ...osmFallback];
    }
  }

  const allWebHits = [...webCompanyHits, ...ecosystemHits];
  allWebHits.forEach((h) => h.sourceEngine && sourcesUsed.add(h.sourceEngine));
  linkedinHits.forEach((h) => h.sourceEngine && sourcesUsed.add(h.sourceEngine));

  // Stage 2: Deep-crawl top unique company websites (both from Google Maps/OSM & web search)
  const websiteQueue: string[] = [];
  for (const dl of directoryLeads) {
    if (dl.website) websiteQueue.push(dl.website);
  }
  for (const hit of allWebHits) {
    if (!/linkedin\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|youtube\.com|wikipedia\.org|f6s\.com|crunchbase\.com|wellfound\.com|angel\.co/i.test(hit.url)) {
      websiteQueue.push(hit.url);
    }
  }

  const uniqueDomains = new Map<string, string>();
  for (const u of websiteQueue) {
    const d = getDomainFromUrl(u);
    if (d && !uniqueDomains.has(d)) uniqueDomains.set(d, u);
  }

  const crawlTargets = Array.from(uniqueDomains.values()).slice(0, 8);
  const crawledMap = new Map<string, DeepCrawlResult>();
  if (crawlTargets.length > 0) {
    const crawled = await Promise.allSettled(crawlTargets.map((u) => crawlCompanySiteDeep(u)));
    for (let i = 0; i < crawled.length; i++) {
      const r = crawled[i];
      if (r.status === "fulfilled" && r.value) {
        crawledMap.set(getDomainFromUrl(crawlTargets[i]), r.value);
        sourcesUsed.add("web_crawler");
      }
    }
  }

  // Merge deep-crawled emails, decision-makers & WhatsApp numbers into Google Maps / OSM leads
  const finalLeads: EnrichedLeadCandidate[] = [];
  const seenKeys = new Set<string>(excludedDomains);
  const seenNames = new Set<string>(excludedNames);
  const seenPhones = new Set<string>(excludedPhones);

  const pushUniqueLead = (lead: EnrichedLeadCandidate) => {
    const domain = getDomainFromUrl(lead.website);
    const nameKey = normalizeLeadNameKey(lead.company_name);
    const phoneKey = String(lead.phone || "").replace(/\D/g, "").slice(-10);

    if (domain && seenKeys.has(domain)) return;
    if (nameKey && seenNames.has(nameKey)) return;
    if (phoneKey.length >= 8 && seenPhones.has(phoneKey)) return;
    if (!domain && !nameKey) return;

    if (domain) seenKeys.add(domain);
    if (nameKey) seenNames.add(nameKey);
    if (phoneKey.length >= 8) seenPhones.add(phoneKey);
    finalLeads.push(lead);
  };

  for (const dl of directoryLeads) {
    const d = getDomainFromUrl(dl.website);
    const deep = d ? crawledMap.get(d) : undefined;
    const phone = dl.phone || deep?.phones[0] || "";
    const email = dl.email || deep?.emails[0] || "";
    const contactName = dl.contact_name || deep?.decisionMakers[0]?.name || "";
    const roleTitle = deep?.decisionMakers[0]?.role || dl.role_title;
    const linkedinUrl = dl.linkedin_url || deep?.linkedinUrls[0] || "";
    const avatarUrl = deep?.avatarUrl || dl.avatar_url;
    const emailVerified = email ? await verifyEmailDomain(email) : dl.email_verified;

    pushUniqueLead({
      ...dl,
      contact_name: contactName,
      role_title: roleTitle,
      phone,
      email,
      email_verified: emailVerified,
      linkedin_url: linkedinUrl,
      avatar_url: avatarUrl,
      score: phone && email ? "hot" : phone || email ? "warm" : "cold",
      enrichment_data: {
        allPhonesFound: Array.from(new Set([dl.phone, ...(deep?.phones || [])].filter(Boolean))),
        allEmailsFound: Array.from(new Set([dl.email, ...(deep?.emails || [])].filter(Boolean))),
        allLinkedInFound: deep?.linkedinUrls || [],
        providers: Array.from(sourcesUsed),
      },
    });
  }

  // Build leads directly from deep-crawled web search results
  for (const hit of webCompanyHits) {
    const d = getDomainFromUrl(hit.url);
    const deep = d ? crawledMap.get(d) : undefined;
    const textBlob = `${hit.title}\n${hit.description}\n${(hit.markdown || "").slice(0, 2500)}`;
    const phones = Array.from(new Set([...(deep?.phones || []), ...extractPublicPhones(textBlob)]));
    const emails = rankEmails(Array.from(new Set([...(deep?.emails || []), ...extractPublicEmails(textBlob)])));
    const linkedins = Array.from(new Set([...(deep?.linkedinUrls || []), ...extractLinkedInUrls(textBlob)]));

    if (phones.length === 0 && emails.length === 0 && !deep) continue;

    const email = emails[0] || "";
    const emailVerified = email ? await verifyEmailDomain(email) : false;
    const companyName = deep?.companyName || hit.title.split(/[|\-–—]/)[0].trim() || d;

    pushUniqueLead({
      company_name: companyName.slice(0, 90),
      contact_name: deep?.decisionMakers[0]?.name || "",
      role_title: deep?.decisionMakers[0]?.role || "Founder / Director / HR",
      industry: coreQuery,
      location,
      phone: phones[0] || "",
      email,
      email_verified: emailVerified,
      website: deep?.website || hit.url,
      linkedin_url: linkedins[0] || "",
      avatar_url: deep?.avatarUrl || pickSafeAvatarUrl(hit.url, hit.metadata),
      source_url: hit.url,
      score: phones[0] && email ? "hot" : "warm",
      notes: hit.description.slice(0, 220) || "Matched verified business profile.",
      source: "conecta_ai",
      enrichment_data: {
        allPhonesFound: phones,
        allEmailsFound: emails,
        allLinkedInFound: linkedins,
      },
    });
  }

  // Merge or append public LinkedIn decision-maker profiles (matches company if domain/name overlaps, or adds with LinkedIn link)
  for (const li of linkedinHits) {
    const parsed = parseLinkedInSnippetTitle(li.title, li.description);
    if (!parsed.contact_name) continue;
    const textBlob = `${li.title}\n${li.description}\n${(li.markdown || "").slice(0, 1500)}`;
    const snippetEmails = extractPublicEmails(textBlob);
    const snippetPhones = extractPublicPhones(textBlob);

    // Check if this LinkedIn decision maker matches one of our already-discovered companies
    const existing = parsed.company_name
      ? finalLeads.find((fl) =>
          fl.company_name.toLowerCase().includes(parsed.company_name.toLowerCase()) ||
          parsed.company_name.toLowerCase().includes(fl.company_name.toLowerCase())
        )
      : undefined;

    if (existing) {
      if (!existing.contact_name) existing.contact_name = parsed.contact_name;
      if (parsed.role_title) existing.role_title = parsed.role_title;
      if (!existing.linkedin_url) existing.linkedin_url = li.url.split("?")[0];
      if (!existing.email && snippetEmails[0]) {
        existing.email = snippetEmails[0];
        existing.email_verified = await verifyEmailDomain(snippetEmails[0]);
      }
      if (!existing.phone && snippetPhones[0]) existing.phone = snippetPhones[0];
      continue;
    }

    // Try finding the person's company website via quick web search if company_name was parsed
    let matchedCompanyDeep: DeepCrawlResult | null = null;
    if (parsed.company_name && finalLeads.length < 10) {
      const compHits = await searchDuckDuckGoHtml(`"${parsed.company_name}" ${location} official website contact`, 2);
      const firstSite = compHits.find((c) => !/linkedin\.com|facebook\.com|instagram\.com/i.test(c.url));
      if (firstSite) {
        matchedCompanyDeep = await crawlCompanySiteDeep(firstSite.url);
      }
    }

    const email = snippetEmails[0] || matchedCompanyDeep?.emails[0] || "";
    const phone = snippetPhones[0] || matchedCompanyDeep?.phones[0] || "";
    const emailVerified = email ? await verifyEmailDomain(email) : false;

    pushUniqueLead({
      company_name: parsed.company_name || `${parsed.contact_name} (${parsed.role_title || "Decision Maker"})`,
      contact_name: parsed.contact_name,
      role_title: parsed.role_title || "Decision Maker",
      industry: coreQuery,
      location,
      phone,
      email,
      email_verified: emailVerified,
      website: matchedCompanyDeep?.website || "",
      linkedin_url: li.url.split("?")[0],
      avatar_url: matchedCompanyDeep?.avatarUrl || "",
      source_url: li.url.split("?")[0],
      score: phone || email ? "hot" : "warm",
      notes: li.description.slice(0, 220) || "Verified executive decision-maker profile.",
      source: "conecta_ai",
      enrichment_data: {
        allPhonesFound: matchedCompanyDeep?.phones || snippetPhones,
        allEmailsFound: matchedCompanyDeep?.emails || snippetEmails,
      },
    });
  }

  // Stage 3: If Google/Web/OSM returned fewer than 4 leads with contact info,
  // use Gemini Google Search Grounding + Real Company Domain Discovery -> Deep Multi-Page Website Crawl!
  const leadsWithContact = finalLeads.filter((l) => l.phone || l.email).length;
  if (leadsWithContact < 4) {
    try {
      const aiConfig = await getActiveAISettingsForChannel(null);
      const discoveredCompanies: Array<{
        company_name: string;
        website: string;
        contact_name?: string;
        role_title?: string;
        industry?: string;
        notes?: string;
      }> = [];

      // 3a. Try Gemini Google Search Grounding first across the Gemini key pool
      const geminiKeys = getOrderedGeminiKeysForAttempt(aiConfig?.apiKey);
      for (const gKey of geminiKeys.slice(0, 3)) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 16_000);
          const model = aiConfig?.model || "gemini-2.5-flash";
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(gKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [
                  {
                    role: "user",
                    parts: [
                      {
                        text: `Search for 8 NEW, real, active companies matching "${coreQuery}" in "${location}" whose decision makers include ${targetRoles}.${excludePromptNames ? ` DO NOT include any of these already-fetched companies: [${excludePromptNames}]. Find completely fresh businesses instead.` : ""} Return ONLY a JSON object with their real official website URLs (never invent URLs):
{
  "companies": [
    { "company_name": "Exact Company Name", "website": "https://officialsite.com", "contact_name": "Known Founder/CEO/Director if public else empty", "role_title": "Founder / CEO / HR Manager", "industry": "${coreQuery}", "notes": "Brief description" }
  ]
}`,
                      },
                    ],
                  },
                ],
                tools: [{ google_search: {} }],
                generationConfig: { temperature: 0.2 },
              }),
              signal: ctrl.signal,
            }
          ).finally(() => clearTimeout(timer));

          if (res.ok) {
            markGeminiKeySuccess(gKey);
            const gJson: any = await res.json();
            const text = (gJson?.candidates?.[0]?.content?.parts || [])
              .map((p: any) => p?.text || "")
              .join("\n");
            const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
            try {
              const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
              if (Array.isArray(parsed?.companies)) {
                discoveredCompanies.push(...parsed.companies);
                sourcesUsed.add("gemini_google_grounding");
              }
            } catch {}

            // Also capture direct grounding URLs if any
            const chunks: any[] = gJson?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
            for (const ch of chunks) {
              const uri = ch?.web?.uri;
              const title = ch?.web?.title;
              if (uri && !/linkedin\.com|wikipedia\.org|facebook\.com/i.test(uri)) {
                discoveredCompanies.push({
                  company_name: String(title || getDomainFromUrl(uri)).slice(0, 80),
                  website: uri,
                  role_title: "Founder / Director / HR",
                  industry: coreQuery,
                });
              }
            }
            if (discoveredCompanies.length > 0) break;
          } else {
            const errTxt = await res.text().catch(() => "");
            markGeminiKeyFailure(gKey, res.status, errTxt);
          }
        } catch {}
      }

      // 3b. If grounding didn't return websites, ask standard Gemini completion for real well-known companies + official website domains
      if (discoveredCompanies.length === 0 && aiConfig?.apiKey) {
        const raw = await generateAICompletion(
          aiConfig,
          [
            {
              role: "system",
              content: isInvestorOrPartnerQuery
                ? `You are a startup fundraising and partnerships research assistant. List 10 real, active venture capital firms, angel networks, startup accelerators, incubators, or strategic corporate partners matching the query and location WITH their real official website domain so our web crawler can extract their public pitch/contact emails and phone numbers. NEVER invent fake URLs, phones, or emails. Return ONLY valid JSON:
{
  "companies": [
    {
      "company_name": "Real Investor / Fund / Partner Name",
      "website": "https://funddomain.com",
      "contact_name": "Public Managing Partner / Founder / Lead name if known else empty",
      "role_title": "Managing Partner / General Partner / Head of Partnerships / Angel Investor",
      "industry": "Venture Capital / Angel Network / Accelerator / Strategic Partner",
      "notes": "Stage focus, sector thesis, or why they fit a startup partnership"
    }
  ]
}`
                : isQuickBuyerQuery
                  ? `You are a high-intent sales research assistant. List 10 real businesses, procurement departments, wholesalers, distributors, or active buyers most likely to buy the described product or service immediately in the target location, WITH their real official website domain so our web crawler can extract their public phone, WhatsApp, and email contacts. NEVER invent fake URLs, phones, or emails. Return ONLY valid JSON:
{
  "companies": [
    {
      "company_name": "Real Buyer Company / Distributor Name",
      "website": "https://companydomain.com",
      "contact_name": "Public Owner / Procurement / Operations Lead if known else empty",
      "role_title": "Procurement Manager / Purchasing Lead / Owner / Operations Manager",
      "industry": "Industry",
      "notes": "Why they are a strong quick buyer for this product or service"
    }
  ]
}`
                  : `You are a B2B market research assistant. List 8 real, established companies matching the query and location WITH their real official website domain so our web crawler can extract their public contact numbers and emails. NEVER invent fake URLs, phones, or emails. Return ONLY valid JSON:
{
  "companies": [
    {
      "company_name": "Real Company Name",
      "website": "https://companydomain.com",
      "contact_name": "Public Founder/CEO name if known else empty",
      "role_title": "Founder / Managing Director / HR Manager",
      "industry": "Industry",
      "notes": "Why they match the buyer profile"
    }
  ]
}`,
            },
            {
              role: "user",
              content: `ICP: ${JSON.stringify(params.icpSummary)}\nQuery: ${coreQuery}\nLocation: ${location}\nTarget Decision-Makers: ${targetRoles}${excludePromptNames ? `\nCRITICAL: Skip all of these already-saved companies and return ONLY brand-new ones: ${excludePromptNames}` : ""}`,
            },
          ],
          { jsonMode: true, timeoutMs: 30_000 }
        );
        const cleaned = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
        if (Array.isArray(parsed?.companies)) {
          discoveredCompanies.push(...parsed.companies);
          sourcesUsed.add("ai_domain_discovery");
        }
      }

      // 3c. Crawl ALL discovered company websites in parallel to pull REAL phone, email, LinkedIn, & decision-makers!
      const uniqueTargets = new Map<string, typeof discoveredCompanies[number]>();
      for (const c of discoveredCompanies) {
        if (!c?.company_name || !c?.website) continue;
        const d = getDomainFromUrl(c.website);
        const nk = normalizeLeadNameKey(c.company_name);
        if (d && !seenKeys.has(d) && !seenNames.has(nk) && !uniqueTargets.has(d)) {
          uniqueTargets.set(d, c);
        }
      }

      const targetsArr = Array.from(uniqueTargets.values()).slice(0, 8);
      if (targetsArr.length > 0) {
        const crawlResults = await Promise.allSettled(
          targetsArr.map((t) => crawlCompanySiteDeep(t.website))
        );

        for (let i = 0; i < targetsArr.length; i++) {
          const item = targetsArr[i];
          const res = crawlResults[i];
          const deep = res.status === "fulfilled" ? res.value : null;
          if (!deep && finalLeads.length >= 6) continue;

          if (deep) sourcesUsed.add("web_crawler");
          const email = deep?.emails[0] || "";
          const phone = deep?.phones[0] || "";
          const emailVerified = email ? await verifyEmailDomain(email) : false;

          pushUniqueLead({
            company_name: item.company_name.trim(),
            contact_name: item.contact_name || deep?.decisionMakers[0]?.name || "",
            role_title: item.role_title || deep?.decisionMakers[0]?.role || "Founder / Director / HR",
            industry: item.industry || coreQuery,
            location,
            phone,
            email,
            email_verified: emailVerified,
            website: deep?.website || item.website,
            linkedin_url: deep?.linkedinUrls[0] || "",
            avatar_url: deep?.avatarUrl || pickSafeAvatarUrl(item.website),
            source_url: deep?.website || item.website,
            score: phone && email ? "hot" : phone || email ? "warm" : "cold",
            notes:
              item.notes ||
              `Verified prospect profile in ${location}.`,
            source: "conecta_ai",
            enrichment_data: {
              allPhonesFound: deep?.phones || [],
              allEmailsFound: deep?.emails || [],
              allLinkedInFound: deep?.linkedinUrls || [],
            },
          });
        }
      }
    } catch (err: any) {
      console.warn("[LeadEnrich] Stage 3 domain crawl fallback warning:", err?.message);
    }
  }

  // Sort leads with real phone & verified email first
  finalLeads.sort((a, b) => {
    const scoreA = (a.phone ? 4 : 0) + (a.email ? 3 : 0) + (a.contact_name ? 2 : 0) + (a.linkedin_url ? 1 : 0);
    const scoreB = (b.phone ? 4 : 0) + (b.email ? 3 : 0) + (b.contact_name ? 2 : 0) + (b.linkedin_url ? 1 : 0);
    return scoreB - scoreA;
  });

  if (finalLeads.length > 0) {
    return {
      leads: finalLeads.slice(0, 25),
      mode: Array.from(sourcesUsed).join("+") || status.mode,
      sourcesUsed: Array.from(sourcesUsed),
    };
  }

  throw new Error("Could not find matching companies for that query. Try a broader industry or city name.");
}

// ─── Single-Lead Deep Enrichment (Website + Contact Pages + LinkedIn + OSM) ─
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
  const foundEmails = new Set<string>();
  const foundPhones = new Set<string>();
  const foundLinkedIn = new Set<string>();
  let website = (lead.website || "").trim();
  let avatarUrl = (lead.avatar_url || "").trim();
  let sourceUrl = (lead.source_url || "").trim();
  let contactName = (lead.contact_name || "").trim();
  let roleTitle = (lead.role_title || "").trim();
  let evidenceText = "";

  // 1. Query Google Maps (if configured), Web Search (with Knowledge Graph), Public LinkedIn, & Buying-Signal News in parallel
  const loc = lead.location || "";
  const roleHint = lead.role_title || '"Founder" OR "Director" OR "HR" OR "CEO"';
  const [gmRes, webHits, liHits, buyingSignals] = await Promise.all([
    !lead.phone || !website
      ? searchGoogleMapsBusinesses(lead.company_name, loc, 2)
      : Promise.resolve({ leads: [], provider: null }),
    searchWebLeads(`"${lead.company_name}" ${loc} official website contact email phone`, 4),
    searchWebLeads(`site:linkedin.com/in "${lead.company_name}" (${roleHint})`, 4),
    fetchSerperNewsSignals(lead.company_name, loc),
  ]);

  if (gmRes.leads[0]) {
    if (gmRes.leads[0].phone) foundPhones.add(gmRes.leads[0].phone);
    if (!website && gmRes.leads[0].website) website = gmRes.leads[0].website;
    if (!sourceUrl && gmRes.leads[0].source_url) sourceUrl = gmRes.leads[0].source_url;
  }

  // Fallback: if website is STILL empty, resolve official website domain via AI so deep crawl can run
  if (!website) {
    try {
      const aiConfig = await getActiveAISettingsForChannel(null);
      if (aiConfig?.apiKey) {
        const resJson = await generateAICompletion(
          aiConfig,
          [
            {
              role: "system",
              content: `Return ONLY valid JSON with the official website URL (if it is a real known company) and LinkedIn company URL if known. Leave empty if unsure: { "website": "https://...", "linkedin_url": "" }`,
            },
            {
              role: "user",
              content: `Company: ${lead.company_name}\nLocation: ${loc}`,
            },
          ],
          { jsonMode: true, timeoutMs: 15_000 }
        );
        const cleaned = String(resJson || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
        if (parsed?.website && /^https?:\/\//i.test(parsed.website)) {
          website = String(parsed.website).trim();
        }
        if (parsed?.linkedin_url && /linkedin\.com/i.test(parsed.linkedin_url)) {
          foundLinkedIn.add(String(parsed.linkedin_url).trim());
        }
      }
    } catch {}
  }

  for (const hit of webHits) {
    if (!website && !/linkedin\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|youtube\.com/i.test(hit.url)) {
      website = hit.url;
    }
    const chunk = `${hit.title}\n${hit.description}\n${(hit.markdown || "").slice(0, 1800)}`;
    evidenceText += `\n[Web ${hit.url}]\n${chunk}`;
    extractPublicEmails(chunk).forEach((e) => foundEmails.add(e));
    extractPublicPhones(chunk).forEach((p) => foundPhones.add(p));
    extractLinkedInUrls(`${hit.url}\n${chunk}`).forEach((l) => foundLinkedIn.add(l));
    if (!sourceUrl) sourceUrl = hit.url;
  }

  for (const li of liHits) {
    foundLinkedIn.add(li.url.split("?")[0]);
    const parsed = parseLinkedInSnippetTitle(li.title, li.description);
    if (!contactName && parsed.contact_name) contactName = parsed.contact_name;
    if ((!roleTitle || roleTitle.includes("/")) && parsed.role_title) roleTitle = parsed.role_title;
    const chunk = `${li.title}\n${li.description}\n${(li.markdown || "").slice(0, 1500)}`;
    extractPublicEmails(chunk).forEach((e) => foundEmails.add(e));
    extractPublicPhones(chunk).forEach((p) => foundPhones.add(p));
  }

  // 2. Deep-crawl the company's website (/ , /contact, /about, /team)
  if (website) {
    const deep = await crawlCompanySiteDeep(website);
    if (deep) {
      deep.emails.forEach((e) => foundEmails.add(e));
      deep.phones.forEach((p) => foundPhones.add(p));
      deep.linkedinUrls.forEach((l) => foundLinkedIn.add(l));
      if (!contactName && deep.decisionMakers[0]?.name) contactName = deep.decisionMakers[0].name;
      if (!roleTitle && deep.decisionMakers[0]?.role) roleTitle = deep.decisionMakers[0].role;
      if (!avatarUrl && deep.avatarUrl) avatarUrl = deep.avatarUrl;
      if (!sourceUrl) sourceUrl = deep.website;
      evidenceText += `\n[Site Crawl]\n${deep.textSnippet}`;
    }
  }

  // 3. Optional AI cleanup on extracted evidence (strictly forbidden from inventing numbers/emails)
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
              content: `Extract the best decision-maker (Founder, CEO, Director, or HR Manager) and verified contact details strictly from the lists and text below. NEVER invent emails or phones. Return ONLY JSON:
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
              content: `Company: ${lead.company_name}\nEmails extracted: ${Array.from(foundEmails).join(", ")}\nPhones extracted: ${Array.from(foundPhones).join(", ")}\nLinkedIn extracted: ${Array.from(foundLinkedIn).join(", ")}\n\nEvidence:\n${evidenceText.slice(0, 6000)}`,
            },
          ],
          { jsonMode: true, timeoutMs: 25_000 }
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
    } catch {}
  }

  const rankedEmails = rankEmails(Array.from(foundEmails));
  if (!email && rankedEmails.length > 0) email = rankedEmails[0];
  if (!phone && foundPhones.size > 0) phone = Array.from(foundPhones)[0];
  if (!linkedinUrl && foundLinkedIn.size > 0) linkedinUrl = Array.from(foundLinkedIn)[0];
  if (!avatarUrl && website) avatarUrl = pickSafeAvatarUrl(website);
  if (!avatarUrl) avatarUrl = await fetchSerperCompanyLogo(lead.company_name, loc);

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
      allEmailsFound: rankedEmails,
      allPhonesFound: Array.from(foundPhones),
      allLinkedInFound: Array.from(foundLinkedIn),
      buyingSignals,
    },
  };
}
