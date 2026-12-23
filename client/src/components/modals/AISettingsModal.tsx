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
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Save, CheckCircle2, AlertCircle, Sparkles, Eye, EyeOff } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

const aiSettingsSchema = z.object({
  provider: z.string().min(1, "Provider is required"),
  apiKey: z.string().min(1, "API Key is required"),
  model: z.string().min(1, "Model is required"),
  endpoint: z.string().url("Invalid endpoint URL"),
  temperature: z.number().min(0).max(2).default(0.7),
  maxTokens: z.number().min(1).default(2048),
  words: z
    .string()
    .optional()
    .transform((val) =>
      val
        ? val
            .split(",")
            .map((w) => w.trim())
            .filter((w) => w.length > 0)
        : []
    ),
  isActive: z.boolean().default(false),
});

export type AISettingsFormValues = z.infer<typeof aiSettingsSchema>;

const PROVIDER_DEFAULTS: Record<string, { model: string; endpoint: string }> = {
  openai: { model: "gpt-4o-mini", endpoint: "https://api.openai.com/v1" },
  google: {
    model: "gemini-2.5-flash",
    endpoint: "https://generativelanguage.googleapis.com/v1beta",
  },
  anthropic: {
    model: "claude-3-5-haiku-latest",
    endpoint: "https://api.anthropic.com/v1",
  },
};

const MODEL_OPTIONS: Record<string, { value: string; label: string }[]> = {
  openai: [
    { value: "gpt-4o-mini", label: "GPT-4o Mini (Fast & Affordable)" },
    { value: "gpt-4o", label: "GPT-4o (Best Quality)" },
    { value: "gpt-4.1-mini", label: "GPT-4.1 Mini" },
    { value: "gpt-3.5-turbo", label: "GPT-3.5 Turbo" },
  ],
  google: [
    { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Recommended)" },
    { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro (Best Reasoning)" },
    { value: "gemini-2.0-flash", label: "Gemini 2.0 Flash" },
    { value: "gemini-1.5-flash", label: "Gemini 1.5 Flash" },
    { value: "gemini-1.5-pro", label: "Gemini 1.5 Pro" },
  ],
  anthropic: [
    { value: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku" },
    { value: "claude-3-5-sonnet-latest", label: "Claude 3.5 Sonnet" },
    { value: "claude-3-opus-latest", label: "Claude 3 Opus" },
  ],
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingData?: Partial<AISettingsFormValues> & { id?: string };
  onSuccess?: () => void;
  activeChannel?: any;
}

export default function AISettingsModal({
  open,
  onOpenChange,
  existingData,
  onSuccess,
  activeChannel
}: Readonly<Props>) {
  const { toast } = useToast();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [useCustomModel, setUseCustomModel] = useState(false);
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors },
  } = useForm<AISettingsFormValues>({
    resolver: zodResolver(aiSettingsSchema),
    defaultValues: existingData || {
      provider: "google",
      apiKey: "",
      model: "gemini-2.5-flash",
      endpoint: "https://generativelanguage.googleapis.com/v1beta",
      temperature: 0.7,
      maxTokens: 2048,
      isActive: true,
    },
  });

  useEffect(() => {
    if (!open) return;
    setTestResult(null);
    if (existingData) {
      reset({
        provider: existingData.provider || "google",
        apiKey: existingData.apiKey || "",
        model: existingData.model || "gemini-2.5-flash",
        endpoint:
          existingData.endpoint ||
          PROVIDER_DEFAULTS[existingData.provider || "google"]?.endpoint ||
          "https://generativelanguage.googleapis.com/v1beta",
        temperature: existingData.temperature ?? 0.7,
        maxTokens: existingData.maxTokens ?? 2048,
        words: (existingData.words as any) ?? "",
        isActive: existingData.isActive ?? true,
      });
    } else {
      reset({
        provider: "google",
        apiKey: "",
        model: "gemini-2.5-flash",
        endpoint: "https://generativelanguage.googleapis.com/v1beta",
        temperature: 0.7,
        maxTokens: 2048,
        words: "" as any,
        isActive: true,
      });
    }
  }, [open, existingData, reset]);

  const handleProviderChange = (newProvider: string) => {
    setValue("provider", newProvider);
    setTestResult(null);
    const defaults = PROVIDER_DEFAULTS[newProvider];
    if (defaults) {
      setValue("model", defaults.model);
      setValue("endpoint", defaults.endpoint);
    }
    setUseCustomModel(false);
  };

  const handleTestConnection = async () => {
    const values = watch();
    if (!values.apiKey) {
      toast({
        title: "API Key Required",
        description: "Enter an API key before testing the connection.",
        variant: "destructive",
      });
      return;
    }
    setIsTesting(true);
    setTestResult(null);
    try {
      const res = await apiRequest("POST", "/api/ai-settings/test", {
        provider: values.provider,
        apiKey: values.apiKey,
        model: values.model,
        endpoint: values.endpoint,
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setTestResult({
          ok: true,
          message: `Connected to ${data.provider} (${data.model})`,
        });
      } else {
        setTestResult({
          ok: false,
          message: data.error || "Connection test failed",
        });
      }
    } catch (err: any) {
      setTestResult({
        ok: false,
        message: err?.message || "Connection test failed",
      });
    } finally {
      setIsTesting(false);
    }
  };


  const onSubmit = async (values: AISettingsFormValues) => {
    try {
      setIsSubmitting(true);
      const method = existingData?.id ? "PUT" : "POST";
      const url = existingData?.id
        ? `/api/ai-settings/${existingData.id}`
        : "/api/ai-settings";

      const res = await apiRequest(method as "POST" | "PUT", url, {
        ...values,
        channelId: activeChannel?.id || null,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error || "Unable to save AI settings.");
      }
      toast({
        title: "Saved",
        description: "AI settings updated successfully.",
      });
      onOpenChange(false);
      onSuccess?.();
    } catch (err: any) {
      toast({
        title: "Error",
        description: err?.message || "Unable to save AI settings. Try again.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const form = watch();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {existingData?.id ? "Edit AI Settings" : "Create AI Settings"}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 mt-4">
          {/* 2-column grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Provider */}
            <div className="space-y-2">
              <Label>Provider</Label>
              <Select
                onValueChange={handleProviderChange}
                value={form.provider}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select provider" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="google">Google Gemini</SelectItem>
                  <SelectItem value="openai">OpenAI</SelectItem>
                  <SelectItem value="anthropic">Anthropic (Claude)</SelectItem>
                </SelectContent>
              </Select>
              {errors.provider && (
                <p className="text-red-500 text-sm">
                  {errors.provider.message}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>API Key (comma-separated keys supported for Gemini round-robin)</Label>
              <div className="relative">
                <Input
                  type={showKey ? "text" : "password"}
                  className="pr-10"
                  placeholder="AIza... or key1,key2,key3"
                  {...register("apiKey")}
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                >
                  {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {errors.apiKey && (
                <p className="text-red-500 text-sm">{errors.apiKey.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Model</Label>
                <button
                  type="button"
                  onClick={() => setUseCustomModel((prev) => !prev)}
                  className="text-xs text-primary hover:underline"
                >
                  {useCustomModel ? "Choose from list" : "Custom model ID"}
                </button>
              </div>
              {useCustomModel ? (
                <Input
                  placeholder={
                    form.provider === "google"
                      ? "e.g. gemini-2.5-flash"
                      : "e.g. gpt-4o-mini"
                  }
                  {...register("model")}
                />
              ) : (
                <Select
                  onValueChange={(v) => setValue("model", v)}
                  value={form.model}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select model" />
                  </SelectTrigger>
                  <SelectContent>
                    {(MODEL_OPTIONS[form.provider] || MODEL_OPTIONS.google).map(
                      (m) => (
                        <SelectItem key={m.value} value={m.value}>
                          {m.label}
                        </SelectItem>
                      )
                    )}
                  </SelectContent>
                </Select>
              )}
              {errors.model && (
                <p className="text-red-500 text-sm">{errors.model.message}</p>
              )}
            </div>

            <Field
              label="Endpoint"
              register={register("endpoint")}
              error={errors.endpoint?.message}
            />

            <Field
              label="Temperature"
              type="number"
              step="0.1"
              register={register("temperature", { valueAsNumber: true })}
              error={errors.temperature?.message}
            />

            <Field
              label="Max Tokens"
              type="number"
              register={register("maxTokens", { valueAsNumber: true })}
              error={errors.maxTokens?.message}
            />
          </div>

          {/* Trigger Words - full width */}
          <div className="space-y-2">
            <Label>Trigger Words</Label>
            <p className="text-xs text-gray-500 mb-1">
              Enter comma-separated trigger words or phrases (e.g. "hello,
              start, ai").
            </p>
            <Input placeholder="e.g. hello, start, ai" {...register("words")} />
            {errors.words && (
              <p className="text-red-500 text-sm">{errors.words.message}</p>
            )}
          </div>

          {/* Active Toggle */}
          <div className="flex items-center justify-between pt-2">
            <Label>Active</Label>
            <Switch
              checked={form.isActive}
              onCheckedChange={(v) => setValue("isActive", v)}
            />
          </div>

          {testResult && (
            <div
              className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${
                testResult.ok
                  ? "bg-green-50 border-green-200 text-green-800"
                  : "bg-red-50 border-red-200 text-red-800"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          {/* Buttons */}
          <div className="flex flex-wrap justify-between gap-3 pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={handleTestConnection}
              disabled={isTesting}
            >
              {isTesting ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 mr-2" />
              )}
              {isTesting ? "Testing..." : "Test Connection"}
            </Button>

            <div className="flex space-x-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Save className="w-4 h-4 mr-2" />
                )}
                {isSubmitting ? "Saving..." : "Save Settings"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  type = "text",
  step,
  register,
  error,
}: Readonly<{
  label: string;
  type?: string;
  step?: string;
  register: any;
  error?: string;
}>) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Input type={type} step={step} {...register} />
      {error && <p className="text-red-500 text-sm">{error}</p>}
    </div>
  );
}
