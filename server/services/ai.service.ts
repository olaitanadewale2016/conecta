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
      return await callGemini(
        messages,
        apiKey,
        model,
        normalizeGeminiEndpoint(config.endpoint),
        Number.isFinite(temperature) ? temperature : 0.7,
        Number.isFinite(maxTokens) ? maxTokens : 2048,
        options?.jsonMode,
        controller.signal
      );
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
    throw new Error(`Gemini error (${response.status}): ${errText.slice(0, 300)}`);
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

  if (process.env.GEMINI_API_KEY) {
    return {
      provider: "google",
      apiKey: process.env.GEMINI_API_KEY,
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
