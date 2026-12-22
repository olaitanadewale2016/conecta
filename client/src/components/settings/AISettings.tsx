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

import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Brain, Sparkles, SlidersHorizontal, CheckCircle2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loading } from "@/components/ui/loading";
import { apiRequest, queryClient } from "@/lib/queryClient";
import AITrainingPanel from "@/pages/widget-builder/AITrainingPanel";
import AISettingsModal from "@/components/modals/AISettingsModal";
import { useChannelContext } from "@/contexts/channel-context";
import { useAuth } from "@/contexts/auth-context";

const defaultConfig = {
  aiTone: "professional",
  aiMaxResponseLength: 500,
  aiFallbackMessage: "I'm sorry, I couldn't find an answer to your question. Let me connect you with a team member who can help.",
  systemPrompt: "",
  trainFromKB: false,
  escalationRules: {
    enabled: false,
    maxAttempts: 3,
    triggerPhrases: [] as string[],
    escalationMessage: "Let me connect you with a human agent who can better assist you.",
  },
};

export default function AISettings(): JSX.Element {
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "superadmin";
  const { selectedChannel } = useChannelContext();
  const channelId = selectedChannel?.id;
  const [modalOpen, setModalOpen] = useState(false);

  const { data: globalAISettings = [], refetch: refetchGlobalAI } = useQuery<any[]>({
    queryKey: ["/api/ai-settings"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/ai-settings");
      if (!res.ok) return [];
      return res.json();
    },
    enabled: isSuperAdmin,
  });

  const activePlatformAI =
    globalAISettings.find((s) => !s.channelId && s.isActive) ||
    globalAISettings.find((s) => !s.channelId) ||
    globalAISettings.find((s) => s.isActive) ||
    globalAISettings[0] ||
    null;

  const { data: activeSite, isLoading: isLoadingSite } = useQuery({
    queryKey: ["/api/active-site", channelId],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/active-site?channelId=${channelId}`);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!channelId,
  });

  const [trainingConfig, setTrainingConfig] = useState(defaultConfig);

  useEffect(() => {
    if (activeSite) {
      const stored = activeSite.widgetConfig || activeSite.aiTrainingConfig || {};
      setTrainingConfig({
        aiTone: stored.aiTone || defaultConfig.aiTone,
        aiMaxResponseLength: stored.aiMaxResponseLength || defaultConfig.aiMaxResponseLength,
        aiFallbackMessage: stored.aiFallbackMessage || defaultConfig.aiFallbackMessage,
        systemPrompt: stored.systemPrompt || defaultConfig.systemPrompt,
        trainFromKB: stored.trainFromKB ?? defaultConfig.trainFromKB,
        escalationRules: {
          ...defaultConfig.escalationRules,
          ...(stored.escalationRules || {}),
        },
      });
    }
  }, [activeSite]);

  const handleTrainingConfigUpdate = (key: string, value: any) => {
    setTrainingConfig(prev => ({ ...prev, [key]: value }));
  };

  const superAdminCard = isSuperAdmin ? (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center text-base sm:text-lg">
              <Sparkles className="w-5 h-5 mr-2 text-primary" />
              Platform AI Provider & API Key (SaaS Global)
            </CardTitle>
            <CardDescription className="mt-1">
              Manage the single global Gemini, OpenAI, or Anthropic API key used by all users across
              Status Studio, Bible Verse automation, Inbox auto-replies, and Chatbots. Users never
              need to enter their own AI key.
            </CardDescription>
          </div>
          <Button onClick={() => setModalOpen(true)}>
            <SlidersHorizontal className="w-4 h-4 mr-2" />
            {activePlatformAI ? "Edit AI Config" : "Configure AI Key"}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {activePlatformAI ? (
          <div className="flex flex-wrap items-center gap-3 p-3.5 rounded-lg border bg-muted/30">
            <Badge variant={activePlatformAI.isActive ? "default" : "secondary"}>
              {activePlatformAI.isActive ? (
                <><CheckCircle2 className="w-3 h-3 mr-1" /> Active</>
              ) : (
                "Inactive"
              )}
            </Badge>
            <span className="text-sm font-semibold capitalize">
              {activePlatformAI.provider === "google" ? "Google Gemini" : activePlatformAI.provider}
            </span>
            <Badge variant="outline">{activePlatformAI.model}</Badge>
            <span className="text-xs text-muted-foreground ml-auto">
              API Key configured • Protected (hidden from tenants)
            </span>
          </div>
        ) : (
          <div className="p-3.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-sm flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              No platform AI key configured yet. Click <strong>Configure AI Key</strong> to add
              your Google Gemini or OpenAI key for all users.
            </span>
          </div>
        )}
      </CardContent>
      <AISettingsModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        existingData={
          activePlatformAI
            ? {
                id: activePlatformAI.id,
                provider: activePlatformAI.provider,
                apiKey: activePlatformAI.apiKey,
                model: activePlatformAI.model,
                endpoint: activePlatformAI.endpoint,
                temperature: Number(activePlatformAI.temperature ?? 0.7),
                maxTokens: Number(activePlatformAI.maxTokens ?? 2048),
                isActive: Boolean(activePlatformAI.isActive),
                words: Array.isArray(activePlatformAI.words)
                  ? activePlatformAI.words.join(", ")
                  : "",
              }
            : undefined
        }
        activeChannel={null}
        onSuccess={() => {
          void refetchGlobalAI();
          queryClient.invalidateQueries({ queryKey: ["/api/ai-settings"] });
        }}
      />
    </Card>
  ) : null;

  if (!channelId || isLoadingSite) {
    return (
      <div className="space-y-6">
        {superAdminCard}
        {channelId ? (
          <Card>
            <CardContent className="p-6 flex flex-col items-center">
              <Loading />
              <p className="text-gray-500 text-sm mt-2">Loading AI training settings...</p>
            </CardContent>
          </Card>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {superAdminCard}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center text-base sm:text-lg">
            <Brain className="w-5 h-5 mr-2 text-indigo-600" />
            AI Training & Knowledge Base
          </CardTitle>
          <CardDescription>
            Train your AI assistant with custom data, Q&A pairs, and configure behavior. This training data is shared across the chat widget and team inbox.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AITrainingPanel
            config={trainingConfig as any}
            updateConfig={handleTrainingConfigUpdate}
            siteId={activeSite?.id}
            channelId={channelId}
          />
        </CardContent>
      </Card>
    </div>
  );
}
