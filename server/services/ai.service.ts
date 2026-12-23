/**
 * Unified AI completion service supporting OpenAI, Google Gemini, and Anthropic.
 * Shared across WhatsApp auto-replies, website chatbot, training helpers, and
 * automated WhatsApp Status generation.
 */

import { db } from "../db";
import { aiSettings } from "@shared/schema";
import { and, desc, eq, isNull } from "drizzle-orm";

export type AIProvider = "openai" | "google" | "anthropic";

export interface AIMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AIConfigInput {
  provider?: string | null;
  apiKey: string;
  model?: string | null;
  endpoint?: string | null;
  temperature?: number | string | null;
  maxTokens?: number | string | null;
}

export const AI_PROVIDER_DEFAULTS: Record<
  AIProvider,
  { model: string; endpoint: string; label: string }
> = {
  openai: {
    model: "gpt-4o-mini",
    endpoint: "https://api.openai.com/v1",
    label: "OpenAI",
  },
  google: {
    model: "gemini-2.5-flash",
    endpoint: "https://generativelanguage.googleapis.com/v1beta",
    label: "Google Gemini",
  },
  anthropic: {
    model: "claude-3-5-haiku-latest",
    endpoint: "https://api.anthropic.com/v1",
    label: "Anthropic",
  },
};

export function normalizeAIProvider(provider?: string | null): AIProvider {
  const p = String(provider || "openai").toLowerCase().trim();
  if (p === "google" || p === "gemini") return "google";
  if (p === "anthropic" || p === "claude") return "anthropic";
  return "openai";
}

export function getDefaultEndpointForProvider(provider?: string | null): string {
  return AI_PROVIDER_DEFAULTS[normalizeAIProvider(provider)].endpoint;
}

export function getDefaultModelForProvider(provider?: string | null): string {
  return AI_PROVIDER_DEFAULTS[normalizeAIProvider(provider)].model;
}

export function getOpenAICompatibleBaseUrl(provider?: string | null, endpoint?: string | null): string {
  const normalized = normalizeAIProvider(provider);
  if (normalized === "google") {
    const clean = (endpoint || AI_PROVIDER_DEFAULTS.google.endpoint).replace(/\/+$/, "");
    if (clean.endsWith("/openai")) return `${clean}/`;
    return `${clean}/openai/`;
  }
  return (endpoint || AI_PROVIDER_DEFAULTS.openai.endpoint).replace(/\/+$/, "");
}

function normalizeGeminiEndpoint(endpoint?: string | null): string {
  let base = (endpoint || AI_PROVIDER_DEFAULTS.google.endpoint).trim().replace(/\/+$/, "");
  // Strip OpenAI compatibility suffix if operator pasted it by mistake
  base = base.replace(/\/openai$/, "");
  if (!base.includes("generativelanguage.googleapis.com")) {
    return base;
  }
  if (!/\/v1(beta|alpha)?$/.test(base)) {
    return `${base}/v1beta`;
  }
  return base;
}

// ─────────────────────────────────────────────────────────────────────────────
// Gemini API Key Round-Robin Pool + Silent Failover + Per-Key Cooldown
// Supports:
//   - Comma-separated DB key or GEMINI_API_KEYS=k1,k2,k3
//   - GEMINI_API_KEY + GEMINI_API_KEY_1..GEMINI_API_KEY_20
// Automatically rolls to the next healthy key on 429 / quota / 5xx and wraps
// smoothly back to earlier keys once their cooldown expires.
// ─────────────────────────────────────────────────────────────────────────────
let geminiRoundRobinIndex = 0;
const geminiKeyCooldownUntil = new Map<string, number>();

export function getGeminiApiKeyPool(primaryKey?: string | null): string[] {
  const candidates: string[] = [];
  const pushSplit = (raw?: string | null) => {
    if (!raw) return;
    for (const part of String(raw).split(/[,;\n\r]+/)) {
      const clean = part.trim();
      if (clean && !candidates.includes(clean)) {
        candidates.push(clean);
      }
    }
  };

  pushSplit(primaryKey);
  pushSplit(process.env.GEMINI_API_KEYS);
  pushSplit(process.env.GEMINI_API_KEY);
  for (let i = 1; i <= 20; i++) {
    pushSplit(process.env[`GEMINI_API_KEY_${i}`]);
  }
  return candidates;
}

export function getOrderedGeminiKeysForAttempt(primaryKey?: string | null): string[] {
  const pool = getGeminiApiKeyPool(primaryKey);
  if (pool.length <= 1) return pool;

  const now = Date.now();
  const start = geminiRoundRobinIndex % pool.length;
  geminiRoundRobinIndex = (geminiRoundRobinIndex + 1) % pool.length;

  const rotated = [...pool.slice(start), ...pool.slice(0, start)];
  const healthy = rotated.filter((k) => (geminiKeyCooldownUntil.get(k) ?? 0) <= now);
  const cooling = rotated
    .filter((k) => (geminiKeyCooldownUntil.get(k) ?? 0) > now)
    .sort((a, b) => (geminiKeyCooldownUntil.get(a) ?? 0) - (geminiKeyCooldownUntil.get(b) ?? 0));

  // Always try healthy keys first in round-robin order; if all are cooling,
  // still attempt the soonest-to-recover key as a last resort.
  return healthy.length > 0 ? healthy : cooling;
}

export function markGeminiKeyFailure(key: string, status: number, errorText = ""): boolean {
  const shouldRotate =
    status === 429 ||
    status === 403 ||
    status === 401 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504;

  if (!shouldRotate) return false;

  const lower = String(errorText || "").toLowerCase();
  let cooldownMs = 65_000; // Default 65s for per-minute (RPM) 429 resets
  if (status === 429 && (lower.includes("perday") || lower.includes("daily") || lower.includes("rpd"))) {
    cooldownMs = 15 * 60_000; // 15m cooldown for daily quota exhaustion
  } else if (status === 401 || status === 403) {
    cooldownMs = 10 * 60_000; // 10m cooldown for invalid/restricted key
  } else if (status >= 500) {
    cooldownMs = 30_000; // 30s cooldown for transient Gemini overload
  }

  geminiKeyCooldownUntil.set(key, Date.now() + cooldownMs);
  return true;
}

export function markGeminiKeySuccess(key: string): void {
  geminiKeyCooldownUntil.delete(key);
}

export function resetGeminiKeyPoolStateForTests(): void {
  geminiRoundRobinIndex = 0;
  geminiKeyCooldownUntil.clear();
}

export async function generateAICompletion(
  config: AIConfigInput,
  messages: AIMessage[],
  options?: { jsonMode?: boolean; timeoutMs?: number }
): Promise<string | null> {
  const provider = normalizeAIProvider(config.provider);
  const apiKey = String(config.apiKey || "").trim();
  if (!apiKey) {
    throw new Error("AI API key is missing");
  }

  const model =
    String(config.model || "").trim() || getDefaultModelForProvider(provider);
  const temperature =
    config.temperature !== undefined && config.temperature !== null && config.temperature !== ""
      ? parseFloat(String(config.temperature))
      : 0.7;
  const maxTokens =
    config.maxTokens !== undefined && config.maxTokens !== null && config.maxTokens !== ""
      ? parseInt(String(config.maxTokens), 10)
      : 2048;

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    options?.timeoutMs ?? 45_000
  );

  try {
    if (provider === "google") {
      const keyPool = getOrderedGeminiKeysForAttempt(apiKey);
      const totalKeys = getGeminiApiKeyPool(apiKey).length;
      if (keyPool.length === 0) {
        throw new Error("No Gemini API key configured");
      }

      const geminiEndpoint = normalizeGeminiEndpoint(config.endpoint);
      const safeTemp = Number.isFinite(temperature) ? temperature : 0.7;
      const safeMaxTokens = Number.isFinite(maxTokens) ? maxTokens : 2048;
      let lastError: Error | null = null;

      for (let i = 0; i < keyPool.length; i++) {
        const currentKey = keyPool[i];
        try {
          const result = await callGemini(
            messages,
            currentKey,
            model,
            geminiEndpoint,
            safeTemp,
            safeMaxTokens,
            options?.jsonMode,
            controller.signal
          );
          markGeminiKeySuccess(currentKey);
          return result;
        } catch (err: any) {
          lastError = err instanceof Error ? err : new Error(String(err));
          const status = Number(err?.statusCode || 0);
          const rotated = markGeminiKeyFailure(currentKey, status, lastError.message);
          if (rotated && i < keyPool.length - 1) {
            console.warn(
              `[Gemini RR] Key slot #${i + 1}/${totalKeys} hit HTTP ${status || "error"} — silently failing over to next key`
            );
            continue;
          }
          if (!rotated) throw lastError;
        }
      }

      throw lastError || new Error("All Gemini API keys are temporarily unavailable");
    }

    if (provider === "anthropic") {
      return await callAnthropic(
        messages,
        apiKey,
        model,
        (config.endpoint || AI_PROVIDER_DEFAULTS.anthropic.endpoint).replace(/\/+$/, ""),
        Number.isFinite(temperature) ? temperature : 0.7,
        Number.isFinite(maxTokens) ? maxTokens : 2048,
        controller.signal
      );
    }

    return await callOpenAI(
      messages,
      apiKey,
      model,
      (config.endpoint || AI_PROVIDER_DEFAULTS.openai.endpoint).replace(/\/+$/, ""),
      Number.isFinite(temperature) ? temperature : 0.7,
      Number.isFinite(maxTokens) ? maxTokens : 2048,
      options?.jsonMode,
      controller.signal
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callOpenAI(
  messages: AIMessage[],
  apiKey: string,
  model: string,
  endpoint: string,
  temperature: number,
  maxTokens: number,
  jsonMode?: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const body: Record<string, any> = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  if (jsonMode) {
    body.response_format = { type: "json_object" };
  }

  const response = await fetch(`${endpoint}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenAI error (${response.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await response.json()) as any;
  return data.choices?.[0]?.message?.content?.trim() || null;
}

async function callGemini(
  messages: AIMessage[],
  apiKey: string,
  model: string,
  endpoint: string,
  temperature: number,
  maxTokens: number,
  jsonMode?: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const systemParts = messages
    .filter((m) => m.role === "system")
    .map((m) => ({ text: m.content }));

  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

  if (contents.length === 0) {
    contents.push({ role: "user", parts: [{ text: "Hello" }] });
  }

  const generationConfig: Record<string, any> = {
    temperature,
    maxOutputTokens: maxTokens,
  };
  if (jsonMode) {
    generationConfig.responseMimeType = "application/json";
  }

  const payload: Record<string, any> = {
    contents,
    generationConfig,
  };
  if (systemParts.length > 0) {
    payload.systemInstruction = { parts: systemParts };
  }

  const cleanModel = model.replace(/^models\//, "");
  const url = `${endpoint}/models/${encodeURIComponent(cleanModel)}:generateContent`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text();
    const err: any = new Error(`Gemini error (${response.status}): ${errText.slice(0, 300)}`);
    err.statusCode = response.status;
    throw err;
  }

  const data = (await response.json()) as any;
  const parts = data.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const text = parts
    .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
    .join("")
    .trim();
  return text || null;
}

async function callAnthropic(
  messages: AIMessage[],
  apiKey: string,
  model: string,
  endpoint: string,
  temperature: number,
  maxTokens: number,
  signal?: AbortSignal
): Promise<string | null> {
  const systemMessage = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  const conversation = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
    }));

  const response = await fetch(`${endpoint}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature,
      ...(systemMessage ? { system: systemMessage } : {}),
      messages: conversation,
    }),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Anthropic error (${response.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await response.json()) as any;
  return data.content?.[0]?.text?.trim() || null;
}

/**
 * Look up the best active AI settings for a channel, falling back to a global
 * (channelId IS NULL) active row, then to any active row configured in the app,
 * and finally to GEMINI_API_KEY / OPENAI_API_KEY env vars if present.
 */
export async function getActiveAISettingsForChannel(
  channelId?: string | null
): Promise<AIConfigInput | null> {
  if (channelId) {
    const [channelRow] = await db
      .select()
      .from(aiSettings)
      .where(and(eq(aiSettings.channelId, channelId), eq(aiSettings.isActive, true)))
      .limit(1);
    if (channelRow?.apiKey) return channelRow;
  }

  const [globalRow] = await db
    .select()
    .from(aiSettings)
    .where(and(isNull(aiSettings.channelId), eq(aiSettings.isActive, true)))
    .orderBy(desc(aiSettings.updatedAt))
    .limit(1);
  if (globalRow?.apiKey) return globalRow;

  const [anyActive] = await db
    .select()
    .from(aiSettings)
    .where(eq(aiSettings.isActive, true))
    .orderBy(desc(aiSettings.updatedAt))
    .limit(1);
  if (anyActive?.apiKey) return anyActive;

  const firstEnvGeminiKey = getGeminiApiKeyPool()[0];
  if (firstEnvGeminiKey) {
    return {
      provider: "google",
      apiKey: firstEnvGeminiKey,
      model: process.env.GEMINI_MODEL || AI_PROVIDER_DEFAULTS.google.model,
      endpoint: AI_PROVIDER_DEFAULTS.google.endpoint,
      temperature: "0.7",
      maxTokens: "2048",
    };
  }

  if (process.env.OPENAI_API_KEY) {
    return {
      provider: "openai",
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL || AI_PROVIDER_DEFAULTS.openai.model,
      endpoint: AI_PROVIDER_DEFAULTS.openai.endpoint,
      temperature: "0.7",
      maxTokens: "2048",
    };
  }

  return null;
}

export async function testAIConnection(config: AIConfigInput): Promise<{
  ok: boolean;
  provider: AIProvider;
  model: string;
  sample?: string;
  error?: string;
}> {
  const provider = normalizeAIProvider(config.provider);
  const model =
    String(config.model || "").trim() || getDefaultModelForProvider(provider);
  try {
    const reply = await generateAICompletion(
      { ...config, provider, model, maxTokens: 64, temperature: 0 },
      [
        {
          role: "user",
          content: "Reply with exactly: OK",
        },
      ],
      { timeoutMs: 20_000 }
    );
    return { ok: true, provider, model, sample: reply || "OK" };
  } catch (err: any) {
    return {
      ok: false,
      provider,
      model,
      error: err?.message || "Connection test failed",
    };
  }
}
