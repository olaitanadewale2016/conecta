import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  ShieldCheck,
  Radio,
  Server,
  Cloud,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Save,
  Sparkles,
} from "lucide-react";

type ProviderOption = "baileys" | "evolution" | "waha" | "cloud_api";

interface ProviderSettingsData {
  activeProvider: ProviderOption;
  baseUrl: string;
  apiKey: string;
  webhookSecret: string;
  allowPerChannelOverride: boolean;
  enableWarmupMode: boolean;
  enableTypingSimulation: boolean;
  enableSchedulingJitter: boolean;
  maxDailyStatusPostsPerUser: number;
  maxDailyMessagesPerSession: number;
  minStatusIntervalMinutes: number;
  campaignSendDelayMinMs: number;
  campaignSendDelayMaxMs: number;
  cooldownEveryNMessages: number;
  cooldownPauseSeconds: number;
  quietHoursStart: string;
  quietHoursEnd: string;
  isEnabled: boolean;
}

const PROVIDER_CARDS: {
  key: ProviderOption;
  title: string;
  badge: string;
  description: string;
  icon: any;
  needsServer: boolean;
}[] = [
  {
    key: "baileys",
    title: "Built-In Baileys",
    badge: "Active Default",
    description:
      "Runs inside WhatsWay with zero extra server or Docker. Supports Status posting, QR pairing, encrypted Postgres auth, and anti-ban warm-up safeguards.",
    icon: Radio,
    needsServer: false,
  },
  {
    key: "evolution",
    title: "Evolution API v2",
    badge: "Free • Docker",
    description:
      "Self-hosted REST gateway for high-scale multi-tenant Status posting and messaging via QR pairing.",
    icon: Server,
    needsServer: true,
  },
  {
    key: "waha",
    title: "WAHA Core",
    badge: "Free • 1 Session",
    description:
      "Lightweight Docker HTTP API for single-number Status posting and messaging.",
    icon: Server,
    needsServer: true,
  },
  {
    key: "cloud_api",
    title: "Official Meta Cloud API",
    badge: "Switch Back",
    description:
      "Standard official WhatsApp Business API for templates and bulk blasts. Automatically pauses Status posting without deleting schedules.",
    icon: Cloud,
    needsServer: false,
  },
];

export default function StatusGatewaySettings() {
  const { toast } = useToast();
  const [form, setForm] = useState<ProviderSettingsData>({
    activeProvider: "baileys",
    baseUrl: "",
    apiKey: "",
    webhookSecret: "",
    allowPerChannelOverride: true,
    enableWarmupMode: true,
    enableTypingSimulation: true,
    enableSchedulingJitter: true,
    maxDailyStatusPostsPerUser: 18,
    maxDailyMessagesPerSession: 400,
    minStatusIntervalMinutes: 40,
    campaignSendDelayMinMs: 3500,
    campaignSendDelayMaxMs: 8500,
    cooldownEveryNMessages: 20,
    cooldownPauseSeconds: 45,
    quietHoursStart: "22:30",
    quietHoursEnd: "06:00",
    isEnabled: true,
  });
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["/api/admin/status-provider"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/status-provider");
      return res.json();
    },
  });

  useEffect(() => {
    if (data?.data) {
      setForm((prev) => ({ ...prev, ...data.data }));
    }
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: async (payload: ProviderSettingsData) => {
      const res = await apiRequest("PUT", "/api/admin/status-provider", payload);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save settings");
      return json;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/status-provider"] });
      toast({
        title: "WhatsApp Engine Saved",
        description: `Active engine set to ${form.activeProvider.replace("_", " ").toUpperCase()}.`,
      });
    },
    onError: (err: any) => {
      toast({
        title: "Save Failed",
        description: err?.message || "Could not update WhatsApp engine settings.",
        variant: "destructive",
      });
    },
  });

  const testMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/status-provider/test", {
        activeProvider: form.activeProvider,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey,
      });
      return res.json();
    },
    onSuccess: (json) => {
      setTestResult({ ok: Boolean(json.ok), message: json.message || "OK" });
    },
    onError: (err: any) => {
      setTestResult({ ok: false, message: err?.message || "Connection test failed" });
    },
  });

  const selectedCard = PROVIDER_CARDS.find((c) => c.key === form.activeProvider);

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading WhatsApp engine settings...
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                <Radio className="w-5 h-5 text-emerald-600" />
                WhatsApp Engine & Status Provider
              </CardTitle>
              <CardDescription className="mt-1">
                Use <strong>Built-In Baileys</strong> (no external server) for automated
                WhatsApp Status posting and messaging, or switch back to the{" "}
                <strong>Official Meta Cloud API</strong> at any time.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="engine-enabled" className="text-sm text-muted-foreground">
                Status Engine Enabled
              </Label>
              <Switch
                id="engine-enabled"
                checked={form.isEnabled}
                onCheckedChange={(v) => setForm((p) => ({ ...p, isEnabled: v }))}
              />
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {PROVIDER_CARDS.map((card) => {
              const Icon = card.icon;
              const active = form.activeProvider === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => {
                    setForm((p) => ({ ...p, activeProvider: card.key }));
                    setTestResult(null);
                  }}
                  className={`text-left p-4 rounded-lg border-2 transition-all ${
                    active
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-primary/40 bg-card"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2">
                      <Icon className={`w-4 h-4 ${active ? "text-primary" : "text-muted-foreground"}`} />
                      <span className="font-semibold text-sm text-foreground">{card.title}</span>
                    </div>
                    <Badge variant={active ? "default" : "secondary"} className="text-[11px]">
                      {card.badge}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {card.description}
                  </p>
                </button>
              );
            })}
          </div>

          {selectedCard?.needsServer && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 rounded-lg border bg-muted/40">
              <div className="space-y-2">
                <Label>Gateway Base URL</Label>
                <Input
                  placeholder={
                    form.activeProvider === "evolution"
                      ? "https://evolution.yourdomain.com"
                      : "https://waha.yourdomain.com"
                  }
                  value={form.baseUrl}
                  onChange={(e) => setForm((p) => ({ ...p, baseUrl: e.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label>Gateway API Key</Label>
                <Input
                  type="password"
                  placeholder="Enter API key"
                  value={form.apiKey}
                  onChange={(e) => setForm((p) => ({ ...p, apiKey: e.target.value }))}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between p-3 rounded-lg border bg-muted/30">
            <div>
              <p className="text-sm font-medium">Allow Per-Channel Override</p>
              <p className="text-xs text-muted-foreground">
                Let specific channels stay on Official Cloud API while others use Baileys.
              </p>
            </div>
            <Switch
              checked={form.allowPerChannelOverride}
              onCheckedChange={(v) => setForm((p) => ({ ...p, allowPerChannelOverride: v }))}
            />
          </div>

          {testResult && (
            <div
              className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${
                testResult.ok
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : "bg-red-50 border-red-200 text-red-800"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            Anti-Flag & Account Safety Guardrails
          </CardTitle>
          <CardDescription>
            Protects QR-linked Baileys/Evolution/WAHA accounts from robotic patterns. While no
            unofficial client can guarantee zero ban risk if abused for spam, these safeguards keep
            activity organic and safe.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="flex items-center justify-between p-3 rounded-lg border">
              <div>
                <p className="text-sm font-medium">Account Warm-Up Ramp</p>
                <p className="text-xs text-muted-foreground">Gradually scales daily limits over 30 days</p>
              </div>
              <Switch
                checked={form.enableWarmupMode}
                onCheckedChange={(v) => setForm((p) => ({ ...p, enableWarmupMode: v }))}
              />
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg border">
              <div>
                <p className="text-sm font-medium">Typing Simulation</p>
                <p className="text-xs text-muted-foreground">Shows composing indicator before replies</p>
              </div>
              <Switch
                checked={form.enableTypingSimulation}
                onCheckedChange={(v) => setForm((p) => ({ ...p, enableTypingSimulation: v }))}
              />
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg border">
              <div>
                <p className="text-sm font-medium">Scheduling Jitter (±4m)</p>
                <p className="text-xs text-muted-foreground">Avoids robotic :00:00 posting spikes</p>
              </div>
              <Switch
                checked={form.enableSchedulingJitter}
                onCheckedChange={(v) => setForm((p) => ({ ...p, enableSchedulingJitter: v }))}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs">Max Status Posts / Day</Label>
              <Input
                type="number"
                min={1}
                max={50}
                value={form.maxDailyStatusPostsPerUser}
                onChange={(e) =>
                  setForm((p) => ({ ...p, maxDailyStatusPostsPerUser: Number(e.target.value) || 1 }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Min Status Interval (min)</Label>
              <Input
                type="number"
                min={5}
                max={720}
                value={form.minStatusIntervalMinutes}
                onChange={(e) =>
                  setForm((p) => ({ ...p, minStatusIntervalMinutes: Number(e.target.value) || 5 }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Max DMs / Day (Mature)</Label>
              <Input
                type="number"
                min={10}
                max={2000}
                value={form.maxDailyMessagesPerSession}
                onChange={(e) =>
                  setForm((p) => ({ ...p, maxDailyMessagesPerSession: Number(e.target.value) || 10 }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Cooldown Every N Msgs</Label>
              <Input
                type="number"
                min={5}
                max={200}
                value={form.cooldownEveryNMessages}
                onChange={(e) =>
                  setForm((p) => ({ ...p, cooldownEveryNMessages: Number(e.target.value) || 5 }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs">Quiet Hours Start</Label>
              <Input
                type="time"
                value={form.quietHoursStart}
                onChange={(e) => setForm((p) => ({ ...p, quietHoursStart: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Quiet Hours End</Label>
              <Input
                type="time"
                value={form.quietHoursEnd}
                onChange={(e) => setForm((p) => ({ ...p, quietHoursEnd: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Send Delay Min (ms)</Label>
              <Input
                type="number"
                min={1000}
                step={500}
                value={form.campaignSendDelayMinMs}
                onChange={(e) =>
                  setForm((p) => ({ ...p, campaignSendDelayMinMs: Number(e.target.value) || 1000 }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Send Delay Max (ms)</Label>
              <Input
                type="number"
                min={1500}
                step={500}
                value={form.campaignSendDelayMaxMs}
                onChange={(e) =>
                  setForm((p) => ({ ...p, campaignSendDelayMaxMs: Number(e.target.value) || 1500 }))
                }
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t">
            <Button
              type="button"
              variant="secondary"
              onClick={() => testMutation.mutate()}
              disabled={testMutation.isPending}
            >
              {testMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 mr-2" />
              )}
              Test Engine
            </Button>

            <Button
              type="button"
              onClick={() => saveMutation.mutate(form)}
              disabled={saveMutation.isPending}
            >
              {saveMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              Save Engine Settings
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
