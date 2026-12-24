import { useState, useEffect } from "react";
import { useAuth } from "@/contexts/auth-context";
import { useQuery, useMutation } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import Header from "@/components/layout/header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  Sparkles,
  Send,
  Clock,
  Calendar,
  BookOpen,
  QrCode,
  ShieldCheck,
  Plus,
  Trash2,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  Unplug,
  Radio,
  Pencil,
} from "lucide-react";
import {
  BIBLE_BOOK_NAMES,
  formatBibleRef,
  getBibleProgress,
  getChapterCount,
  getNextBibleVerse,
  getVerseCount,
} from "@shared/bible-canon";

const STATUS_COLORS = [
  "#075E54", // WhatsApp Green
  "#128C7E", // Dark Green
  "#25D366", // Light Green
  "#34B7F1", // Blue
  "#075EAA", // Dark Blue
  "#6A5ACD", // Purple
  "#E91E63", // Pink
  "#E53935", // Red
  "#FF9800", // Orange
  "#FFC107", // Yellow
  "#000000", // Black
  "#424242", // Dark Grey
];

const SAMPLE_BIBLE_PREVIEW = `✝ *Daily Word* • Psalm 23:1 (KJV)

“The LORD is my shepherd; I shall not want.”

━━━━━━━━ ✝ ━━━━━━━━

“Olúwa ni olùṣọ́-àgùntàn mi; èmi kì yóò ṣe aláìní.”
_(Yoruba — Bibeli Mímọ́)_`;

export default function StatusStudio() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("compose");
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [seriesDialogOpen, setSeriesDialogOpen] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<string | null>(null);
  const [previewModal, setPreviewModal] = useState<{ title: string; text: string; bg: string } | null>(null);
  const [populateCount, setPopulateCount] = useState("4");
  const [editingTimePostId, setEditingTimePostId] = useState<string | null>(null);
  const [editingTimeValue, setEditingTimeValue] = useState("");

  // Composer state
  const [contentText, setContentText] = useState("");
  const [backgroundColor, setBackgroundColor] = useState(STATUS_COLORS[0]);
  const [mediaType, setMediaType] = useState<"text" | "image" | "video">("text");
  const [mediaUrl, setMediaUrl] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"now" | "schedule">("now");
  const [scheduledFor, setScheduledFor] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const { user } = useAuth();
  const canUseBibleStatus =
    user?.role === "superadmin" ||
    (Array.isArray((user as any)?.permissions) &&
      (user as any).permissions.includes("status:bible"));

  const [aiCategory, setAiCategory] = useState(
    canUseBibleStatus ? "bible_bilingual" : "business"
  );

  // Series form state
  const [seriesForm, setSeriesForm] = useState({
    name: "Daily Bilingual Bible Verses",
    category: "bible_bilingual",
    postsPerDay: 3,
    scheduleMode: "even_window",
    windowStart: "07:00",
    windowEnd: "21:00",
    fixedTimesText: "07:00, 13:00, 19:00",
    timezone: "Africa/Lagos",
    bibleVersion: "KJV",
    bibleMode: "sequential",
    startBook: "Genesis",
    startChapter: 1,
    startVerse: 1,
    translationLanguage: "Yoruba",
    headerLabel: "Daily Word",
    separatorStyle: "━━━━━━━━ ✝ ━━━━━━━━",
    footerText: "",
    includeReflection: false,
    naturalMixEnabled: true,
    engagementPromptEvery: 3,
    dailyVarianceEnabled: true,
    engagementPreset: "active",
    prompt: "",
    autoPublish: true,
  });

  const openCreateSeriesDialog = () => {
    setEditingSeriesId(null);
    setSeriesForm({
      name: "Daily Bilingual Bible Verses",
      category: "bible_bilingual",
      postsPerDay: 12,
      scheduleMode: "even_window",
      windowStart: "06:30",
      windowEnd: "22:00",
      fixedTimesText: "07:00, 10:00, 13:00, 16:00, 19:00, 21:00",
      timezone: "Africa/Lagos",
      bibleVersion: "KJV",
      bibleMode: "sequential",
      startBook: "Genesis",
      startChapter: 1,
      startVerse: 1,
      translationLanguage: "Yoruba",
      headerLabel: "Daily Word",
      separatorStyle: "━━━━━━━━ ✝ ━━━━━━━━",
      footerText: "",
      includeReflection: false,
      naturalMixEnabled: true,
      engagementPromptEvery: 3,
      dailyVarianceEnabled: true,
      engagementPreset: "active",
      prompt: "",
      autoPublish: true,
    });
    setSeriesDialogOpen(true);
  };

  const openEditSeriesDialog = (s: any) => {
    const cfg = s.contentConfig || {};
    const cur = cfg.currentPosition || cfg.startPosition || { book: "Genesis", chapter: 1, verse: 1 };
    setEditingSeriesId(s.id);
    setSeriesForm({
      name: s.name || "Daily Bilingual Bible Verses",
      category: s.category || "bible_bilingual",
      postsPerDay: s.postsPerDay || 6,
      scheduleMode: s.scheduleMode || "even_window",
      windowStart: s.windowStart || "06:30",
      windowEnd: s.windowEnd || "22:00",
      fixedTimesText: Array.isArray(s.fixedTimes) && s.fixedTimes.length ? s.fixedTimes.join(", ") : "07:00, 13:00, 19:00",
      timezone: s.timezone || "Africa/Lagos",
      bibleVersion: cfg.bibleVersion || "KJV",
      bibleMode: cfg.bibleMode || "sequential",
      startBook: cur.book || "Genesis",
      startChapter: Number(cur.chapter) || 1,
      startVerse: Number(cur.verse) || 1,
      translationLanguage: cfg.translationLanguage || "Yoruba",
      headerLabel: cfg.headerLabel || "Daily Word",
      separatorStyle: cfg.separatorStyle || "━━━━━━━━ ✝ ━━━━━━━━",
      footerText: cfg.footerText || "",
      includeReflection: Boolean(cfg.includeReflection),
      naturalMixEnabled: cfg.naturalMixEnabled !== false,
      engagementPromptEvery: Number(cfg.engagementPromptEvery ?? 3),
      dailyVarianceEnabled: cfg.dailyVarianceEnabled !== false,
      engagementPreset: cfg.engagementPreset || "custom",
      prompt: cfg.prompt || "",
      autoPublish: cfg.autoPublish !== false,
    });
    setSeriesDialogOpen(true);
  };

  const selectedBookChapterCount = getChapterCount(seriesForm.startBook) || 1;
  const selectedChapterVerseCount =
    getVerseCount(seriesForm.startBook, seriesForm.startChapter) || 1;
  const formBibleProgress = getBibleProgress({
    book: seriesForm.startBook,
    chapter: seriesForm.startChapter,
    verse: seriesForm.startVerse,
  });
  const formNextPreview = getNextBibleVerse(formBibleProgress.cursor);

  const { data: engineRes } = useQuery({
    queryKey: ["/api/admin/status-provider"],
    queryFn: async () => (await apiRequest("GET", "/api/admin/status-provider")).json(),
  });
  const engineSettings = engineRes?.data;

  const { data: sessionsRes, refetch: refetchSessions } = useQuery({
    queryKey: ["/api/status/sessions"],
    queryFn: async () => (await apiRequest("GET", "/api/status/sessions")).json(),
    refetchInterval: qrDialogOpen ? 3000 : 15000,
  });
  const sessions: any[] = sessionsRes?.data || [];
  const primarySession = sessions[0] || null;

  const { data: seriesRes } = useQuery({
    queryKey: ["/api/status/series"],
    queryFn: async () => (await apiRequest("GET", "/api/status/series")).json(),
  });
  const seriesList: any[] = seriesRes?.data || [];

  const { data: postsRes } = useQuery({
    queryKey: ["/api/status/posts"],
    queryFn: async () => (await apiRequest("GET", "/api/status/posts")).json(),
    refetchInterval: 20000,
  });
  const posts: any[] = postsRes?.data || [];
  const queuedPosts = posts
    .filter((p) => p.status === "scheduled" || p.status === "draft" || p.status === "posting")
    .sort((a, b) => {
      const ta = a.scheduledFor ? new Date(a.scheduledFor).getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.scheduledFor ? new Date(b.scheduledFor).getTime() : Number.MAX_SAFE_INTEGER;
      return ta - tb;
    });
  const historyPosts = posts.filter((p) => p.status === "posted" || p.status === "failed" || p.status === "cancelled");

  // Auto-close QR dialog once connected
  useEffect(() => {
    if (qrDialogOpen && primarySession?.status === "connected") {
      setQrDialogOpen(false);
      toast({
        title: "WhatsApp Connected!",
        description: `Paired safely${primarySession.phoneNumber ? ` (+${primarySession.phoneNumber})` : ""} with anti-ban warm-up enabled.`,
      });
    }
  }, [qrDialogOpen, primarySession?.status]);

  const connectMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/status/sessions/connect", {
        sessionId: primarySession?.id,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to start session");
      return json;
    },
    onSuccess: () => {
      setQrDialogOpen(true);
      void refetchSessions();
    },
    onError: (err: any) => {
      toast({
        title: "Connection Error",
        description: err?.message,
        variant: "destructive",
      });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/status/sessions/${id}/disconnect`, {});
      return res.json();
    },
    onSuccess: () => {
      void refetchSessions();
      toast({ title: "Disconnected", description: "WhatsApp session unlinked." });
    },
  });

  const aiDraftMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/status/posts/generate-ai", {
        prompt:
          aiPrompt ||
          (aiCategory === "bible_bilingual"
            ? "Pick an encouraging Bible verse for today."
            : "Write a short engaging WhatsApp status."),
        category: aiCategory,
        translationLanguage: "Yoruba",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to generate draft");
      return json;
    },
    onSuccess: (json) => {
      setContentText(json.data.text);
      toast({ title: "Draft Generated", description: "Review or edit before posting." });
    },
    onError: (err: any) => {
      toast({
        title: "AI Generation Failed",
        description: err?.message,
        variant: "destructive",
      });
    },
  });

  const createPostMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/status/posts", {
        sessionId: primarySession?.id,
        contentText,
        mediaType,
        mediaUrl: mediaType === "text" ? undefined : mediaUrl,
        backgroundColor,
        publishNow: scheduleMode === "now",
        scheduledFor: scheduleMode === "schedule" && scheduledFor ? new Date(scheduledFor).toISOString() : undefined,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to publish status");
      return json;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/status/posts"] });
      setContentText("");
      setMediaUrl("");
      setScheduledFor("");
      toast({
        title: scheduleMode === "now" ? "Status Published!" : "Status Scheduled!",
        description:
          scheduleMode === "now"
            ? "Your WhatsApp Status update has been posted."
            : "Added to your safe scheduled queue.",
      });
    },
    onError: (err: any) => {
      toast({
        title: "Status Failed",
        description: err?.message,
        variant: "destructive",
      });
    },
  });

  const saveSeriesMutation = useMutation({
    mutationFn: async () => {
      const fixedTimes = seriesForm.fixedTimesText
        .split(",")
        .map((t) => t.trim())
        .filter((t) => /^\d{2}:\d{2}$/.test(t));

      const isBible =
        seriesForm.category === "bible_bilingual" ||
        seriesForm.category === "bible_single";
      const position = {
        book: seriesForm.startBook,
        chapter: Number(seriesForm.startChapter),
        verse: Number(seriesForm.startVerse),
      };

      const body = {
        sessionId: primarySession?.id,
        name: seriesForm.name,
        category: seriesForm.category,
        postsPerDay: Number(seriesForm.postsPerDay),
        scheduleMode: seriesForm.scheduleMode,
        windowStart: seriesForm.windowStart,
        windowEnd: seriesForm.windowEnd,
        fixedTimes,
        timezone: seriesForm.timezone,
        contentConfig: {
          bibleVersion: seriesForm.bibleVersion,
          bibleMode: seriesForm.bibleMode,
          ...(isBible
            ? {
                startPosition: position,
                currentPosition: position,
              }
            : {}),
          translationLanguage: seriesForm.translationLanguage,
          translationLabel:
            seriesForm.translationLanguage.toLowerCase() === "yoruba"
              ? "Yoruba — Bibeli Mímọ́"
              : seriesForm.translationLanguage,
          headerLabel: seriesForm.headerLabel,
          separatorStyle: seriesForm.separatorStyle,
          footerText: seriesForm.footerText,
          includeReflection: seriesForm.includeReflection,
          naturalMixEnabled: seriesForm.naturalMixEnabled,
          engagementPromptEvery: seriesForm.engagementPromptEvery,
          dailyVarianceEnabled: seriesForm.dailyVarianceEnabled,
          engagementPreset: seriesForm.engagementPreset,
          prompt: seriesForm.prompt,
          autoPublish: seriesForm.autoPublish,
        },
      };

      const res = editingSeriesId
        ? await apiRequest("PUT", `/api/status/series/${editingSeriesId}`, body)
        : await apiRequest("POST", "/api/status/series", body);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save series");
      return json;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/status/series"] });
      setSeriesDialogOpen(false);
      setEditingSeriesId(null);
      toast({
        title: editingSeriesId ? "Series Updated" : "Auto-Post Series Created",
        description:
          seriesForm.category.startsWith("bible") && seriesForm.bibleMode === "sequential"
            ? `Next verse set to ${formatBibleRef({
                book: seriesForm.startBook,
                chapter: seriesForm.startChapter,
                verse: seriesForm.startVerse,
              })}. Will advance continuously through chapters & books.`
            : "Daily slots will be scheduled automatically within your safe warm-up limits.",
      });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err?.message, variant: "destructive" });
    },
  });

  const toggleSeriesMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      const res = await apiRequest("PATCH", `/api/status/series/${id}/toggle`, { isActive });
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/status/series"] }),
  });

  const deleteSeriesMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/status/series/${id}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/status/series"] }),
  });

  const previewSeriesMutation = useMutation({
    mutationFn: async (series: any) => {
      const res = await apiRequest("POST", `/api/status/series/${series.id}/preview`, {});
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Preview failed");
      return { series, sample: json.data };
    },
    onSuccess: ({ series, sample }) => {
      setPreviewModal({
        title: `Preview: ${series.name}`,
        text: sample.text,
        bg: sample.backgroundColor || "#075E54",
      });
    },
    onError: (err: any) => {
      toast({ title: "Preview Failed", description: err?.message, variant: "destructive" });
    },
  });

  const publishNowMutation = useMutation({
    mutationFn: async (postId: string) => {
      const res = await apiRequest("POST", `/api/status/posts/${postId}/publish-now`, {});
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to publish");
      return json;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/status/posts"] });
      toast({ title: "Posted!", description: "Status published to WhatsApp." });
    },
    onError: (err: any) => {
      toast({ title: "Failed", description: err?.message, variant: "destructive" });
    },
  });

  const deletePostMutation = useMutation({
    mutationFn: async (postId: string) => {
      await apiRequest("DELETE", `/api/status/posts/${postId}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/status/posts"] }),
  });

  const populateQueueMutation = useMutation({
    mutationFn: async ({ seriesId, count }: { seriesId: string; count: number }) => {
      const res = await apiRequest("POST", `/api/status/series/${seriesId}/populate-queue`, { count });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to populate queue");
      return json;
    },
    onSuccess: (json) => {
      queryClient.invalidateQueries({ queryKey: ["/api/status/posts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/status/series"] });
      toast({
        title: "Queue populated",
        description: `Added ${json?.count || 0} upcoming status post(s) with scheduled times.`,
      });
      setActiveTab("queue");
    },
    onError: (err: any) => {
      toast({ title: "Could not populate queue", description: err?.message, variant: "destructive" });
    },
  });

  const reschedulePostMutation = useMutation({
    mutationFn: async ({ postId, scheduledFor }: { postId: string; scheduledFor: string }) => {
      const res = await apiRequest("PUT", `/api/status/posts/${postId}`, {
        scheduledFor: new Date(scheduledFor).toISOString(),
        status: "scheduled",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to update time");
      return json;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/status/posts"] });
      setEditingTimePostId(null);
      setEditingTimeValue("");
      toast({ title: "Time updated", description: "Scheduled time saved." });
    },
    onError: (err: any) => {
      toast({ title: "Failed", description: err?.message, variant: "destructive" });
    },
  });

  const toDateTimeLocalValue = (iso?: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const isCloudApiMode = engineSettings?.activeProvider === "cloud_api";

  return (
    <div className="flex-1 min-h-screen bg-background">
      <Header
        title="WhatsApp Status Studio"
        subtitle="Auto-post bilingual Bible verses (English & Yoruba), custom AI updates, or scheduled manual statuses"
      />

      <main className="px-3 sm:px-6 lg:px-8 py-4 sm:py-6 max-w-7xl mx-auto space-y-5 sm:space-y-6 min-w-0 overflow-x-hidden">
        {/* Status & Safety Summary Bar */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Card>
            <CardContent className="p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Active Engine</p>
                <div className="flex items-center gap-2 mt-1">
                  <Radio className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-semibold text-sm truncate">
                    {isCloudApiMode
                      ? "Cloud API (Status Paused)"
                      : "Direct WhatsApp Link"}
                  </span>
                </div>
              </div>
              <Badge variant={isCloudApiMode ? "secondary" : "default"}>
                {isCloudApiMode ? "Paused" : "Active"}
              </Badge>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">WhatsApp Link</p>
                <p className="font-semibold text-sm mt-1 truncate">
                  {primarySession?.status === "connected"
                    ? `Connected${primarySession.phoneNumber ? ` (+${primarySession.phoneNumber})` : ""}`
                    : primarySession?.status === "qr_pending"
                      ? "Waiting for QR scan..."
                      : "Not Connected"}
                </p>
              </div>
              <Button
                size="sm"
                variant={primarySession?.status === "connected" ? "outline" : "default"}
                onClick={() => {
                  window.location.href = "/settings?tab=whatsapp";
                }}
              >
                {primarySession?.status === "connected" ? "Manage Channel" : "Link WhatsApp"}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Account Health & Safe Pacing</p>
                <p className="font-semibold text-sm mt-1 truncate">
                  {primarySession
                    ? `${primarySession.dailyStatusesSent || 0}/${primarySession.safeDailyStatusLimit || 2} today • ${primarySession.minSafeIntervalMinutes || 180}m min gap`
                    : "Enabled automatically"}
                </p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {primarySession?.warmupStage || "Protects new QR links automatically"}
                  {primarySession?.engagementRepliesCount > 0
                    ? ` • ${primarySession.engagementRepliesCount} status repl${primarySession.engagementRepliesCount === 1 ? "y" : "ies"}`
                    : ""}
                </p>
              </div>
              <ShieldCheck
                className={`w-5 h-5 shrink-0 ${
                  primarySession?.isThrottled ? "text-amber-500" : "text-emerald-600"
                }`}
              />
            </CardContent>
          </Card>
        </div>

        {isCloudApiMode && (
          <div className="p-4 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-sm flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>
              Status posting is currently paused while the platform is set to the{" "}
              <strong>Official WhatsApp Cloud API</strong>. Your series and scheduled posts are
              safely preserved and will resume automatically when Direct WhatsApp Link is active.
            </span>
          </div>
        )}

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="grid grid-cols-2 sm:grid-cols-4 w-full sm:w-auto">
            <TabsTrigger value="compose">Compose & Schedule</TabsTrigger>
            <TabsTrigger value="series">Auto-Post Series ({seriesList.length})</TabsTrigger>
            <TabsTrigger value="queue">Queue ({queuedPosts.length})</TabsTrigger>
            <TabsTrigger value="history">History ({historyPosts.length})</TabsTrigger>
          </TabsList>

          {/* ─── TAB 1: COMPOSE & SCHEDULE ─── */}
          <TabsContent value="compose">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle className="text-base sm:text-lg">Create Status Update</CardTitle>
                  <CardDescription>
                    Type manually, attach media, or use AI (Gemini / OpenAI) to craft a crisp
                    status update.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                  {/* AI Assist Box */}
                  <div className="p-3.5 rounded-lg border bg-muted/40 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <Sparkles className="w-4 h-4 text-primary" />
                      AI Quick Draft
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Select value={aiCategory} onValueChange={setAiCategory}>
                        <SelectTrigger className="sm:w-52 bg-background">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {canUseBibleStatus && (
                            <SelectItem value="bible_bilingual">Bible (English + Yoruba ✝)</SelectItem>
                          )}
                          <SelectItem value="business">Business Promo / Tip</SelectItem>
                          <SelectItem value="motivation">Daily Motivation</SelectItem>
                          <SelectItem value="custom">Custom Topic</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        className="flex-1 bg-background"
                        placeholder={
                          aiCategory === "bible_bilingual"
                            ? "e.g. A verse about faith, peace, or thanksgiving"
                            : "e.g. Promote our weekend discount concisely"
                        }
                        value={aiPrompt}
                        onChange={(e) => setAiPrompt(e.target.value)}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={aiDraftMutation.isPending}
                        onClick={() => aiDraftMutation.mutate()}
                      >
                        {aiDraftMutation.isPending ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          "Generate"
                        )}
                      </Button>
                    </div>
                  </div>

                  {/* Type & Media */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label>Status Type</Label>
                      <Select value={mediaType} onValueChange={(v: any) => setMediaType(v)}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="text">Text Status (Colored Card)</SelectItem>
                          <SelectItem value="image">Image Status (URL)</SelectItem>
                          <SelectItem value="video">Video Status (URL)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {mediaType !== "text" ? (
                      <div className="space-y-1.5">
                        <Label>Media URL</Label>
                        <Input
                          placeholder="https://example.com/status-image.jpg"
                          value={mediaUrl}
                          onChange={(e) => setMediaUrl(e.target.value)}
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <Label>Background Color</Label>
                        <div className="flex items-center gap-2 pt-1">
                          {STATUS_COLORS.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              onClick={() => setBackgroundColor(hex)}
                              style={{ backgroundColor: hex }}
                              className={`w-7 h-7 rounded-full transition-transform ${
                                backgroundColor === hex
                                  ? "ring-2 ring-offset-2 ring-primary scale-110"
                                  : "hover:scale-105"
                              }`}
                              aria-label={`Color ${hex}`}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label>Status Message / Caption</Label>
                      <span className="text-xs text-muted-foreground">{contentText.length}/700</span>
                    </div>
                    <Textarea
                      rows={6}
                      maxLength={700}
                      placeholder="Write your WhatsApp Status here or click Generate above..."
                      value={contentText}
                      onChange={(e) => setContentText(e.target.value)}
                    />
                  </div>

                  {/* When to Publish + Publish Button */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                    <div className="space-y-1.5">
                      <Label>When to Publish</Label>
                      <Select value={scheduleMode} onValueChange={(v: any) => setScheduleMode(v)}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="now">Post Now</SelectItem>
                          <SelectItem value="schedule">Schedule for Later</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <Button
                      onClick={() => createPostMutation.mutate()}
                      disabled={
                        createPostMutation.isPending ||
                        (!contentText.trim() && !mediaUrl.trim()) ||
                        (scheduleMode === "schedule" && !scheduledFor)
                      }
                      className="w-full"
                    >
                      {createPostMutation.isPending ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      ) : scheduleMode === "now" ? (
                        <Send className="w-4 h-4 mr-2" />
                      ) : (
                        <Calendar className="w-4 h-4 mr-2" />
                      )}
                      {scheduleMode === "now" ? "Publish Status" : "Schedule Status"}
                    </Button>
                  </div>
                  {scheduleMode === "schedule" && (
                    <div className="space-y-1.5">
                      <Label>Date & Time</Label>
                      <Input
                        type="datetime-local"
                        value={scheduledFor}
                        onChange={(e) => setScheduledFor(e.target.value)}
                      />
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Live WhatsApp Status Preview */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm">Live Status Preview</CardTitle>
                </CardHeader>
                <CardContent>
                  <div
                    style={{ backgroundColor: mediaType === "text" ? backgroundColor : "#111827" }}
                    className="rounded-2xl aspect-[9/15] p-6 flex flex-col justify-between text-white shadow-inner overflow-hidden"
                  >
                    <div className="flex gap-1">
                      <div className="h-1 flex-1 rounded-full bg-white/80" />
                      <div className="h-1 flex-1 rounded-full bg-white/30" />
                    </div>

                    <div className="text-center whitespace-pre-wrap text-sm leading-relaxed font-sans px-1 break-words">
                      {contentText.trim() || SAMPLE_BIBLE_PREVIEW}
                    </div>

                    <div className="text-center text-[11px] text-white/75">
                      {primarySession?.phoneNumber
                        ? `+${primarySession.phoneNumber} • Just now`
                        : "My Status • Preview"}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* ─── TAB 2: AUTO-POST SERIES ─── */}
          <TabsContent value="series" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Recurring AI Auto-Post Series</h2>
                <p className="text-sm text-muted-foreground">
                  Set how many statuses AI posts daily (Bible verses in English & Yoruba separated by
                  ✝, or any custom topic).
                </p>
              </div>
              <Button onClick={openCreateSeriesDialog}>
                <Plus className="w-4 h-4 mr-2" />
                New Auto-Post Series
              </Button>
            </div>

            {seriesList.length === 0 ? (
              <Card>
                <CardContent className="p-10 text-center space-y-3">
                  <BookOpen className="w-10 h-10 mx-auto text-emerald-600/80" />
                  <h3 className="font-semibold">No auto-post series yet</h3>
                  <p className="text-sm text-muted-foreground max-w-md mx-auto">
                    Create a daily bilingual Bible verse series (English & Yoruba with ✝ separator)
                    or automate motivation, tips, and promo statuses every day.
                  </p>
                  <Button onClick={openCreateSeriesDialog}>
                    <Plus className="w-4 h-4 mr-2" /> Create Your First Series
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {seriesList.map((s) => (
                  <Card key={s.id}>
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <CardTitle className="text-base">{s.name}</CardTitle>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                            <Badge variant="secondary">
                              {s.category === "bible_bilingual"
                                ? `Bible • EN + ${s.contentConfig?.translationLanguage || "Yoruba"} ✝`
                                : s.category.replace("_", " ")}
                            </Badge>
                            <Badge variant="outline">{s.postsPerDay}/day</Badge>
                            <Badge variant="outline">
                              {s.scheduleMode === "fixed_times"
                                ? (s.fixedTimes || []).join(", ")
                                : `${s.windowStart}–${s.windowEnd}`}
                            </Badge>
                          </div>
                        </div>
                        <Switch
                          checked={s.isActive}
                          onCheckedChange={(v) =>
                            toggleSeriesMutation.mutate({ id: s.id, isActive: v })
                          }
                        />
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-xs text-muted-foreground">
                      <div className="flex items-center justify-between">
                        <span>Timezone: {s.timezone}</span>
                        <span>
                          {s.contentConfig?.autoPublish === false ? "Draft for review" : "Auto-publish"}
                        </span>
                      </div>
                      {s.lastGeneratedRef && (
                        <p className="text-foreground font-medium">
                          Last generated: {s.lastGeneratedRef}
                        </p>
                      )}
                      {(s.category === "bible_bilingual" || s.category === "bible_single") &&
                        (s.contentConfig?.bibleMode || "sequential") === "sequential" && (() => {
                          const prog = getBibleProgress(
                            s.contentConfig?.currentPosition || s.contentConfig?.startPosition
                          );
                          return (
                            <div className="p-2.5 rounded-md bg-emerald-50/70 border border-emerald-200/70 space-y-1">
                              <div className="flex items-center justify-between text-[11px] font-medium text-emerald-900">
                                <span>Next up: {formatBibleRef(prog.cursor)}</span>
                                <span>
                                  {prog.percent}% ({prog.verseIndex.toLocaleString()}/
                                  {prog.totalVerses.toLocaleString()})
                                </span>
                              </div>
                              <div className="h-1.5 rounded-full bg-emerald-200/70 overflow-hidden">
                                <div
                                  className="h-full bg-emerald-600 rounded-full"
                                  style={{ width: `${Math.max(1, prog.percent)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })()}
                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={populateQueueMutation.isPending}
                          onClick={() =>
                            populateQueueMutation.mutate({
                              seriesId: s.id,
                              count: Number(populateCount) || 4,
                            })
                          }
                        >
                          {populateQueueMutation.isPending ? (
                            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                          ) : (
                            <Calendar className="w-3.5 h-3.5 mr-1.5" />
                          )}
                          Fill Queue
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openEditSeriesDialog(s)}
                        >
                          <Pencil className="w-3.5 h-3.5 mr-1.5" /> Edit / Verse
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={previewSeriesMutation.isPending}
                          onClick={() => previewSeriesMutation.mutate(s)}
                        >
                          <Eye className="w-3.5 h-3.5 mr-1.5" /> Preview Sample
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          onClick={() => deleteSeriesMutation.mutate(s.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          {/* ─── TAB 3: QUEUE ─── */}
          <TabsContent value="queue" className="space-y-3">
            {seriesList.length > 0 && (
              <Card>
                <CardContent className="p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">Populate Upcoming Queue</p>
                    <p className="text-xs text-muted-foreground">
                      Generate the next few verses now to preview their exact colors and edit posting times.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Select value={populateCount} onValueChange={setPopulateCount}>
                      <SelectTrigger className="h-9 w-[110px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="3">Next 3</SelectItem>
                        <SelectItem value="4">Next 4</SelectItem>
                        <SelectItem value="6">Next 6</SelectItem>
                        <SelectItem value="8">Next 8</SelectItem>
                        <SelectItem value="12">Next 12</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      disabled={populateQueueMutation.isPending}
                      onClick={() => {
                        const targetSeries = seriesList.find((s) => s.isActive) || seriesList[0];
                        if (!targetSeries) return;
                        populateQueueMutation.mutate({
                          seriesId: targetSeries.id,
                          count: Number(populateCount) || 4,
                        });
                      }}
                    >
                      {populateQueueMutation.isPending ? (
                        <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                      )}
                      Fill Queue
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {queuedPosts.length === 0 ? (
              <Card>
                <CardContent className="p-8 text-center text-sm text-muted-foreground">
                  No scheduled or draft statuses in your queue. Click <strong>Fill Queue</strong> above to preview upcoming verses and times.
                </CardContent>
              </Card>
            ) : (
              queuedPosts.map((p) => {
                const isEditingTime = editingTimePostId === p.id;
                return (
                  <Card key={p.id}>
                    <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="inline-block w-3.5 h-3.5 rounded-full border border-black/15 shrink-0"
                            style={{ backgroundColor: p.backgroundColor || "#075E54" }}
                            title={`Status color: ${p.backgroundColor || "#075E54"}`}
                          />
                          <Badge variant={p.status === "scheduled" ? "default" : "secondary"}>
                            {p.status}
                          </Badge>
                          {p.referenceKey && <Badge variant="outline">{p.referenceKey}</Badge>}
                          {p.scheduledFor && !isEditingTime && (
                            <span className="text-xs text-muted-foreground flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {new Date(p.scheduledFor).toLocaleString()}
                            </span>
                          )}
                        </div>
                        {isEditingTime && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <Input
                              type="datetime-local"
                              value={editingTimeValue}
                              onChange={(e) => setEditingTimeValue(e.target.value)}
                              className="h-8 w-auto text-xs"
                            />
                            <Button
                              size="sm"
                              className="h-8 text-xs"
                              disabled={!editingTimeValue || reschedulePostMutation.isPending}
                              onClick={() =>
                                reschedulePostMutation.mutate({
                                  postId: p.id,
                                  scheduledFor: editingTimeValue,
                                })
                              }
                            >
                              Save Time
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 text-xs"
                              onClick={() => {
                                setEditingTimePostId(null);
                                setEditingTimeValue("");
                              }}
                            >
                              Cancel
                            </Button>
                          </div>
                        )}
                        <p className="text-sm whitespace-pre-wrap line-clamp-4">{p.contentText}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingTimePostId(p.id);
                            setEditingTimeValue(toDateTimeLocalValue(p.scheduledFor));
                          }}
                        >
                          <Clock className="w-3.5 h-3.5 mr-1.5" /> Edit Time
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => publishNowMutation.mutate(p.id)}
                        >
                          <Send className="w-3.5 h-3.5 mr-1.5" /> Post Now
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          onClick={() => deletePostMutation.mutate(p.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </TabsContent>

          {/* ─── TAB 4: HISTORY ─── */}
          <TabsContent value="history" className="space-y-3">
            {historyPosts.length === 0 ? (
              <Card>
                <CardContent className="p-8 text-center text-sm text-muted-foreground">
                  No published status history yet.
                </CardContent>
              </Card>
            ) : (
              historyPosts.map((p) => (
                <Card key={p.id}>
                  <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={p.status === "posted" ? "default" : "destructive"}>
                          {p.status === "posted" ? (
                            <CheckCircle2 className="w-3 h-3 mr-1" />
                          ) : (
                            <AlertCircle className="w-3 h-3 mr-1" />
                          )}
                          {p.status}
                        </Badge>
                        {p.referenceKey && <Badge variant="outline">{p.referenceKey}</Badge>}
                        {p.providerUsed && <Badge variant="secondary">{p.providerUsed}</Badge>}
                        <span className="text-xs text-muted-foreground">
                          {p.postedAt
                            ? new Date(p.postedAt).toLocaleString()
                            : new Date(p.updatedAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-sm whitespace-pre-wrap line-clamp-3">{p.contentText}</p>
                      {p.errorMessage && (
                        <p className="text-xs text-destructive">{p.errorMessage}</p>
                      )}
                    </div>
                    {p.status === "failed" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => publishNowMutation.mutate(p.id)}
                      >
                        <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Retry
                      </Button>
                    )}
                  </CardContent>
                </Card>
              ))
            )}
          </TabsContent>
        </Tabs>
      </main>

      {/* QR Pairing Modal */}
      <Dialog open={qrDialogOpen} onOpenChange={setQrDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Link Your WhatsApp</DialogTitle>
            <DialogDescription>
              Open WhatsApp → Linked Devices → Link a Device and scan this QR code. Your session is
              stored encrypted with automatic warm-up protection.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center justify-center py-4 gap-4">
            {primarySession?.qrCode ? (
              <div className="p-4 bg-white rounded-xl border shadow-sm">
                <QRCodeSVG value={primarySession.qrCode} size={220} />
              </div>
            ) : (
              <div className="w-[252px] h-[252px] rounded-xl border bg-muted flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
                Generating QR code...
              </div>
            )}
            <p className="text-xs text-center text-muted-foreground">
              Safe Warm-Up active: starts at 2 statuses/day and scales automatically as your linked
              account matures.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* Create Auto-Post Series Modal */}
      <Dialog open={seriesDialogOpen} onOpenChange={setSeriesDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingSeriesId ? "Edit Auto-Post Series" : "New Auto-Post Series"}
            </DialogTitle>
            <DialogDescription>
              Configure daily AI-generated WhatsApp statuses. Bible verses advance continuously
              verse → chapter → book all year round (English + Yoruba separated with ✝).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Series Name</Label>
                <Input
                  value={seriesForm.name}
                  onChange={(e) => setSeriesForm((p) => ({ ...p, name: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Content Category</Label>
                <Select
                  value={seriesForm.category}
                  onValueChange={(v) => setSeriesForm((p) => ({ ...p, category: v }))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bible_bilingual">Bible Verse (English + Yoruba ✝)</SelectItem>
                    <SelectItem value="bible_single">Bible Verse (English Only)</SelectItem>
                    <SelectItem value="motivation">Daily Motivation</SelectItem>
                    <SelectItem value="business">Business / Brand Tips</SelectItem>
                    <SelectItem value="educational">Educational Tips</SelectItem>
                    <SelectItem value="custom">Custom AI Prompt</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* One-Click Safe Engagement Presets */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold">Daily Engagement Preset (Auto-Gated by Warm-Up)</Label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { key: "gentle", label: "Gentle", count: 3, hint: "~4–6h gap" },
                  { key: "engaged", label: "Engaged", count: 6, hint: "~2.5h gap" },
                  { key: "active", label: "Always Active", count: 12, hint: "~75m gap ★" },
                  { key: "high", label: "High-Activity", count: 18, hint: "Mature 30d+" },
                ].map((preset) => {
                  const selected = seriesForm.postsPerDay === preset.count;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() =>
                        setSeriesForm((p) => ({
                          ...p,
                          postsPerDay: preset.count,
                          engagementPreset: preset.key,
                          scheduleMode: "even_window",
                        }))
                      }
                      className={`p-2.5 rounded-lg border text-left transition-all ${
                        selected
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-primary/40 bg-card"
                      }`}
                    >
                      <p className="text-xs font-semibold text-foreground">
                        {preset.label} ({preset.count}/d)
                      </p>
                      <p className="text-[10px] text-muted-foreground">{preset.hint}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label>Posts Per Day (1–18)</Label>
                <Input
                  type="number"
                  min={1}
                  max={18}
                  value={seriesForm.postsPerDay}
                  onChange={(e) =>
                    setSeriesForm((p) => ({
                      ...p,
                      postsPerDay: Number(e.target.value) || 1,
                      engagementPreset: "custom",
                    }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label>Schedule Mode</Label>
                <Select
                  value={seriesForm.scheduleMode}
                  onValueChange={(v) => setSeriesForm((p) => ({ ...p, scheduleMode: v }))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="even_window">Spread Evenly</SelectItem>
                    <SelectItem value="fixed_times">Fixed Times</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Timezone</Label>
                <Input
                  value={seriesForm.timezone}
                  onChange={(e) => setSeriesForm((p) => ({ ...p, timezone: e.target.value }))}
                />
              </div>
            </div>

            {seriesForm.scheduleMode === "even_window" ? (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>Start Time</Label>
                  <Input
                    type="time"
                    value={seriesForm.windowStart}
                    onChange={(e) => setSeriesForm((p) => ({ ...p, windowStart: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>End Time</Label>
                  <Input
                    type="time"
                    value={seriesForm.windowEnd}
                    onChange={(e) => setSeriesForm((p) => ({ ...p, windowEnd: e.target.value }))}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label>Fixed Times (HH:mm comma-separated)</Label>
                <Input
                  value={seriesForm.fixedTimesText}
                  onChange={(e) => setSeriesForm((p) => ({ ...p, fixedTimesText: e.target.value }))}
                  placeholder="07:00, 13:00, 19:00"
                />
              </div>
            )}

            {(seriesForm.category === "bible_bilingual" ||
              seriesForm.category === "bible_single") && (
              <div className="p-4 rounded-lg border bg-muted/30 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">English Version</Label>
                    <Select
                      value={seriesForm.bibleVersion}
                      onValueChange={(v) => setSeriesForm((p) => ({ ...p, bibleVersion: v }))}
                    >
                      <SelectTrigger className="bg-background">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="KJV">KJV</SelectItem>
                        <SelectItem value="NIV">NIV</SelectItem>
                        <SelectItem value="ESV">ESV</SelectItem>
                        <SelectItem value="NLT">NLT</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {seriesForm.category === "bible_bilingual" && (
                    <div className="space-y-1">
                      <Label className="text-xs">Translation Language</Label>
                      <Input
                        className="bg-background"
                        value={seriesForm.translationLanguage}
                        onChange={(e) =>
                          setSeriesForm((p) => ({ ...p, translationLanguage: e.target.value }))
                        }
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label className="text-xs">Verse Order</Label>
                    <Select
                      value={seriesForm.bibleMode}
                      onValueChange={(v) => setSeriesForm((p) => ({ ...p, bibleMode: v }))}
                    >
                      <SelectTrigger className="bg-background">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="sequential">Continuous (Year-Round)</SelectItem>
                        <SelectItem value="curated_random">No-Repeat Curated</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {seriesForm.bibleMode === "sequential" && (
                  <div className="p-3 rounded-md border bg-background space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label className="text-xs font-semibold">
                        {editingSeriesId ? "Current / Jump-To Starting Verse" : "Starting Verse Position"}
                      </Label>
                      <span className="text-[11px] text-muted-foreground">
                        {formBibleProgress.percent}% through Bible
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Book (1 of 66)</Label>
                        <Select
                          value={seriesForm.startBook}
                          onValueChange={(book) =>
                            setSeriesForm((p) => ({
                              ...p,
                              startBook: book,
                              startChapter: 1,
                              startVerse: 1,
                            }))
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="max-h-64">
                            {BIBLE_BOOK_NAMES.map((name) => (
                              <SelectItem key={name} value={name}>
                                {name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          Chapter (1–{selectedBookChapterCount})
                        </Label>
                        <Select
                          value={String(seriesForm.startChapter)}
                          onValueChange={(ch) =>
                            setSeriesForm((p) => ({
                              ...p,
                              startChapter: Number(ch),
                              startVerse: 1,
                            }))
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="max-h-64">
                            {Array.from({ length: selectedBookChapterCount }, (_, i) => i + 1).map(
                              (ch) => (
                                <SelectItem key={ch} value={String(ch)}>
                                  Chapter {ch}
                                </SelectItem>
                              )
                            )}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          Verse (1–{selectedChapterVerseCount})
                        </Label>
                        <Select
                          value={String(seriesForm.startVerse)}
                          onValueChange={(v) =>
                            setSeriesForm((p) => ({
                              ...p,
                              startVerse: Number(v),
                            }))
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="max-h-64">
                            {Array.from({ length: selectedChapterVerseCount }, (_, i) => i + 1).map(
                              (v) => (
                                <SelectItem key={v} value={String(v)}>
                                  Verse {v}
                                </SelectItem>
                              )
                            )}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Starts at <strong className="text-foreground">{formatBibleRef(formBibleProgress.cursor)}</strong>,
                      then moves to <strong className="text-foreground">{formatBibleRef(formNextPreview)}</strong>
                      {formNextPreview.bibleCompleted
                        ? " (loops back to Genesis 1:1 after Revelation 22:21)."
                        : formNextPreview.bookCompleted
                          ? ` (automatically concludes ${formBibleProgress.cursor.book} and starts ${formNextPreview.book}!).`
                          : formNextPreview.chapterCompleted
                            ? ` (automatically concludes chapter ${formBibleProgress.cursor.chapter} and starts chapter ${formNextPreview.chapter}!).`
                            : " — automatically advances through every chapter and book."}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Header Label</Label>
                    <Input
                      className="bg-background"
                      value={seriesForm.headerLabel}
                      onChange={(e) => setSeriesForm((p) => ({ ...p, headerLabel: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Cross Divider</Label>
                    <Input
                      className="bg-background"
                      value={seriesForm.separatorStyle}
                      onChange={(e) =>
                        setSeriesForm((p) => ({ ...p, separatorStyle: e.target.value }))
                      }
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>Custom AI Instructions (optional)</Label>
              <Textarea
                rows={2}
                placeholder="e.g. Focus on encouragement and thanksgiving / mention my shop name"
                value={seriesForm.prompt}
                onChange={(e) => setSeriesForm((p) => ({ ...p, prompt: e.target.value }))}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Optional Footer / Signature</Label>
              <Input
                placeholder="e.g. God bless you! / @mybrand"
                value={seriesForm.footerText}
                onChange={(e) => setSeriesForm((p) => ({ ...p, footerText: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex items-center justify-between p-3 rounded-lg border">
                <div>
                  <p className="text-xs font-medium">Natural Engagement Mix</p>
                  <p className="text-[11px] text-muted-foreground">
                    Rotates colors, fonts & time-of-day headers
                  </p>
                </div>
                <Switch
                  checked={seriesForm.naturalMixEnabled}
                  onCheckedChange={(v) => setSeriesForm((p) => ({ ...p, naturalMixEnabled: v }))}
                />
              </div>
              <div className="flex items-center justify-between p-3 rounded-lg border">
                <div>
                  <p className="text-xs font-medium">Organic Daily Variance (±1)</p>
                  <p className="text-[11px] text-muted-foreground">
                    Varies count slightly so pacing looks human
                  </p>
                </div>
                <Switch
                  checked={seriesForm.dailyVarianceEnabled}
                  onCheckedChange={(v) => setSeriesForm((p) => ({ ...p, dailyVarianceEnabled: v }))}
                />
              </div>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg border">
              <div>
                <p className="text-sm font-medium">Auto-publish without manual approval</p>
                <p className="text-xs text-muted-foreground">
                  If disabled, generated posts wait in Queue as drafts for review.
                </p>
              </div>
              <Switch
                checked={seriesForm.autoPublish}
                onCheckedChange={(v) => setSeriesForm((p) => ({ ...p, autoPublish: v }))}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setSeriesDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={saveSeriesMutation.isPending || !seriesForm.name.trim()}
                onClick={() => saveSeriesMutation.mutate()}
              >
                {saveSeriesMutation.isPending && (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                )}
                {editingSeriesId ? "Save Changes" : "Create Series"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* AI Sample Preview Modal */}
      <Dialog open={Boolean(previewModal)} onOpenChange={() => setPreviewModal(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{previewModal?.title}</DialogTitle>
          </DialogHeader>
          {previewModal && (
            <div
              style={{ backgroundColor: previewModal.bg }}
              className="rounded-xl p-6 text-white whitespace-pre-wrap text-sm leading-relaxed text-center"
            >
              {previewModal.text}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
