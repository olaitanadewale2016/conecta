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
import { useLocation } from "wouter";
import {
  Target,
  Sparkles,
  Send,
  CalendarCheck,
  Link2,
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
  ArrowRight,
  Wand2,
} from "lucide-react";

const AGENT_PROMPT_TEMPLATES = [
  {
    label: "Healthcare Decision Makers",
    prompt:
      "Find private hospitals and clinics in Lagos, pitch Medical Directors & Founders our digital booking solution, follow up after 24h, and book a demo call.",
  },
  {
    label: "Hotels & Hospitality",
    prompt:
      "Target boutique hotels and resorts in Victoria Island and Lekki, reach out to General Managers & HR Directors on WhatsApp, follow up in 24h, and invite them to book a strategy call.",
  },
  {
    label: "B2B Tech & Agencies",
    prompt:
      "Discover digital agencies and fintech startups in Nigeria, message Founders & Heads of Growth with a concise WhatsApp intro + call booking link, and follow up automatically.",
  },
  {
    label: "Schools & Education",
    prompt:
      "Find private secondary schools and academies in Abuja and Lagos, connect with School Directors & Administrators, send personalized outreach, and schedule discovery calls.",
  },
];

export default function LeadAgent() {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("agents");
  const [selectedAgentId, setSelectedAgentId] = useState<number | "all">("all");
  const [showAddLead, setShowAddLead] = useState(false);
  const [editingLead, setEditingLead] = useState<any | null>(null);
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverLocation, setDiscoverLocation] = useState("Lagos, Nigeria");
  const [targetRoles, setTargetRoles] = useState("Founder, CEO, Director, HR Manager");
  const [enrichingLeadId, setEnrichingLeadId] = useState<number | null>(null);
  const [runningAgentId, setRunningAgentId] = useState<number | null>(null);
  const [confirmingBookingId, setConfirmingBookingId] = useState<number | null>(null);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadFilter, setLeadFilter] = useState<
    "all" | "wa_verified" | "has_phone" | "has_email" | "hot" | "contacted" | "booked"
  >("all");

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

  useEffect(() => {
    if (profile) {
      setProfileForm({
        business_name: profile.business_name || "",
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
  }, [profile]);

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/agents"] });
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/leads"] });
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/profile"] });
    queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/bookings"] });
  };

  const createAgentMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/lead-agent/agents", {
        goalPrompt: agentPrompt,
        name: agentName.trim() || undefined,
        ...agentOptions,
        runNow: true,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to create agent");
      return json;
    },
    onSuccess: (json) => {
      const a = json?.data;
      const cyc = json?.cycleSummary;
      toast({
        title: `AI Agent "${a?.name || "Agent"}" launched!`,
        description:
          cyc?.summaryText || "Your autonomous outreach workflow is active.",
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
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/agents"] });
    },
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

  const saveProfileMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/lead-agent/profile", profileForm);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to save settings");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Saved", description: "Lead Agent & booking link updated." });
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
      toast({
        title: "Business analyzed!",
        description: "Your Ideal Customer Profile and outreach templates are ready.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/profile"] });
    },
    onError: (err: any) =>
      toast({ title: "Analysis error", description: err.message, variant: "destructive" }),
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
      const withEmail = data.filter((l: any) => l.email).length;
      toast({
        title: data.length > 0 ? `Found ${data.length} fresh B2B leads` : "No additional new leads found",
        description:
          data.length > 0
            ? `${withPhone} phone (${onWa} on WhatsApp) • ${withEmail} email`
            : "Try a different industry keyword or city for more fresh leads.",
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
    onSuccess: (json) => {
      const d = json?.data;
      toast({
        title: "Lead enriched",
        description:
          [
            d?.contact_name && `Contact: ${d.contact_name}`,
            d?.email && `Email found`,
            d?.phone && `Phone found`,
            d?.linkedin_url && `Profile linked`,
          ]
            .filter(Boolean)
            .join(" • ") || "Checked business profile details.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/leads"] });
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
    mutationFn: async (leadId: number) => {
      const res = await apiRequest("POST", `/api/lead-agent/leads/${leadId}/generate-message`, {});
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to write message");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Personalized message ready", description: "Includes your booking link." });
      queryClient.invalidateQueries({ queryKey: ["/api/lead-agent/leads"] });
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err.message, variant: "destructive" }),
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
        title: "WhatsApp verification complete",
        description: `${json?.onWhatsApp || 0} on WhatsApp • ${json?.notOnWhatsApp || 0} not on WhatsApp (${json?.skippedNoPhone || 0} without phone).`,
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
        description: `Checked ${json?.processed || 0} leads and updated ${json?.enriched || 0}.`,
      });
      refreshAll();
    },
    onError: (err: any) =>
      toast({ title: "Bulk enrich failed", description: err.message, variant: "destructive" }),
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
        title: "Synced to WhatsApp Contacts",
        description: `Imported ${json?.imported || 0} new contacts (${json?.skipped || 0} skipped).`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/contacts"] });
    },
    onError: (err: any) =>
      toast({ title: "Import failed", description: err.message, variant: "destructive" }),
  });

  const handleExportLeads = (format: "csv" | "xlsx") => {
    window.open(`/api/lead-agent/leads/export?format=${format}`, "_blank");
  };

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
      toast({
        title: "Booking confirmed on WhatsApp",
        description: "Confirmation message sent to attendee.",
      });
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
        <Header title="AI Lead Agent" subtitle="Autonomous B2B prospecting, outreach, follow-ups & call booking" />
        <div className="p-6 flex justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  if (entitlement && !entitlement.allowed) {
    return (
      <div className="flex-1 min-h-screen dots-bg">
        <Header title="AI Lead Agent" subtitle="Autonomous B2B prospecting, outreach, follow-ups & call booking" />
        <main className="p-4 sm:p-6 max-w-2xl mx-auto py-16">
          <Card className="text-center border-2">
            <CardContent className="p-8 space-y-4">
              <div className="mx-auto w-14 h-14 rounded-full bg-amber-100 flex items-center justify-center">
                <Lock className="w-7 h-7 text-amber-600" />
              </div>
              <h2 className="text-xl font-bold">Upgrade to Unlock AI Lead Agents</h2>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Build multiple autonomous AI Lead Agents, discover verified WhatsApp B2B buyers,
                automate follow-ups, and confirm call bookings—available on{" "}
                <strong>Professional (₦15,000/mo • 5 searches/mo)</strong> and{" "}
                <strong>Enterprise (₦45,000/mo • Unlimited)</strong>.
              </p>
              <Button onClick={() => setLocation("/settings?tab=billing")} className="bg-green-600 hover:bg-green-700">
                Upgrade Plan
              </Button>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  const icp = profile?.icp_summary || {};
  const scopedLeads =
    selectedAgentId === "all" ? leads : leads.filter((l) => l.agent_id === selectedAgentId);
  const contactedCount = scopedLeads.filter((l) =>
    ["contacted", "follow_up_sent", "replied", "booked"].includes(l.status)
  ).length;
  const followedUpCount = scopedLeads.filter(
    (l) => Number(l.follow_up_count || 0) > 0 || l.status === "follow_up_sent"
  ).length;
  const withPhoneCount = scopedLeads.filter((l) => Boolean(l.phone)).length;
  const waVerifiedCount = scopedLeads.filter((l) => l.whatsapp_status === "verified").length;
  const withEmailCount = scopedLeads.filter((l) => Boolean(l.email)).length;
  const bookedCount = bookings.filter((b) => b.status === "scheduled" || b.status === "completed").length;
  const activeAgentCount = agents.filter((a) => a.status === "active").length;

  const filteredLeads = scopedLeads.filter((l) => {
    if (leadFilter === "wa_verified" && l.whatsapp_status !== "verified") return false;
    if (leadFilter === "has_phone" && !l.phone) return false;
    if (leadFilter === "has_email" && !l.email) return false;
    if (leadFilter === "hot" && l.score !== "hot") return false;
    if (leadFilter === "contacted" && !["contacted", "follow_up_sent", "replied"].includes(l.status)) return false;
    if (leadFilter === "booked" && l.status !== "booked") return false;

    const q = leadSearch.trim().toLowerCase();
    if (!q) return true;
    return [l.company_name, l.contact_name, l.role_title, l.industry, l.location, l.phone, l.email]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  });

  return (
    <div className="flex-1 min-h-screen min-w-0 max-w-full overflow-x-hidden dots-bg">
      <Header
        title="AI Lead Agent Studio"
        subtitle="Create autonomous AI agents that scale prospects, message on WhatsApp, follow up & confirm bookings"
      />

      <main className="p-4 sm:p-6 max-w-7xl mx-auto space-y-5">
        {/* Top KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <Card>
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground">AI Lead Agents</p>
                <p className="text-2xl font-bold mt-1">{agents.length}</p>
                <p className="text-[11px] text-emerald-600 mt-0.5">{activeAgentCount} active</p>
              </div>
              <div className="w-10 h-10 rounded-lg bg-violet-100 text-violet-700 flex items-center justify-center">
                <Bot className="w-5 h-5" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground">B2B Prospects</p>
                <p className="text-2xl font-bold mt-1">{scopedLeads.length}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {waVerifiedCount} on WhatsApp • {withEmailCount} email
                </p>
              </div>
              <div className="w-10 h-10 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center">
                <Target className="w-5 h-5" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground">Outreach & Follow-Ups</p>
                <p className="text-2xl font-bold mt-1 text-blue-600">{contactedCount}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {followedUpCount} followed up
                </p>
              </div>
              <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
                <Send className="w-5 h-5" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Calls Booked</p>
                <p className="text-2xl font-bold mt-1 text-emerald-600">{bookedCount}</p>
                <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                  /book/{profile?.booking_slug}
                </p>
              </div>
              <Button size="icon" variant="outline" className="h-9 w-9 shrink-0" onClick={copyBookingUrl} title="Copy booking link">
                <Copy className="w-4 h-4" />
              </Button>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <div className="overflow-x-auto pb-1">
            <TabsList className="inline-flex w-auto sm:grid sm:grid-cols-4 sm:w-full">
              <TabsTrigger value="agents" className="gap-1.5 whitespace-nowrap">
                <Bot className="w-4 h-4" /> Agents & Leads ({scopedLeads.length})
              </TabsTrigger>
              <TabsTrigger value="icp" className="gap-1.5 whitespace-nowrap">
                <Target className="w-4 h-4" /> Business & ICP
              </TabsTrigger>
              <TabsTrigger value="booking" className="gap-1.5 whitespace-nowrap">
                <Link2 className="w-4 h-4" /> Booking Link
              </TabsTrigger>
              <TabsTrigger value="calendar" className="gap-1.5 whitespace-nowrap">
                <CalendarCheck className="w-4 h-4" /> Call Bookings ({bookings.length})
              </TabsTrigger>
            </TabsList>
          </div>

          {/* ─── TAB 1: MULTI-AGENT WORKFLOW STUDIO + LEADS ─── */}
          <TabsContent value="agents" className="space-y-5">
            {/* Prompt-Driven Autonomous Agent Builder */}
            <Card className="border-primary/20 shadow-sm">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Wand2 className="w-4 h-4 text-primary" />
                      Launch a New AI Lead Agent from Instructions
                    </CardTitle>
                    <CardDescription className="mt-0.5">
                      Type what you want to achieve — your agent scales prospects, verifies WhatsApp numbers,
                      messages decision-makers, sends follow-ups, and confirms bookings automatically.
                    </CardDescription>
                  </div>
                  {leadQuota && (
                    <Badge
                      variant={
                        leadQuota.isUnlimited
                          ? "default"
                          : leadQuota.remaining > 0
                          ? "secondary"
                          : "destructive"
                      }
                      className="text-xs"
                    >
                      {leadQuota.isUnlimited
                        ? `Unlimited Monthly Searches (${leadQuota.planName})`
                        : `${leadQuota.usedThisMonth}/${leadQuota.limit} monthly searches used (${leadQuota.remaining} left)`}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {AGENT_PROMPT_TEMPLATES.map((tpl) => (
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

                <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                  <Input
                    className="md:col-span-1"
                    placeholder="Agent name (optional)"
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                  />
                  <Textarea
                    rows={2}
                    className="md:col-span-3 min-h-[42px]"
                    placeholder='Describe your goal, e.g. "Find boutique hotels in Lagos, pitch General Managers & HR on WhatsApp, follow up after 24h, and book demo calls."'
                    value={agentPrompt}
                    onChange={(e) => setAgentPrompt(e.target.value)}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <Switch
                        checked={agentOptions.autoFindLeads}
                        onCheckedChange={(v) => setAgentOptions({ ...agentOptions, autoFindLeads: v })}
                      />
                      <span>Auto-Scale Leads</span>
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
                      <span>Auto Follow-Up ({agentOptions.followUpDelayHours}h)</span>
                    </label>
                  </div>

                  <Button
                    disabled={!agentPrompt.trim() || createAgentMutation.isPending}
                    onClick={() => createAgentMutation.mutate()}
                    className="bg-green-600 hover:bg-green-700 gap-1.5"
                  >
                    {createAgentMutation.isPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    Launch AI Agent
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Active Agents Cards */}
            {agents.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">Your AI Lead Agents ({agents.length})</h3>
                  {selectedAgentId !== "all" && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setSelectedAgentId("all")}>
                      Show All Prospects
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {agents.map((agent) => {
                    const isSelected = selectedAgentId === agent.id;
                    const isRunning = runningAgentId === agent.id;
                    return (
                      <Card
                        key={agent.id}
                        className={`transition-all cursor-pointer ${
                          isSelected ? "ring-2 ring-primary border-primary" : "hover:border-primary/40"
                        }`}
                        onClick={() => setSelectedAgentId(isSelected ? "all" : agent.id)}
                      >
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
                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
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

                          {agent.last_run_summary && (
                            <p className="text-[11px] text-muted-foreground truncate">
                              {agent.last_run_summary}
                            </p>
                          )}

                          <div
                            className="flex items-center justify-between gap-2 pt-1 border-t"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isRunning}
                              onClick={() => runAgentMutation.mutate(agent.id)}
                              className="h-7 text-xs gap-1 flex-1"
                            >
                              {isRunning ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Play className="w-3 h-3" />
                              )}
                              Run Cycle Now
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-destructive shrink-0"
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
              </div>
            )}

            {/* Live Workflow Pipeline Bar */}
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <Badge variant="outline" className="gap-1 py-1">
                      1. Discover ({scopedLeads.length})
                    </Badge>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground hidden sm:inline" />
                    <Badge variant="outline" className="gap-1 py-1 border-emerald-300 text-emerald-700 bg-emerald-50">
                      2. WhatsApp Verified ({waVerifiedCount})
                    </Badge>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground hidden sm:inline" />
                    <Badge variant="outline" className="gap-1 py-1 border-blue-300 text-blue-700 bg-blue-50">
                      3. Messaged ({contactedCount})
                    </Badge>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground hidden sm:inline" />
                    <Badge variant="outline" className="gap-1 py-1">
                      4. Follow-Up ({followedUpCount})
                    </Badge>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground hidden sm:inline" />
                    <Badge variant="outline" className="gap-1 py-1 border-violet-300 text-violet-700 bg-violet-50">
                      5. Confirmed Bookings ({bookedCount})
                    </Badge>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Quick Prospect Search & Bulk Tools (Clean — no internal source names shown) */}
            <Card>
              <CardContent className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {selectedAgentId === "all"
                      ? "All B2B Prospects"
                      : `Prospects for: ${agents.find((a) => a.id === selectedAgentId)?.name || "Selected Agent"}`}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={withPhoneCount === 0 || verifyWhatsAppMutation.isPending}
                      onClick={() => verifyWhatsAppMutation.mutate()}
                      className="h-7 text-xs gap-1 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                    >
                      {verifyWhatsAppMutation.isPending ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3 h-3" />
                      )}
                      Verify WhatsApp ({withPhoneCount})
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={leads.length === 0 || bulkEnrichMutation.isPending}
                      onClick={() => bulkEnrichMutation.mutate()}
                      className="h-7 text-xs gap-1"
                    >
                      {bulkEnrichMutation.isPending ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      Enrich Missing
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={withPhoneCount === 0 || importContactsMutation.isPending}
                      onClick={() => importContactsMutation.mutate()}
                      className="h-7 text-xs gap-1"
                    >
                      {importContactsMutation.isPending ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <UserPlus className="w-3 h-3" />
                      )}
                      Push to Contacts
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={leads.length === 0}
                      onClick={() => handleExportLeads("csv")}
                      className="h-7 text-xs gap-1"
                    >
                      <Download className="w-3 h-3" /> CSV
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={leads.length === 0}
                      onClick={() => handleExportLeads("xlsx")}
                      className="h-7 text-xs gap-1"
                    >
                      <FileSpreadsheet className="w-3 h-3" /> Excel
                    </Button>
                  </div>
                </div>

                <div className="flex flex-col lg:flex-row gap-2.5 items-stretch lg:items-center">
                  <Input
                    className="flex-1"
                    placeholder='Quick search, e.g. "Hotels, private schools, clinics or tech startups"'
                    value={discoverQuery}
                    onChange={(e) => setDiscoverQuery(e.target.value)}
                  />
                  <Input
                    className="lg:w-52"
                    placeholder="Founder, CEO, Director, HR"
                    value={targetRoles}
                    onChange={(e) => setTargetRoles(e.target.value)}
                  />
                  <Input
                    className="lg:w-40"
                    placeholder="Lagos, Nigeria"
                    value={discoverLocation}
                    onChange={(e) => setDiscoverLocation(e.target.value)}
                  />
                  <Button
                    disabled={discoverMutation.isPending || (leadQuota && !leadQuota.allowed)}
                    onClick={() => discoverMutation.mutate()}
                    className="gap-1.5"
                  >
                    {discoverMutation.isPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Search className="w-4 h-4" />
                    )}
                    Find Leads
                  </Button>
                  {leadQuota && !leadQuota.isUnlimited && !leadQuota.allowed && (
                    <Button
                      variant="default"
                      onClick={() => setLocation("/settings?tab=billing")}
                      className="bg-amber-600 hover:bg-amber-700 text-xs"
                    >
                      Upgrade to Enterprise
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => setShowAddLead(true)} className="gap-1.5">
                    <Plus className="w-4 h-4" /> Add Lead
                  </Button>
                </div>

                {scopedLeads.length > 0 && (
                  <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t items-stretch sm:items-center justify-between">
                    <Input
                      className="sm:max-w-xs h-8 text-xs"
                      placeholder="Filter leads by name, company, phone or email..."
                      value={leadSearch}
                      onChange={(e) => setLeadSearch(e.target.value)}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          ["all", `All (${scopedLeads.length})`],
                          ["wa_verified", `On WhatsApp (${waVerifiedCount})`],
                          ["has_phone", `Has Phone (${withPhoneCount})`],
                          ["has_email", `Has Email (${withEmailCount})`],
                          ["hot", "Hot"],
                          ["contacted", "Contacted"],
                          ["booked", "Booked"],
                        ] as const
                      ).map(([key, label]) => (
                        <Button
                          key={key}
                          size="sm"
                          variant={leadFilter === key ? "default" : "outline"}
                          onClick={() => setLeadFilter(key)}
                          className="h-7 px-2.5 text-[11px]"
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {filteredLeads.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-sm text-muted-foreground">
                  {scopedLeads.length === 0
                    ? "No prospects yet. Launch an AI Agent above or run a quick search."
                    : "No leads match your current filter."}
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {filteredLeads.map((lead) => (
                  <Card key={lead.id} className="hover:shadow-sm transition-shadow">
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
                              {[lead.contact_name, lead.role_title, lead.industry, lead.location]
                                .filter(Boolean)
                                .join(" • ")}
                            </p>
                            <div className="mt-1.5 space-y-1 text-xs">
                              <p className="flex flex-wrap items-center gap-1.5">
                                <Phone className="w-3 h-3 text-muted-foreground shrink-0" />
                                {lead.phone ? (
                                  <>
                                    <span className="font-medium">{lead.phone}</span>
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
                                    className="text-amber-600 hover:underline text-left"
                                  >
                                    No mobile yet — click Enrich or edit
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
                                        title="Switch to this phone number"
                                        className="text-[10px] px-1.5 py-0.5 rounded bg-muted hover:bg-muted/80 text-muted-foreground"
                                      >
                                        +{altPhone}
                                      </button>
                                    ))}
                              </p>
                              {lead.email ? (
                                <p className="flex flex-wrap items-center gap-1.5">
                                  <Mail className="w-3 h-3 text-muted-foreground shrink-0" />
                                  <span className="truncate">{lead.email}</span>
                                  {lead.email_verified && (
                                    <Badge variant="outline" className="text-[9px] text-emerald-700 border-emerald-300 px-1 py-0">
                                      Verified
                                    </Badge>
                                  )}
                                </p>
                              ) : (
                                <p className="flex items-center gap-1.5 text-muted-foreground">
                                  <Mail className="w-3 h-3 shrink-0" />
                                  <span>No email yet — click Enrich</span>
                                </p>
                              )}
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
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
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

                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={enrichingLeadId === lead.id}
                          onClick={() => enrichLeadMutation.mutate(lead.id)}
                          className="gap-1.5 text-xs"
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
                          onClick={() => generateMessageMutation.mutate(lead.id)}
                          className="gap-1.5 text-xs"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {lead.personalized_message ? "Rewrite with AI" : "Write Message"}
                        </Button>
                        <Button
                          size="sm"
                          disabled={
                            !lead.phone ||
                            lead.whatsapp_status === "not_on_whatsapp" ||
                            sendWhatsAppMutation.isPending
                          }
                          onClick={() => sendWhatsAppMutation.mutate({ leadId: lead.id, isFollowUp: false })}
                          className="gap-1.5 text-xs bg-green-600 hover:bg-green-700"
                        >
                          <Send className="w-3.5 h-3.5" />
                          {lead.whatsapp_status === "not_on_whatsapp" ? "Not on WhatsApp" : "Send WhatsApp"}
                        </Button>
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
                            className="gap-1.5 text-xs"
                          >
                            <Clock className="w-3.5 h-3.5" /> Send Follow-Up
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          {/* ─── TAB 2: BUSINESS & ICP ─── */}
          <TabsContent value="icp">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Train Your Lead Agents</CardTitle>
                  <CardDescription>
                    Paste your website URL or describe what you sell. Every AI Lead Agent uses this
                    knowledge base to target the right decision-makers.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <Label>Business Name</Label>
                    <Input
                      placeholder="e.g. Lagos Solar Solutions"
                      value={profileForm.business_name}
                      onChange={(e) => setProfileForm({ ...profileForm, business_name: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Website URL (optional)</Label>
                    <div className="flex gap-2">
                      <Globe className="w-4 h-4 text-muted-foreground mt-3 shrink-0" />
                      <Input
                        placeholder="https://yourbusiness.com"
                        value={profileForm.website_url}
                        onChange={(e) => setProfileForm({ ...profileForm, website_url: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Core Offer & Value Proposition</Label>
                    <Textarea
                      rows={4}
                      placeholder="e.g. We supply commercial solar inverters to hotels, schools, and supermarkets in Lagos and Abuja with 12-month warranty."
                      value={profileForm.instructions}
                      onChange={(e) => setProfileForm({ ...profileForm, instructions: e.target.value })}
                    />
                  </div>
                  <Button
                    className="w-full gap-2"
                    disabled={analyzeMutation.isPending}
                    onClick={() => analyzeMutation.mutate()}
                  >
                    {analyzeMutation.isPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    Analyze Business & Build ICP
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">AI Ideal Customer Profile</CardTitle>
                  <CardDescription>Shared brain used across your autonomous agents</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  {icp?.summary ? (
                    <>
                      <p className="text-muted-foreground">{icp.summary}</p>
                      <div>
                        <p className="font-semibold mb-1.5">Target Industries</p>
                        <div className="flex flex-wrap gap-1.5">
                          {(icp.targetIndustries || []).map((x: string, i: number) => (
                            <Badge key={i} variant="secondary">{x}</Badge>
                          ))}
                        </div>
                      </div>
                      <div>
                        <p className="font-semibold mb-1.5">Decision Makers</p>
                        <div className="flex flex-wrap gap-1.5">
                          {(icp.buyerTitles || []).map((x: string, i: number) => (
                            <Badge key={i} variant="outline">{x}</Badge>
                          ))}
                        </div>
                      </div>
                      {icp.whatsappOpenerTemplate && (
                        <div className="p-3 rounded-lg bg-muted/40 border space-y-1">
                          <p className="text-xs font-semibold">Suggested WhatsApp Opener</p>
                          <p className="text-xs text-muted-foreground whitespace-pre-wrap">
                            {icp.whatsappOpenerTemplate}
                          </p>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="py-10 text-center text-muted-foreground text-xs">
                      Enter your website URL or offer and click{" "}
                      <strong>Analyze Business & Build ICP</strong>.
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* ─── TAB 3: BOOKING LINK SETTINGS ─── */}
          <TabsContent value="booking">
            <Card className="max-w-2xl">
              <CardHeader>
                <CardTitle className="text-base">Your Personal Call Booking Link</CardTitle>
                <CardDescription>
                  Included automatically in agent outreach & follow-ups. New bookings trigger an
                  automatic WhatsApp confirmation.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-emerald-900 truncate">
                    {profile?.bookingUrl || profile?.internalBookingUrl}
                  </span>
                  <div className="flex gap-1.5 shrink-0">
                    <Button size="sm" variant="outline" onClick={copyBookingUrl}>
                      <Copy className="w-3.5 h-3.5 mr-1" /> Copy
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => window.open(profile?.bookingUrl || profile?.internalBookingUrl, "_blank")}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Custom Booking Slug</Label>
                    <Input
                      value={profileForm.bookingSlug}
                      onChange={(e) => setProfileForm({ ...profileForm, bookingSlug: e.target.value })}
                      placeholder="your-business"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Call Duration (minutes)</Label>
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
                </div>

                <div className="space-y-1.5">
                  <Label>Meeting Location / Channel</Label>
                  <Input
                    value={profileForm.meeting_location}
                    onChange={(e) => setProfileForm({ ...profileForm, meeting_location: e.target.value })}
                    placeholder="WhatsApp Call / Google Meet"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>Optional External Booking URL (Calendly / Cal.com)</Label>
                  <Input
                    value={profileForm.external_booking_url}
                    onChange={(e) => setProfileForm({ ...profileForm, external_booking_url: e.target.value })}
                    placeholder="Leave blank to use your built-in Conecta booking page"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Available From (Hour 24h)</Label>
                    <Input
                      type="number"
                      min={6}
                      max={20}
                      value={profileForm.slot_start_hour}
                      onChange={(e) => setProfileForm({ ...profileForm, slot_start_hour: Number(e.target.value) })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Available Until (Hour 24h)</Label>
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
                  disabled={saveProfileMutation.isPending}
                  onClick={() => saveProfileMutation.mutate()}
                  className="gap-1.5"
                >
                  {saveProfileMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                  Save Booking Settings
                </Button>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ─── TAB 4: CALL BOOKINGS TRACKER ─── */}
          <TabsContent value="calendar">
            {bookings.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-sm text-muted-foreground">
                  No calls booked yet. Share your booking link in outreach messages to start filling
                  your calendar.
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
                        {b.notes && <p className="text-xs text-gray-600">{b.notes}</p>}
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
                          <SelectTrigger className="w-full sm:w-36 h-8 text-xs">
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
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add B2B Lead</DialogTitle>
            <DialogDescription>Enter a target company and WhatsApp number.</DialogDescription>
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
                <Label>WhatsApp Phone (e.g. 234803...)</Label>
                <Input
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
                <Label>Industry</Label>
                <Input
                  value={leadForm.industry}
                  onChange={(e) => setLeadForm({ ...leadForm, industry: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>Location</Label>
                <Input
                  value={leadForm.location}
                  onChange={(e) => setLeadForm({ ...leadForm, location: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Email</Label>
                <Input
                  type="email"
                  placeholder="director@company.com"
                  value={leadForm.email}
                  onChange={(e) => setLeadForm({ ...leadForm, email: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>Website</Label>
                <Input
                  placeholder="https://company.com"
                  value={leadForm.website}
                  onChange={(e) => setLeadForm({ ...leadForm, website: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Profile Link (optional)</Label>
              <Input
                placeholder="https://..."
                value={leadForm.linkedin_url}
                onChange={(e) => setLeadForm({ ...leadForm, linkedin_url: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Notes</Label>
              <Textarea
                rows={2}
                value={leadForm.notes}
                onChange={(e) => setLeadForm({ ...leadForm, notes: e.target.value })}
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
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit B2B Lead</DialogTitle>
            <DialogDescription>
              Update decision-maker details, WhatsApp mobile, email, or outreach script.
            </DialogDescription>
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Website</Label>
                  <Input
                    value={editingLead.website || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, website: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Profile Link</Label>
                  <Input
                    value={editingLead.linkedin_url || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, linkedin_url: e.target.value })}
                  />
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
    </div>
  );
}
