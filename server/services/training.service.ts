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

import OpenAI from "openai";
import { diployLogger, HTTP_STATUS, DIPLOY_BRAND } from "@diploy/core";
import * as cheerio from "cheerio";
import { db } from "../db";
import { eq, and, sql } from "drizzle-orm";
import {
  trainingSources,
  trainingChunks,
  trainingQaPairs,
} from "@shared/schema";
import {
  getActiveAISettingsForChannel,
  getOrderedGeminiKeysForAttempt,
  markGeminiKeyFailure,
  markGeminiKeySuccess,
  normalizeAIProvider,
} from "./ai.service";

const CHUNK_SIZE = 500;
const CHUNK_OVERLAP = 50;

type EmbeddingConfig = {
  provider: "openai" | "google" | "anthropic";
  apiKey: string;
  endpoint?: string | null;
  openaiClient?: OpenAI;
};

async function getEmbeddingConfig(channelId?: string | null): Promise<EmbeddingConfig | null> {
  const setting = await getActiveAISettingsForChannel(channelId);
  if (!setting?.apiKey) return null;
  const provider = normalizeAIProvider(setting.provider);
  if (provider === "anthropic") {
    // Anthropic does not expose a native embeddings endpoint; callers fall back to keyword search
    return null;
  }
  return {
    provider,
    apiKey: setting.apiKey,
    endpoint: setting.endpoint,
    openaiClient:
      provider === "openai"
        ? new OpenAI({
            apiKey: setting.apiKey,
            baseURL: setting.endpoint || "https://api.openai.com/v1",
          })
        : undefined,
  };
}

function splitTextIntoChunks(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let i = 0;
  while (i < words.length) {
    const chunk = words.slice(i, i + CHUNK_SIZE).join(" ");
    if (chunk.trim()) chunks.push(chunk.trim());
    i += CHUNK_SIZE - CHUNK_OVERLAP;
  }
  return chunks;
}

async function generateEmbedding(
  config: EmbeddingConfig,
  text: string
): Promise<number[]> {
  const input = text.substring(0, 8000);

  if (config.provider === "google") {
    const base = (config.endpoint || "https://generativelanguage.googleapis.com/v1beta")
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/openai$/, "");
    const apiBase = /\/v1(beta|alpha)?$/.test(base) ? base : `${base}/v1beta`;
    const keyPool = getOrderedGeminiKeysForAttempt(config.apiKey);
    let lastErr: Error | null = null;

    for (let i = 0; i < keyPool.length; i++) {
      const currentKey = keyPool[i];
      const url = `${apiBase}/models/text-embedding-004:embedContent?key=${encodeURIComponent(currentKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "models/text-embedding-004",
          content: { parts: [{ text: input }] },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        lastErr = new Error(`Gemini embedding HTTP ${res.status}`);
        const rotated = markGeminiKeyFailure(currentKey, res.status, errText);
        if (rotated && i < keyPool.length - 1) continue;
        throw lastErr;
      }
      const data: any = await res.json();
      const values = data?.embedding?.values;
      if (!Array.isArray(values) || values.length === 0) {
        throw new Error("Gemini embedding returned empty vector");
      }
      markGeminiKeySuccess(currentKey);
      return values;
    }

    throw lastErr || new Error("No Gemini API key available for embeddings");
  }

  const response = await config.openaiClient!.embeddings.create({
    model: "text-embedding-3-small",
    input,
  });
  return response.data[0].embedding;
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0,
    normA = 0,
    normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function scrapeUrl(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.5",
    },
    signal: AbortSignal.timeout(15000),
    redirect: "follow",
  });

  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);

  const html = await response.text();
  const $ = cheerio.load(html);

  const metaDescription = $('meta[name="description"]').attr("content") || "";
  const title = $("title").text().trim();
  const ogDescription = $('meta[property="og:description"]').attr("content") || "";

  $("script, style, nav, footer, header, aside, noscript, iframe, svg, link, meta").remove();

  let mainContent = "";
  const selectors = ["main", "article", "[role='main']", ".content", ".main-content", "#content", "#main"];
  for (const sel of selectors) {
    const text = $(sel).text().replace(/\s+/g, " ").trim();
    if (text && text.length > 100) {
      mainContent = text;
      break;
    }
  }

  if (!mainContent || mainContent.length < 50) {
    mainContent = $("body").text().replace(/\s+/g, " ").trim();
  }

  let finalContent = mainContent;
  if (finalContent.length < 50 && (metaDescription || ogDescription || title)) {
    finalContent = [title, metaDescription, ogDescription, finalContent].filter(Boolean).join(". ");
  }

  return finalContent;
}

export async function processTrainingSource(sourceId: string): Promise<void> {
  const [source] = await db
    .select()
    .from(trainingSources)
    .where(eq(trainingSources.id, sourceId));

  if (!source) throw new Error("Source not found");

  await db
    .update(trainingSources)
    .set({ status: "processing", updatedAt: new Date() })
    .where(eq(trainingSources.id, sourceId));

  try {
    let content = source.content || "";

    if (source.type === "url" && source.url) {
      content = await scrapeUrl(source.url);
    }

    if (!content.trim()) {
      await db
        .update(trainingSources)
        .set({
          status: "error",
          errorMessage: "No content found",
          updatedAt: new Date(),
        })
        .where(eq(trainingSources.id, sourceId));
      return;
    }

    await db
      .update(trainingSources)
      .set({ content, updatedAt: new Date() })
      .where(eq(trainingSources.id, sourceId));

    const chunks = splitTextIntoChunks(content);

    const aiConfig = await getEmbeddingConfig(source.channelId);

    await db
      .delete(trainingChunks)
      .where(eq(trainingChunks.sourceId, sourceId));

    for (const chunkText of chunks) {
      let embedding = null;
      if (aiConfig) {
        try {
          embedding = await generateEmbedding(aiConfig, chunkText);
        } catch (err) {
          console.warn("Embedding generation failed for chunk, storing without embedding");
        }
      }

      await db.insert(trainingChunks).values({
        sourceId,
        siteId: source.siteId,
        content: chunkText,
        embedding,
        metadata: {
          sourceName: source.name,
          sourceType: source.type,
          sourceUrl: source.url,
        },
      });
    }

    await db
      .update(trainingSources)
      .set({
        status: "completed",
        chunkCount: chunks.length,
        updatedAt: new Date(),
      })
      .where(eq(trainingSources.id, sourceId));
  } catch (error: any) {
    console.error("Training source processing error:", error);
    await db
      .update(trainingSources)
      .set({
        status: "error",
        errorMessage: error.message?.substring(0, 500),
        updatedAt: new Date(),
      })
      .where(eq(trainingSources.id, sourceId));
  }
}

export async function generateQaEmbedding(
  qaId: string,
  channelId: string
): Promise<void> {
  const aiConfig = await getEmbeddingConfig(channelId);
  if (!aiConfig) return;

  const [qa] = await db
    .select()
    .from(trainingQaPairs)
    .where(eq(trainingQaPairs.id, qaId));

  if (!qa) return;

  try {
    const embedding = await generateEmbedding(
      aiConfig,
      `${qa.question} ${qa.answer}`
    );
    await db
      .update(trainingQaPairs)
      .set({ embedding, updatedAt: new Date() })
      .where(eq(trainingQaPairs.id, qaId));
  } catch (err) {
    console.warn("Q&A embedding generation failed:", err);
  }
}

export async function searchTrainingData(
  siteId: string,
  channelId: string,
  query: string,
  topK: number = 5
): Promise<{ chunks: string[]; qaPairs: Array<{ question: string; answer: string }> }> {
  const aiConfig = await getEmbeddingConfig(channelId);

  let queryEmbedding: number[] | null = null;
  if (aiConfig) {
    try {
      queryEmbedding = await generateEmbedding(aiConfig, query);
    } catch (err) {
      console.warn("Query embedding failed, falling back to text search");
    }
  }

  const allChunks = await db
    .select()
    .from(trainingChunks)
    .where(eq(trainingChunks.siteId, siteId));

  let rankedChunks: Array<{ content: string; score: number }>;

  if (
    queryEmbedding &&
    allChunks.some((c) => Array.isArray(c.embedding) && c.embedding.length === queryEmbedding!.length)
  ) {
    rankedChunks = allChunks
      .filter((c) => Array.isArray(c.embedding) && c.embedding.length === queryEmbedding!.length)
      .map((c) => ({
        content: c.content,
        score: cosineSimilarity(queryEmbedding!, c.embedding as number[]),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  } else {
    const queryWords = query.toLowerCase().split(/\s+/);
    rankedChunks = allChunks
      .map((c) => {
        const lower = c.content.toLowerCase();
        const score = queryWords.filter((w) => lower.includes(w)).length;
        return { content: c.content, score };
      })
      .filter((c) => c.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  const allQa = await db
    .select()
    .from(trainingQaPairs)
    .where(
      and(eq(trainingQaPairs.siteId, siteId), eq(trainingQaPairs.isActive, true))
    );

  let rankedQa: Array<{ question: string; answer: string; score: number }>;

  if (
    queryEmbedding &&
    allQa.some((q) => Array.isArray(q.embedding) && q.embedding.length === queryEmbedding!.length)
  ) {
    rankedQa = allQa
      .filter((q) => Array.isArray(q.embedding) && q.embedding.length === queryEmbedding!.length)
      .map((q) => ({
        question: q.question,
        answer: q.answer,
        score: cosineSimilarity(queryEmbedding!, q.embedding as number[]),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  } else {
    const queryLower = query.toLowerCase();
    rankedQa = allQa
      .map((q) => {
        const score =
          q.question.toLowerCase().includes(queryLower) ||
          queryLower.includes(q.question.toLowerCase())
            ? 1
            : 0;
        return { question: q.question, answer: q.answer, score };
      })
      .filter((q) => q.score > 0)
      .slice(0, 3);
  }

  return {
    chunks: rankedChunks.map((c) => c.content),
    qaPairs: rankedQa.map((q) => ({
      question: q.question,
      answer: q.answer,
    })),
  };
}

export async function getTrainingStats(siteId: string) {
  const sources = await db
    .select()
    .from(trainingSources)
    .where(eq(trainingSources.siteId, siteId));

  const chunksCount = await db
    .select({ count: sql<number>`count(*)` })
    .from(trainingChunks)
    .where(eq(trainingChunks.siteId, siteId));

  const qaCount = await db
    .select({ count: sql<number>`count(*)` })
    .from(trainingQaPairs)
    .where(eq(trainingQaPairs.siteId, siteId));

  return {
    sources,
    totalChunks: Number(chunksCount[0]?.count || 0),
    totalQaPairs: Number(qaCount[0]?.count || 0),
  };
}
