import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import Header from "@/components/layout/header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/contexts/auth-context";
import { useLocation } from "wouter";
import {
  Target,
  Sparkles,
  Send,
  CalendarCheck,
  Copy,
  Plus,
  Loader2,
  Trash2,
  Globe,
  Lock,
  Phone,
  CheckCircle2,
  Clock,
  ExternalLink,
  Mail,
  Linkedin,
  Search,
  Download,
  FileSpreadsheet,
  UserPlus,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Bot,
  Play,
  ChevronDown,
  ChevronUp,
  Building2,
  User,
  MessageCircle,
} from "lucide-react";

const PROMPT_STARTERS = [
  {
    label: "Healthcare Clinics",
    prompt:
      "Find private hospitals and clinics in Lagos, reach out to Medical Directors & Founders, follow up after 24h, and book a demo call.",
  },
  {
    label: "Hotels & Resorts",
    prompt:
      "Target boutique hotels in Lagos & Abuja, pitch General Managers & HR Directors on WhatsApp, follow up in 24h, and book strategy calls.",
  },
  {
    label: "Tech & Agencies",
    prompt:
      "Discover digital agencies and fintech startups in Nigeria, message Founders & Heads of Growth with my booking link, and follow up automatically.",
  },
  {
    label: "Private Schools",
    prompt:
      "Find private schools and academies in Lagos, connect with School Directors & Administrators, send personalized outreach, and schedule calls.",
  },
];

export default function LeadAgent() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState("agents");
  const [selectedAgentId, setSelectedAgentId] = useState<number | "all">("all");
  const [showIdentityEditor, setShowIdentityEditor] = useState(false);
  const [showBusinessTrain, setShowBusinessTrain] = useState(false);
  const [showBookingSettings, setShowBookingSettings] = useState(false);
  const [showAddLead, setShowAddLead] = useState(false);
  const [editingLead, setEditingLead] = useState<any | null>(null);

  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverLocation, setDiscoverLocation] = useState("Lagos, Nigeria");
  const [targetRoles, setTargetRoles] = useState("Founder, CEO, Director, HR Manager");
  const [enrichingLeadId, setEnrichingLeadId] = useState<number | null>(null);
  const [runningAgentId, setRunningAgentId] = useState<number | null>(null);
  const [confirmingBookingId, setConfirmingBookingId] = useState<number | null>(null);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadFilter, setLeadFilter] = useState<"all" | "wa_verified" | "contacted" | "booked">("all");

  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentOptions, setAgentOptions] = useState({
    autoFindLeads: true,
    autoVerifyWhatsapp: true,
    autoSendOutreach: false,
    autoFollowUp: true,
    followUpDelayHours: 24,
  });

  const [profileForm, setProfileForm] = useState({
    business_name: "",
    sender_name: "",
    sender_title: "",
    website_url: "",
    instructions: "",
    bookingSlug: "",
    external_booking_url: "",
    meeting_duration_min: 30,
    meeting_location: "WhatsApp / Google Meet Call",
    slot_start_hour: 9,
    slot_end_hour: 17,
    follow_up_delay_hours: 48,
  });

  const [messageModalLead, setMessageModalLead] = useState<any | null>(null);
  const [customMessageReason, setCustomMessageReason] = useState("");
  const [leadForm, setLeadForm] = useState({
    company_name: "",
    contact_name: "",
    role_title: "",
    industry: "",
    location: "Lagos, Nigeria",
    phone: "",
    email: "",
    website: "",
    linkedin_url: "",
    score: "hot",
    notes: "",
  });

  const { data: profileResp, isLoading: loadingProfile } = useQuery<any>({
    queryKey: ["/api/lead-agent/profile"],
    queryFn: async () => (await apiRequest("GET", "/api/lead-agent/profile")).json(),
  });

  const { data: agentsResp } = useQuery<any>({
    queryKey: ["/api/lead-agent/agents"],
    queryFn: async () => (await apiRequest("GET", "/api/lead-agent/agents")).json(),
  });

  const { data: leadsResp } = useQuery<any>({
    queryKey: ["/api/lead-agent/leads"],
    queryFn: async () => (await apiRequest("GET", "/api/lead-agent/leads")).json(),
  });

  const { data: bookingsResp } = useQuery<any>({
    queryKey: ["/api/lead-agent/bookings"],
    queryFn: async () => (await apiRequest("GET", "/api/lead-agent/bookings")).json(),
  });

  const entitlement = profileResp?.entitlement;
  const leadQuota = profileResp?.leadQuota;
  const profile = profileResp?.data;
  const agents: any[] = agentsResp?.data || [];
  const leads: any[] = leadsResp?.data || [];
  const bookings: any[] = bookingsResp?.data || [];

  const fallbackAccountName =
    [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.username || "";

  useEffect(() => {
    if (profile) {
      setProfileForm({
        business_name: profile.effectiveCompanyName ?? profile.business_name ?? "",
        sender_name: profile.sender_name || profile.effectiveSenderName || fallbackAccountName,
        sender_title: profile.sender_title || "",
        website_url: profile.website_url || "",
        instructions: profile.instructions || "",
        bookingSlug: profile.booking_slug || "",
        external_booking_url: profile.external_booking_url || "",
        meeting_duration_min: Number(profile.meeting_duration_min || 30),
        meeting_location: profile.meeting_location || "WhatsApp / Google Meet Call",
        slot_start_hour: Number(profile.slot_start_hour || 9),
        slot_end_hour: Number(profile.slot_end_hour || 17),
        follow_up_delay_hours: Number(profile.follow_up_delay_hours || 48),
      });
    }
  }, [profile, fallbackAccountName]);

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/agents"] });
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/leads"] });
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/profile"] });
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/bookings"] });
  };

  const saveProfileMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/lead-agent/profile", profileForm);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to save settings");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Saved", description: "Sender identity & booking settings updated." });
      setShowIdentityEditor(false);
      queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/profile"] });
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const analyzeMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/analyze-business", {
        businessName: profileForm.business_name,
        websiteUrl: profileForm.website_url,
        instructions: profileForm.instructions,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Analysis failed");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Business profile updated", description: "Your AI agents are synced." });
      queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/profile"] });
    },
    onError: (err: any) =>
      toast({ title: "Analysis error", description: err.message, variant: "destructive" }),
  });

  const createAgentMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/agents", {
        goalPrompt: agentPrompt,
        name: agentName.trim() || undefined,
        senderName: profileForm.sender_name.trim() || undefined,
        ...agentOptions,
        runNow: true,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to create agent");
      return json;
    },
    onSuccess: (json) => {
      const a = json?.data;
      toast({
        title: `Agent "${a?.name || "AI Agent"}" is live`,
        description: json?.cycleSummary?.summaryText || "Your automated workflow started.",
      });
      setAgentPrompt("");
      setAgentName("");
      if (a?.id) setSelectedAgentId(a.id);
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Could not launch agent", description: err.message, variant: "destructive" }),
  });

  const toggleAgentStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "active" | "paused" }) => {
      const res = await apiRequest("PUT", `/api/lead-agent/agents/${id}`, { status });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to update agent");
      return json;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/agents"] }),
  });

  const runAgentMutation = useMutation({
    mutationFn: async (id: number) => {
      setRunningAgentId(id);
      const res = await apiRequest("POST", `/api/lead-agent/agents/${id}/run`, {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Agent run failed");
      return json;
    },
    onSuccess: (json) => {
      toast({
        title: "Agent cycle completed",
        description: json?.summary?.summaryText || "Prospects and follow-ups updated.",
      });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Agent run failed", description: err.message, variant: "destructive" }),
    onSettled: () => setRunningAgentId(null),
  });

  const deleteAgentMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/lead-agent/agents/${id}`);
    },
    onSuccess: (_, id) => {
      if (selectedAgentId === id) setSelectedAgentId("all");
      refreshAll();
    },
  });

  const discoverMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/discover-leads", {
        query: discoverQuery,
        location: discoverLocation,
        targetRoles,
        agentId: selectedAgentId !== "all" ? selectedAgentId : undefined,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Lead discovery failed");
      return json;
    },
    onSuccess: (json) => {
      const data = json?.data || [];
      const withPhone = data.filter((l: any) => l.phone).length;
      const onWa = data.filter((l: any) => l.whatsapp_status === "verified").length;
      toast({
        title: data.length > 0 ? `Added ${data.length} fresh leads` : "No new leads found",
        description:
          data.length > 0
            ? `${withPhone} with phone (${onWa} on WhatsApp)`
            : "Try a different industry or city.",
      });
      setDiscoverQuery("");
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const enrichLeadMutation = useMutation({
    mutationFn: async (leadId: number) => {
      setEnrichingLeadId(leadId);
      const res = await apiRequest("POST", `/api/lead-agent/leads/${leadId}/enrich`, {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Enrichment failed");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Lead details updated" });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Enrich failed", description: err.message, variant: "destructive" }),
    onSettled: () => setEnrichingLeadId(null),
  });

  const addLeadMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/leads", leadForm);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to add lead");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Lead added" });
      setShowAddLead(false);
      setLeadForm({
        company_name: "",
        contact_name: "",
        role_title: "",
        industry: "",
        location: "Lagos, Nigeria",
        phone: "",
        email: "",
        website: "",
        linkedin_url: "",
        score: "hot",
        notes: "",
      });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const generateMessageMutation = useMutation({
    mutationFn: async ({
      leadId,
      customReason,
    }: {
      leadId: number;
      customReason?: string;
    }) => {
      const res = await apiRequest("POST", `/api/lead-agent/leads/${leadId}/generate-message`, {
        senderName: profileForm.sender_name.trim() || undefined,
        customReason: customReason?.trim() || undefined,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to write message");
      return json;
    },
    onSuccess: () => {
      toast({
        title: "Message generated",
        description: "Tailored to your promo reason and written on your behalf.",
      });
      setMessageModalLead(null);
      setCustomMessageReason("");
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleExportLeads = async (format: "csv" | "xlsx") => {
    try {
      const res = await fetch(`/api/lead-agent/leads/export?format=${format}`, {
        credentials: "include",
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || "Export failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "xlsx" ? "conecta-b2b-leads.xlsx" : "conecta-b2b-leads.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({
        title: format === "xlsx" ? "Excel exported" : "CSV exported",
        description: `Downloaded conecta-b2b-leads.${format}`,
      });
    } catch (err: any) {
      toast({
        title: "Export failed",
        description: err?.message || "Could not export leads",
        variant: "destructive",
      });
    }
  };

  const openLeadChatMutation = useMutation({
    mutationFn: async (lead: any) => {
      const res = await apiRequest("POST", "/api/conversations/start", {
        phone: lead.phone,
        name: lead.contact_name || lead.company_name || lead.phone,
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || "Could not open chat");
      }
      return json;
    },
    onSuccess: (json) => {
      const convId = json?.data?.id;
      setLocation(convId ? `/inbox?conversationId=${encodeURIComponent(convId)}` : "/inbox");
    },
    onError: (err: any) =>
      toast({
        title: "Could not open chat",
        description: err?.message || "Please make sure your WhatsApp is connected.",
        variant: "destructive",
      }),
  });

  const sendWhatsAppMutation = useMutation({
    mutationFn: async ({ leadId, isFollowUp }: { leadId: number; isFollowUp?: boolean }) => {
      const res = await apiRequest("POST", `/api/lead-agent/leads/${leadId}/send-whatsapp`, {
        isFollowUp: Boolean(isFollowUp),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to send");
      return json;
    },
    onSuccess: () => {
      toast({ title: "WhatsApp sent!", description: "Follow-up scheduled automatically." });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Could not send", description: err.message, variant: "destructive" }),
  });

  const updateLeadMutation = useMutation({
    mutationFn: async (payload: any) => {
      const res = await apiRequest("PUT", `/api/lead-agent/leads/${payload.id}`, payload);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to update lead");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Lead updated" });
      setEditingLead(null);
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const verifyWhatsAppMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/leads/verify-whatsapp", {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "WhatsApp verification failed");
      return json;
    },
    onSuccess: (json) => {
      toast({
        title: "WhatsApp check complete",
        description: `${json?.onWhatsApp || 0} on WhatsApp • ${json?.notOnWhatsApp || 0} not on WhatsApp`,
      });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Verification error", description: err.message, variant: "destructive" }),
  });

  const bulkEnrichMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/leads/enrich-all", {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Bulk enrichment failed");
      return json;
    },
    onSuccess: (json) => {
      toast({
        title: "Enrichment complete",
        description: `Updated ${json?.enriched || 0} of ${json?.processed || 0} leads.`,
      });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Enrich failed", description: err.message, variant: "destructive" }),
  });

  const importContactsMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/leads/import-to-contacts", {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Import failed");
      return json;
    },
    onSuccess: (json) => {
      toast({
        title: "Synced to Contacts",
        description: `${json?.imported || 0} imported (${json?.skipped || 0} skipped).`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/contacts"] });
    },
    onError: (err: any) =>
      toast({ title: "Import failed", description: err.message, variant: "destructive" }),
  });

  const deleteLeadMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/lead-agent/leads/${id}`);
    },
    onSuccess: () => refreshAll(),
  });

  const updateBookingMutation = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: string }) => {
      const res = await apiRequest("PUT", `/api/lead-agent/bookings/${id}`, { status });
      if (!res.ok) throw new Error("Failed to update booking");
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Booking updated" });
      refreshAll();
    },
  });

  const confirmBookingWhatsAppMutation = useMutation({
    mutationFn: async (id: number) => {
      setConfirmingBookingId(id);
      const res = await apiRequest("POST", `/api/lead-agent/bookings/${id}/confirm-whatsapp`, {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to send confirmation");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Confirmation sent on WhatsApp" });
    },
    onError: (err: any) =>
      toast({ title: "Could not send", description: err.message, variant: "destructive" }),
    onSettled: () => setConfirmingBookingId(null),
  });

  const copyBookingUrl = () => {
    const url = profile?.bookingUrl || profile?.internalBookingUrl || "";
    if (!url) return;
    navigator.clipboard.writeText(url);
    toast({ title: "Booking link copied!" });
  };

  if (loadingProfile) {
    return (
      <div className="flex-1 min-h-screen">
        <Header title="AI Lead Agent" subtitle="Autonomous B2B prospecting & WhatsApp outreach" />
        <div className="p-6 flex justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  if (entitlement && !entitlement.allowed) {
    return (
      <div className="flex-1 min-h-screen dots-bg">
        <Header title="AI Lead Agent" subtitle="Autonomous B2B prospecting & WhatsApp outreach" />
        <main className="p-4 sm:p-6 max-w-xl mx-auto py-14">
          <Card className="text-center">
            <CardContent className="p-6 sm:p-8 space-y-4">
              <div className="mx-auto w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center">
                <Lock className="w-6 h-6 text-amber-600" />
              </div>
              <h2 className="text-lg sm:text-xl font-bold">Upgrade to Unlock AI Lead Agents</h2>
              <p className="text-sm text-muted-foreground">
                Create automated AI Lead Agents, verify WhatsApp numbers, automate follow-ups, and
                book calls on <strong>Professional (5 searches/mo)</strong> or{" "}
                <strong>Enterprise (Unlimited)</strong>.
              </p>
              <Button onClick={() => setLocation("/settings?tab=billing")} className="bg-green-600 hover:bg-green-700 w-full sm:w-auto">
                Upgrade Plan
              </Button>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  const scopedLeads =
    selectedAgentId === "all" ? leads : leads.filter((l) => l.agent_id === selectedAgentId);
  const contactedCount = scopedLeads.filter((l) =>
    ["contacted", "follow_up_sent", "replied", "booked"].includes(l.status)
  ).length;
  const withPhoneCount = scopedLeads.filter((l) => Boolean(l.phone)).length;
  const waVerifiedCount = scopedLeads.filter((l) => l.whatsapp_status === "verified").length;
  const bookedCount = bookings.filter((b) => b.status === "scheduled" || b.status === "completed").length;
  const activeAgentCount = agents.filter((a) => a.status === "active").length;

  const filteredLeads = scopedLeads.filter((l) => {
    if (leadFilter === "wa_verified" && l.whatsapp_status !== "verified") return false;
    if (leadFilter === "contacted" && !["contacted", "follow_up_sent", "replied"].includes(l.status)) return false;
    if (leadFilter === "booked" && l.status !== "booked") return false;

    const q = leadSearch.trim().toLowerCase();
    if (!q) return true;
    return [l.company_name, l.contact_name, l.role_title, l.industry, l.location, l.phone, l.email]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  });

  const displaySender = profileForm.sender_name || fallbackAccountName || "Your Name";
  const displayCompany = profileForm.business_name?.trim();

  return (
    <div className="flex-1 min-h-screen min-w-0 max-w-full overflow-x-hidden dots-bg">
      <Header
        title="AI Lead Agent"
        subtitle="Build agents that find buyers, message on your behalf, follow up & book calls"
      />

      <main className="p-3 sm:p-6 max-w-6xl mx-auto space-y-4">
        {/* Compact Overview Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          <Card>
            <CardContent className="p-3.5 sm:p-4">
              <p className="text-[11px] sm:text-xs text-muted-foreground">AI Agents</p>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-xl sm:text-2xl font-bold">{agents.length}</span>
                <span className="text-[11px] text-emerald-600">{activeAgentCount} active</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5 sm:p-4">
              <p className="text-[11px] sm:text-xs text-muted-foreground">Prospects</p>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-xl sm:text-2xl font-bold">{scopedLeads.length}</span>
                <span className="text-[11px] text-muted-foreground">{waVerifiedCount} WhatsApp</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5 sm:p-4">
              <p className="text-[11px] sm:text-xs text-muted-foreground">Messaged</p>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-xl sm:text-2xl font-bold text-blue-600">{contactedCount}</span>
                <span className="text-[11px] text-muted-foreground">{bookedCount} booked</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5 sm:p-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] sm:text-xs text-muted-foreground">Booking Link</p>
                <p className="text-xs font-medium truncate mt-1">/book/{profile?.booking_slug}</p>
              </div>
              <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={copyBookingUrl} title="Copy link">
                <Copy className="w-3.5 h-3.5" />
              </Button>
            </CardContent>
          </Card>
        </div>

        {/* Team Member & Optional Company Identity Strip */}
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                <User className="w-4 h-4 text-primary shrink-0" />
                <span>
                  AI writes as <strong>{displaySender}</strong>
                  {displayCompany ? (
                    <> from <strong>{displayCompany}</strong></>
                  ) : (
                    <span className="text-muted-foreground"> (no company set — optional)</span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {leadQuota && (
                  <Badge
                    variant={leadQuota.isUnlimited ? "default" : leadQuota.remaining > 0 ? "secondary" : "destructive"}
                    className="text-[10px]"
                  >
                    {leadQuota.isUnlimited
                      ? "Unlimited searches/mo"
                      : `${leadQuota.usedThisMonth}/${leadQuota.limit} monthly searches`}
                  </Badge>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs gap-1"
                  onClick={() => setShowIdentityEditor((v) => !v)}
                >
                  <Building2 className="w-3.5 h-3.5" />
                  {showIdentityEditor ? "Close" : "Set Name / Company"}
                </Button>
              </div>
            </div>

            {showIdentityEditor && (
              <div className="mt-3 pt-3 border-t grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <div className="space-y-1">
                  <Label className="text-xs">Sender Name (Team Member)</Label>
                  <Input
                    className="h-9 text-sm"
                    placeholder="e.g. Tunde Adeyemi"
                    value={profileForm.sender_name}
                    onChange={(e) => setProfileForm({ ...profileForm, sender_name: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Company Name (Optional)</Label>
                  <Input
                    className="h-9 text-sm"
                    placeholder="Leave blank if personal / freelance"
                    value={profileForm.business_name}
                    onChange={(e) => setProfileForm({ ...profileForm, business_name: e.target.value })}
                  />
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="h-9 w-full sm:w-auto"
                    disabled={saveProfileMutation.isPending}
                    onClick={() => saveProfileMutation.mutate()}
                  >
                    {saveProfileMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : null}
                    Save Identity
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Clean 3-Tab Layout (Fits all mobile screens cleanly) */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="grid grid-cols-3 w-full">
            <TabsTrigger value="agents" className="text-xs sm:text-sm gap-1.5">
              <Bot className="w-4 h-4 shrink-0" />
              <span>Agents ({agents.length})</span>
            </TabsTrigger>
            <TabsTrigger value="leads" className="text-xs sm:text-sm gap-1.5">
              <Target className="w-4 h-4 shrink-0" />
              <span>Leads ({scopedLeads.length})</span>
            </TabsTrigger>
            <TabsTrigger value="bookings" className="text-xs sm:text-sm gap-1.5">
              <CalendarCheck className="w-4 h-4 shrink-0" />
              <span>Bookings ({bookings.length})</span>
            </TabsTrigger>
          </TabsList>

          {/* ─── TAB 1: AGENTS ─── */}
          <TabsContent value="agents" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Create an AI Lead Agent</CardTitle>
                <CardDescription>
                  Write your instruction in plain English. Your agent finds buyers, verifies WhatsApp,
                  messages on your behalf, and follows up automatically.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {PROMPT_STARTERS.map((tpl) => (
                    <button
                      type="button"
                      key={tpl.label}
                      onClick={() => {
                        setAgentName(tpl.label);
                        setAgentPrompt(tpl.prompt);
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-full bg-muted hover:bg-primary/10 hover:text-primary transition-colors border"
                    >
                      + {tpl.label}
                    </button>
                  ))}
                </div>

                <Input
                  placeholder="Agent Name (optional, e.g. Lagos Healthcare Pitch)"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                />

                <Textarea
                  rows={3}
                  placeholder='Example: "Find private clinics in Lagos, introduce myself as Tunde to Medical Directors, pitch our booking software, follow up after 24h, and book a demo call."'
                  value={agentPrompt}
                  onChange={(e) => setAgentPrompt(e.target.value)}
                />

                <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-3 text-xs pt-1">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <Switch
                      checked={agentOptions.autoFindLeads}
                      onCheckedChange={(v) => setAgentOptions({ ...agentOptions, autoFindLeads: v })}
                    />
                    <span>Auto-Find Leads</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <Switch
                      checked={agentOptions.autoVerifyWhatsapp}
                      onCheckedChange={(v) => setAgentOptions({ ...agentOptions, autoVerifyWhatsapp: v })}
                    />
                    <span>Verify WhatsApp</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <Switch
                      checked={agentOptions.autoSendOutreach}
                      onCheckedChange={(v) => setAgentOptions({ ...agentOptions, autoSendOutreach: v })}
                    />
                    <span>Auto-Send Outreach</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <Switch
                      checked={agentOptions.autoFollowUp}
                      onCheckedChange={(v) => setAgentOptions({ ...agentOptions, autoFollowUp: v })}
                    />
                    <span>Auto Follow-Up</span>
                  </label>
                </div>

                <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={() => setShowBusinessTrain((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {showBusinessTrain ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    Optional: Train from your website URL / offer
                  </button>
                  <Button
                    disabled={!agentPrompt.trim() || createAgentMutation.isPending}
                    onClick={() => createAgentMutation.mutate()}
                    className="bg-green-600 hover:bg-green-700 w-full sm:w-auto gap-1.5"
                  >
                    {createAgentMutation.isPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    Launch AI Agent
                  </Button>
                </div>

                {showBusinessTrain && (
                  <div className="pt-3 border-t space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Website URL</Label>
                        <Input
                          placeholder="https://yourbusiness.com"
                          value={profileForm.website_url}
                          onChange={(e) => setProfileForm({ ...profileForm, website_url: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">What You Sell (Offer Summary)</Label>
                        <Input
                          placeholder="e.g. Commercial solar systems with 12-month warranty"
                          value={profileForm.instructions}
                          onChange={(e) => setProfileForm({ ...profileForm, instructions: e.target.value })}
                        />
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={analyzeMutation.isPending}
                      onClick={() => analyzeMutation.mutate()}
                      className="gap-1.5"
                    >
                      {analyzeMutation.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Analyze Website & Sync ICP
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Saved Agents List */}
            {agents.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  No agents yet. Describe a goal above and click <strong>Launch AI Agent</strong> to begin.
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {agents.map((agent) => {
                  const isRunning = runningAgentId === agent.id;
                  return (
                    <Card key={agent.id}>
                      <CardContent className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Bot className="w-4 h-4 text-primary shrink-0" />
                              <h4 className="font-semibold text-sm truncate">{agent.name}</h4>
                            </div>
                            <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                              {agent.goal_prompt}
                            </p>
                          </div>
                          <Switch
                            checked={agent.status === "active"}
                            onCheckedChange={(checked) =>
                              toggleAgentStatusMutation.mutate({
                                id: agent.id,
                                status: checked ? "active" : "paused",
                              })
                            }
                          />
                        </div>

                        <div className="grid grid-cols-4 gap-1.5 text-center bg-muted/40 rounded-md p-2 text-[11px]">
                          <div>
                            <p className="font-bold">{agent.total_leads ?? 0}</p>
                            <p className="text-muted-foreground">Leads</p>
                          </div>
                          <div>
                            <p className="font-bold text-emerald-600">{agent.verified_wa ?? 0}</p>
                            <p className="text-muted-foreground">WhatsApp</p>
                          </div>
                          <div>
                            <p className="font-bold text-blue-600">{agent.messaged ?? 0}</p>
                            <p className="text-muted-foreground">Sent</p>
                          </div>
                          <div>
                            <p className="font-bold text-violet-600">{agent.booked ?? 0}</p>
                            <p className="text-muted-foreground">Booked</p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isRunning}
                            onClick={() => runAgentMutation.mutate(agent.id)}
                            className="h-8 text-xs gap-1 flex-1"
                          >
                            {isRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                            Run Now
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setSelectedAgentId(agent.id);
                              setActiveTab("leads");
                            }}
                            className="h-8 text-xs"
                          >
                            View Leads
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-destructive shrink-0"
                            onClick={() => deleteAgentMutation.mutate(agent.id)}
                            title="Delete Agent"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {/* ─── TAB 2: LEADS ─── */}
          <TabsContent value="leads" className="space-y-4">
            <Card>
              <CardContent className="p-3.5 sm:p-4 space-y-3">
                {/* Quick Audience Presets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground mr-1">Quick target:</span>
                  {[
                    {
                      label: "B2B Buyers",
                      query: "Private clinics or hotels",
                      roles: "Founder, CEO, Director, HR Manager",
                    },
                    {
                      label: "Quick Buyers",
                      query: "Wholesale buyers and distributors looking for suppliers",
                      roles: "Procurement Manager, Buyer, Owner, Operations Manager",
                    },
                    {
                      label: "Investors & VCs",
                      query: "Seed Venture Capital firms investing in startups",
                      roles: "General Partner, Managing Partner, Principal",
                    },
                    {
                      label: "Angel Investors",
                      query: "Angel investor networks and syndicates",
                      roles: "Angel Investor, Lead Investor, Founder",
                    },
                    {
                      label: "Accelerators",
                      query: "Startup accelerators and incubators",
                      roles: "Program Director, Managing Director, Partner",
                    },
                    {
                      label: "Strategic Partners",
                      query: "Corporate innovation and strategic startup partners",
                      roles: "Head of Partnerships, BD Director, Co-Founder",
                    },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setDiscoverQuery(preset.query);
                        setTargetRoles(preset.roles);
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-full border border-border bg-muted/40 hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-800 transition-colors"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {/* Search / Quick Discover */}
                <div className="flex flex-col md:flex-row gap-2">
                  <Input
                    className="flex-1"
                    placeholder='Industry / target, e.g. "Private clinics or hotels"'
                    value={discoverQuery}
                    onChange={(e) => setDiscoverQuery(e.target.value)}
                  />
                  <Input
                    className="md:w-44"
                    placeholder="Lagos, Nigeria"
                    value={discoverLocation}
                    onChange={(e) => setDiscoverLocation(e.target.value)}
                  />
                  <Input
                    className="md:w-48"
                    placeholder="Roles (Founder, HR...)"
                    value={targetRoles}
                    onChange={(e) => setTargetRoles(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <Button
                      disabled={discoverMutation.isPending || (leadQuota && !leadQuota.allowed)}
                      onClick={() => discoverMutation.mutate()}
                      className="flex-1 md:flex-none gap-1.5"
                    >
                      {discoverMutation.isPending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Search className="w-4 h-4" />
                      )}
                      Find Leads
                    </Button>
                    <Button variant="outline" onClick={() => setShowAddLead(true)} className="gap-1">
                      <Plus className="w-4 h-4" /> Add
                    </Button>
                  </div>
                </div>

                {leadQuota && !leadQuota.isUnlimited && !leadQuota.allowed && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    <span>Monthly search limit reached ({leadQuota.usedThisMonth}/{leadQuota.limit}). Upgrade for unlimited searches.</span>
                    <Button
                      size="sm"
                      onClick={() => setLocation("/settings?tab=billing")}
                      className="h-7 bg-amber-600 hover:bg-amber-700 text-xs shrink-0"
                    >
                      Upgrade to Enterprise
                    </Button>
                  </div>
                )}

                {/* Toolbar + Filter */}
                <div className="flex flex-col lg:flex-row gap-2.5 pt-2 border-t lg:items-center justify-between">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedAgentId !== "all" && (
                      <Badge
                        variant="secondary"
                        className="cursor-pointer text-xs"
                        onClick={() => setSelectedAgentId("all")}
                      >
                        {agents.find((a) => a.id === selectedAgentId)?.name || "Agent"} ✕
                      </Badge>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={withPhoneCount === 0 || verifyWhatsAppMutation.isPending}
                      onClick={() => verifyWhatsAppMutation.mutate()}
                      className="h-7 text-xs gap-1 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                    >
                      {verifyWhatsAppMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                      Verify WhatsApp
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={leads.length === 0 || bulkEnrichMutation.isPending}
                      onClick={() => bulkEnrichMutation.mutate()}
                      className="h-7 text-xs gap-1"
                    >
                      {bulkEnrichMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                      Enrich Missing
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={withPhoneCount === 0 || importContactsMutation.isPending}
                      onClick={() => importContactsMutation.mutate()}
                      className="h-7 text-xs gap-1"
                    >
                      <UserPlus className="w-3 h-3" /> Sync Contacts
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={leads.length === 0}
                      onClick={() => void handleExportLeads("csv")}
                      className="h-7 text-xs gap-1"
                    >
                      <Download className="w-3 h-3" /> CSV
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={leads.length === 0}
                      onClick={() => void handleExportLeads("xlsx")}
                      className="h-7 text-xs gap-1"
                    >
                      <FileSpreadsheet className="w-3 h-3" /> Excel
                    </Button>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                    <Input
                      className="sm:w-48 h-7 text-xs"
                      placeholder="Filter list..."
                      value={leadSearch}
                      onChange={(e) => setLeadSearch(e.target.value)}
                    />
                    <div className="flex flex-wrap gap-1">
                      {(
                        [
                          ["all", "All"],
                          ["wa_verified", "On WhatsApp"],
                          ["contacted", "Contacted"],
                          ["booked", "Booked"],
                        ] as const
                      ).map(([key, label]) => (
                        <Button
                          key={key}
                          size="sm"
                          variant={leadFilter === key ? "default" : "outline"}
                          onClick={() => setLeadFilter(key)}
                          className="h-7 px-2 text-[11px]"
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {filteredLeads.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  {scopedLeads.length === 0
                    ? "No prospects yet. Use Find Leads above or launch an AI Agent."
                    : "No leads match this filter."}
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                {filteredLeads.map((lead) => (
                  <Card key={lead.id}>
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center overflow-hidden shrink-0 border text-xs font-semibold">
                            {lead.avatar_url ? (
                              <img
                                src={lead.avatar_url}
                                alt={lead.contact_name || lead.company_name}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  (e.currentTarget as HTMLImageElement).style.display = "none";
                                }}
                              />
                            ) : (
                              (lead.contact_name || lead.company_name || "?")
                                .split(/\s+/)
                                .slice(0, 2)
                                .map((s: string) => s[0]?.toUpperCase())
                                .join("")
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h4 className="font-semibold text-sm">{lead.company_name}</h4>
                              <Badge variant={lead.score === "hot" ? "default" : "secondary"} className="text-[10px] uppercase">
                                {lead.score}
                              </Badge>
                              <Badge variant="outline" className="text-[10px] capitalize">
                                {String(lead.status || "new").replace(/_/g, " ")}
                              </Badge>
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {[lead.contact_name, lead.role_title, lead.location].filter(Boolean).join(" • ")}
                            </p>

                            <div className="mt-2 space-y-1 text-xs">
                              <p className="flex flex-wrap items-center gap-1.5">
                                <Phone className="w-3 h-3 text-muted-foreground shrink-0" />
                                {lead.phone ? (
                                  <>
                                    {lead.whatsapp_status === "not_on_whatsapp" ? (
                                      <span className="font-medium text-muted-foreground">{lead.phone}</span>
                                    ) : (
                                      <a
                                        href={(() => {
                                          let digits = String(lead.phone || "").replace(/\D/g, "");
                                          if (/^0[789][01]\d{8}$/.test(digits)) {
                                            digits = `234${digits.slice(1)}`;
                                          }
                                          const text = lead.personalized_message
                                            ? `?text=${encodeURIComponent(String(lead.personalized_message))}`
                                            : "";
                                          return `https://wa.me/${digits}${text}`;
                                        })()}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
                                        title="Open directly in WhatsApp"
                                      >
                                        {lead.phone}
                                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                                      </a>
                                    )}
                                    {lead.whatsapp_status === "verified" ? (
                                      <Badge variant="outline" className="text-[9px] text-emerald-700 border-emerald-300 bg-emerald-50 px-1.5 py-0">
                                        On WhatsApp
                                      </Badge>
                                    ) : lead.whatsapp_status === "not_on_whatsapp" ? (
                                      <Badge variant="outline" className="text-[9px] text-red-700 border-red-300 bg-red-50 px-1.5 py-0">
                                        Not on WhatsApp
                                      </Badge>
                                    ) : (
                                      <Badge variant="outline" className="text-[9px] text-muted-foreground px-1.5 py-0">
                                        Unverified
                                      </Badge>
                                    )}
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setEditingLead({ ...lead })}
                                    className="text-amber-600 hover:underline"
                                  >
                                    Add phone or click Enrich
                                  </button>
                                )}
                                {Array.isArray(lead.enrichment_data?.allPhonesFound) &&
                                  lead.enrichment_data.allPhonesFound
                                    .filter((p: string) => p !== lead.phone)
                                    .slice(0, 2)
                                    .map((altPhone: string) => (
                                      <button
                                        type="button"
                                        key={altPhone}
                                        onClick={() => updateLeadMutation.mutate({ id: lead.id, phone: altPhone })}
                                        className="text-[10px] px-1.5 py-0.5 rounded bg-muted hover:bg-muted/80 text-muted-foreground"
                                      >
                                        +{altPhone}
                                      </button>
                                    ))}
                              </p>

                              {lead.email && (
                                <p className="flex flex-wrap items-center gap-1.5">
                                  <Mail className="w-3 h-3 text-muted-foreground shrink-0" />
                                  <span className="truncate">{lead.email}</span>
                                  {lead.email_verified && (
                                    <Badge variant="outline" className="text-[9px] text-emerald-700 border-emerald-300 px-1 py-0">
                                      Verified
                                    </Badge>
                                  )}
                                </p>
                              )}

                              {(lead.linkedin_url || lead.website) && (
                                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                                  {lead.linkedin_url && (
                                    <a
                                      href={lead.linkedin_url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[#0A66C2] hover:underline"
                                    >
                                      <Linkedin className="w-3 h-3" /> Profile
                                    </a>
                                  )}
                                  {lead.website && (
                                    <a
                                      href={lead.website.startsWith("http") ? lead.website : `https://${lead.website}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
                                    >
                                      <Globe className="w-3 h-3" /> Website
                                    </a>
                                  )}
                                </div>
                              )}
                              {lead.outreach_reason && (
                                <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2 py-1 mt-1 line-clamp-2">
                                  <span className="font-semibold">Promo / Reason:</span> {lead.outreach_reason}
                                </p>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-muted-foreground"
                            onClick={() => setEditingLead({ ...lead })}
                            title="Edit Lead"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-destructive"
                            onClick={() => deleteLeadMutation.mutate(lead.id)}
                            title="Delete Lead"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>

                      {lead.personalized_message && (
                        <div className="p-2.5 rounded-md bg-muted/40 border text-xs whitespace-pre-wrap">
                          {lead.personalized_message}
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={enrichingLeadId === lead.id}
                          onClick={() => enrichLeadMutation.mutate(lead.id)}
                          className="h-8 gap-1 text-xs"
                        >
                          {enrichingLeadId === lead.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Search className="w-3.5 h-3.5" />
                          )}
                          Enrich
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={generateMessageMutation.isPending}
                          onClick={() => {
                            setMessageModalLead(lead);
                            setCustomMessageReason(lead.outreach_reason || "");
                          }}
                          className="h-8 gap-1 text-xs"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {lead.personalized_message ? "Rewrite AI" : "Write Message"}
                        </Button>
                        <Button
                          size="sm"
                          disabled={
                            !lead.phone ||
                            lead.whatsapp_status === "not_on_whatsapp" ||
                            sendWhatsAppMutation.isPending
                          }
                          onClick={() => sendWhatsAppMutation.mutate({ leadId: lead.id, isFollowUp: false })}
                          className="h-8 gap-1 text-xs bg-green-600 hover:bg-green-700"
                        >
                          <Send className="w-3.5 h-3.5" />
                          {lead.whatsapp_status === "not_on_whatsapp" ? "Not on WhatsApp" : "Send WhatsApp"}
                        </Button>
                        {lead.phone && lead.whatsapp_status !== "not_on_whatsapp" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={openLeadChatMutation.isPending}
                            onClick={() => openLeadChatMutation.mutate(lead)}
                            className="h-8 gap-1 text-xs border-green-600 text-green-700 hover:bg-green-50"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            Chat
                          </Button>
                        )}
                        {lead.follow_up_message && lead.status === "contacted" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={
                              !lead.phone ||
                              lead.whatsapp_status === "not_on_whatsapp" ||
                              sendWhatsAppMutation.isPending
                            }
                            onClick={() => sendWhatsAppMutation.mutate({ leadId: lead.id, isFollowUp: true })}
                            className="h-8 gap-1 text-xs"
                          >
                            <Clock className="w-3.5 h-3.5" /> Follow-Up
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          {/* ─── TAB 3: BOOKINGS & BOOKING LINK ─── */}
          <TabsContent value="bookings" className="space-y-4">
            <Card>
              <CardContent className="p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">Your Personal Call Booking Link</p>
                    <p className="text-xs sm:text-sm text-emerald-700 font-medium truncate mt-0.5">
                      {profile?.bookingUrl || profile?.internalBookingUrl}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 shrink-0">
                    <Button size="sm" variant="outline" onClick={copyBookingUrl} className="h-8 text-xs">
                      <Copy className="w-3.5 h-3.5 mr-1" /> Copy Link
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => window.open(profile?.bookingUrl || profile?.internalBookingUrl, "_blank")}
                      className="h-8 text-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5 mr-1" /> Preview
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowBookingSettings((v) => !v)}
                      className="h-8 text-xs"
                    >
                      {showBookingSettings ? "Hide Settings" : "Booking Settings"}
                    </Button>
                  </div>
                </div>

                {showBookingSettings && (
                  <div className="pt-3 border-t space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Custom Booking Slug</Label>
                        <Input
                          value={profileForm.bookingSlug}
                          onChange={(e) => setProfileForm({ ...profileForm, bookingSlug: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Call Duration (min)</Label>
                        <Input
                          type="number"
                          min={15}
                          max={120}
                          value={profileForm.meeting_duration_min}
                          onChange={(e) =>
                            setProfileForm({ ...profileForm, meeting_duration_min: Number(e.target.value) })
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Meeting Location</Label>
                        <Input
                          value={profileForm.meeting_location}
                          onChange={(e) => setProfileForm({ ...profileForm, meeting_location: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">External Calendly / Cal.com (optional)</Label>
                        <Input
                          placeholder="Leave blank to use built-in booking page"
                          value={profileForm.external_booking_url}
                          onChange={(e) => setProfileForm({ ...profileForm, external_booking_url: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Start Hour (24h)</Label>
                        <Input
                          type="number"
                          min={6}
                          max={20}
                          value={profileForm.slot_start_hour}
                          onChange={(e) => setProfileForm({ ...profileForm, slot_start_hour: Number(e.target.value) })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">End Hour (24h)</Label>
                        <Input
                          type="number"
                          min={8}
                          max={22}
                          value={profileForm.slot_end_hour}
                          onChange={(e) => setProfileForm({ ...profileForm, slot_end_hour: Number(e.target.value) })}
                        />
                      </div>
                    </div>
                    <Button
                      size="sm"
                      disabled={saveProfileMutation.isPending}
                      onClick={() => saveProfileMutation.mutate()}
                    >
                      Save Booking Settings
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {bookings.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  No calls booked yet. Share your booking link in AI outreach to start filling your calendar.
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3">
                {bookings.map((b) => (
                  <Card key={b.id}>
                    <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          <span className="font-semibold text-sm">{b.visitor_name}</span>
                          {b.company_name && (
                            <span className="text-xs text-muted-foreground">({b.company_name})</span>
                          )}
                          <Badge variant={b.status === "completed" ? "default" : "outline"} className="text-[10px] capitalize">
                            {b.status}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {b.scheduled_date} at {b.scheduled_time} • {b.phone}
                          {b.email ? ` • ${b.email}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={confirmingBookingId === b.id}
                          onClick={() => confirmBookingWhatsAppMutation.mutate(b.id)}
                          className="h-8 text-xs gap-1.5 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                        >
                          {confirmingBookingId === b.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          Confirm on WhatsApp
                        </Button>
                        <Select
                          value={b.status}
                          onValueChange={(status) => updateBookingMutation.mutate({ id: b.id, status })}
                        >
                          <SelectTrigger className="w-full sm:w-32 h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="scheduled">Scheduled</SelectItem>
                            <SelectItem value="completed">Completed</SelectItem>
                            <SelectItem value="no_show">No-Show</SelectItem>
                            <SelectItem value="cancelled">Cancelled</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </main>

      {/* Add Lead Modal */}
      <Dialog open={showAddLead} onOpenChange={setShowAddLead}>
        <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add B2B Lead</DialogTitle>
            <DialogDescription>Enter a prospect and their WhatsApp number.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Company Name *</Label>
                <Input
                  value={leadForm.company_name}
                  onChange={(e) => setLeadForm({ ...leadForm, company_name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>Contact Name</Label>
                <Input
                  value={leadForm.contact_name}
                  onChange={(e) => setLeadForm({ ...leadForm, contact_name: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>WhatsApp Phone</Label>
                <Input
                  placeholder="e.g. 234803..."
                  value={leadForm.phone}
                  onChange={(e) => setLeadForm({ ...leadForm, phone: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>Role / Title</Label>
                <Input
                  value={leadForm.role_title}
                  onChange={(e) => setLeadForm({ ...leadForm, role_title: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Email</Label>
                <Input
                  type="email"
                  value={leadForm.email}
                  onChange={(e) => setLeadForm({ ...leadForm, email: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>Website</Label>
                <Input
                  value={leadForm.website}
                  onChange={(e) => setLeadForm({ ...leadForm, website: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Profile Link (optional)</Label>
              <Input
                value={leadForm.linkedin_url}
                onChange={(e) => setLeadForm({ ...leadForm, linkedin_url: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddLead(false)}>Cancel</Button>
            <Button
              disabled={addLeadMutation.isPending || !leadForm.company_name.trim()}
              onClick={() => addLeadMutation.mutate()}
            >
              Add Lead
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Lead Modal */}
      <Dialog open={Boolean(editingLead)} onOpenChange={(open) => !open && setEditingLead(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit B2B Lead</DialogTitle>
            <DialogDescription>Update contact details or custom outreach message.</DialogDescription>
          </DialogHeader>
          {editingLead && (
            <div className="space-y-3 py-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Company Name *</Label>
                  <Input
                    value={editingLead.company_name || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, company_name: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Contact Name</Label>
                  <Input
                    value={editingLead.contact_name || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, contact_name: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>WhatsApp Phone</Label>
                  <Input
                    value={editingLead.phone || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, phone: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Role / Title</Label>
                  <Input
                    value={editingLead.role_title || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, role_title: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Email</Label>
                  <Input
                    type="email"
                    value={editingLead.email || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, email: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Score</Label>
                  <Select
                    value={editingLead.score || "warm"}
                    onValueChange={(score) => setEditingLead({ ...editingLead, score })}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="hot">Hot</SelectItem>
                      <SelectItem value="warm">Warm</SelectItem>
                      <SelectItem value="cold">Cold</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label>WhatsApp Outreach Message</Label>
                <Textarea
                  rows={3}
                  value={editingLead.personalized_message || ""}
                  onChange={(e) =>
                    setEditingLead({ ...editingLead, personalized_message: e.target.value })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>Follow-Up Message</Label>
                <Textarea
                  rows={2}
                  value={editingLead.follow_up_message || ""}
                  onChange={(e) =>
                    setEditingLead({ ...editingLead, follow_up_message: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingLead(null)}>Cancel</Button>
            <Button
              disabled={updateLeadMutation.isPending || !editingLead?.company_name?.trim()}
              onClick={() => updateLeadMutation.mutate(editingLead)}
            >
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Custom Message Reason Modal */}
      <Dialog
        open={Boolean(messageModalLead)}
        onOpenChange={(open) => {
          if (!open) {
            setMessageModalLead(null);
            setCustomMessageReason("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600" />
              Write Custom AI Message
            </DialogTitle>
            <DialogDescription>
              {messageModalLead
                ? `Tell the AI the promo or reason you are reaching out to ${messageModalLead.contact_name || messageModalLead.company_name}.`
                : "Customize the outreach reason for this lead."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="custom-message-reason">Promo / Outreach Reason</Label>
            <Textarea
              id="custom-message-reason"
              rows={4}
              placeholder="e.g. We are offering 20% off solar installation packages for hotels in Lagos this month..."
              value={customMessageReason}
              onChange={(e) => setCustomMessageReason(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              The AI writes both the initial WhatsApp message and follow-up in your name using this exact reason and your booking link.
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMessageModalLead(null);
                setCustomMessageReason("");
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={generateMessageMutation.isPending || !messageModalLead}
              onClick={() =>
                generateMessageMutation.mutate({
                  leadId: messageModalLead.id,
                  customReason: customMessageReason,
                })
              }
              className="bg-emerald-600 hover:bg-emerald-700"
            >
              {generateMessageMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-1 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 mr-1" />
              )}
              Generate Message
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
