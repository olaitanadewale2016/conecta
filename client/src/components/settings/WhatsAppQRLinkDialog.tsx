import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  CheckCircle2,
  Loader2,
  QrCode,
  RefreshCw,
  Smartphone,
} from "lucide-react";

interface WhatsAppQRLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId?: string | null;
  createNew?: boolean;
  onConnected?: () => void;
}

export function WhatsAppQRLinkDialog({
  open,
  onOpenChange,
  sessionId,
  createNew = false,
  onConnected,
}: WhatsAppQRLinkDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [activeSessionId, setActiveSessionId] = useState<string | null>(
    sessionId || null
  );
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [connectedPhone, setConnectedPhone] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  const connectMutation = useMutation({
    mutationFn: async (opts: { label?: string; sessionId?: string | null; createNew?: boolean }) => {
      const res = await apiRequest("POST", "/api/status/sessions/connect", {
        sessionId: opts.sessionId || undefined,
        createNew: Boolean(opts.createNew),
        label: opts.label?.trim() || "WhatsApp Account",
      });
      const json = await res.json();
      if (!res.ok) {
        const err: any = new Error(json?.error || "Unable to generate QR code");
        err.upgradeRequired = json?.upgradeRequired;
        throw err;
      }
      return json?.data;
    },
    onSuccess: (data) => {
      setErrorMsg(null);
      setActiveSessionId(data?.sessionId || null);
      if (data?.status === "connected") {
        setConnectedPhone(data?.phoneNumber || "");
        setQrCode(null);
        invalidateChannelQueries();
        onConnected?.();
      } else if (data?.qrCode) {
        setQrCode(data.qrCode);
      }
    },
    onError: (err: any) => {
      setErrorMsg(err?.message || "Could not start QR connection.");
      toast({
        title: "Connection unavailable",
        description: err?.message || "Please try again or contact support.",
        variant: "destructive",
      });
    },
  });

  const invalidateChannelQueries = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/channels"] });
    queryClient.invalidateQueries({ queryKey: ["/api/channels/active"] });
    queryClient.invalidateQueries({ queryKey: ["/api/channels/quota"] });
    queryClient.invalidateQueries({ queryKey: ["/api/status/sessions"] });
  };

  // Auto-poll live QR/connection state while dialog is open
  const { data: sessionsResp } = useQuery<any>({
    queryKey: ["/api/status/sessions"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/status/sessions");
      return res.json();
    },
    enabled: open && started && !connectedPhone,
    refetchInterval: open && !connectedPhone ? 3000 : false,
  });

  useEffect(() => {
    if (!open) {
      setStarted(false);
      setQrCode(null);
      setConnectedPhone(null);
      setErrorMsg(null);
      setLabel("");
      setActiveSessionId(sessionId || null);
      return;
    }

    // Automatically start QR generation when reconnecting an existing session or linking first number
    if (!createNew && !started) {
      setStarted(true);
      connectMutation.mutate({ sessionId, createNew: false });
    }
  }, [open, createNew, sessionId]);

  useEffect(() => {
    if (!sessionsResp?.data || !activeSessionId) return;
    const match = sessionsResp.data.find((s: any) => s.id === activeSessionId);
    if (!match) return;
    if (match.status === "connected") {
      setConnectedPhone(match.phoneNumber || "");
      setQrCode(null);
      invalidateChannelQueries();
      onConnected?.();
    } else if (match.qrCode) {
      setQrCode(match.qrCode);
    }
  }, [sessionsResp, activeSessionId]);

  const handleStartNew = () => {
    setStarted(true);
    setErrorMsg(null);
    connectMutation.mutate({ label, createNew: true });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-emerald-600" />
            {createNew ? "Link Another WhatsApp Number" : "Link Your WhatsApp"}
          </DialogTitle>
          <DialogDescription>
            Connect your phone in under 30 seconds — no technical setup required.
          </DialogDescription>
        </DialogHeader>

        {connectedPhone !== null ? (
          <div className="py-8 text-center space-y-4">
            <div className="mx-auto w-14 h-14 rounded-full bg-emerald-100 flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8 text-emerald-600" />
            </div>
            <div>
              <h3 className="text-lg font-semibold">WhatsApp Connected!</h3>
              <p className="text-sm text-muted-foreground mt-1">
                {connectedPhone
                  ? `Number +${connectedPhone} is now ready for Chats, Status Studio, and Automations.`
                  : "Your WhatsApp account is now ready for Chats, Status Studio, and Automations."}
              </p>
            </div>
            <Button onClick={() => onOpenChange(false)} className="w-full sm:w-auto">
              Done
            </Button>
          </div>
        ) : createNew && !started ? (
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="wa-channel-label">Channel Label (optional)</Label>
              <Input
                id="wa-channel-label"
                placeholder="e.g. Sales Line, Support Desk, Store Branch"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <Button
              onClick={handleStartNew}
              disabled={connectMutation.isPending}
              className="w-full"
            >
              {connectMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <QrCode className="w-4 h-4 mr-2" />
              )}
              Generate QR Code
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 items-center py-2">
            {/* QR Code Box */}
            <div className="flex flex-col items-center justify-center p-4 rounded-xl border bg-muted/30 min-h-[220px]">
              {errorMsg ? (
                <div className="text-center space-y-3">
                  <p className="text-xs text-destructive">{errorMsg}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      connectMutation.mutate({
                        sessionId: activeSessionId,
                        createNew: !activeSessionId && createNew,
                        label,
                      })
                    }
                  >
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                    Try Again
                  </Button>
                </div>
              ) : qrCode ? (
                <>
                  {qrCode.startsWith("data:image/") ? (
                    <img
                      src={qrCode}
                      alt="WhatsApp QR Code"
                      className="w-44 h-44 rounded-lg bg-white p-2 border shadow-sm"
                    />
                  ) : (
                    <div className="p-2.5 bg-white rounded-lg border shadow-sm">
                      <QRCodeSVG value={qrCode} size={176} level="M" />
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 mt-3 text-xs text-muted-foreground">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Waiting for scan...
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center gap-2 text-muted-foreground">
                  <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
                  <p className="text-xs text-center">Generating your QR code...</p>
                </div>
              )}
            </div>

            {/* Simple 3-Step Guide */}
            <div className="space-y-4">
              <Badge variant="outline" className="text-xs font-medium">
                3 Quick Steps
              </Badge>
              <ol className="space-y-3 text-sm">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 font-semibold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Open <strong>WhatsApp</strong> on your phone.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 font-semibold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>
                    Tap <strong>Menu (⋮)</strong> or <strong>Settings</strong> →{" "}
                    <strong>Linked Devices</strong> → <strong>Link a Device</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 font-semibold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <span>Point your phone camera at this QR code to connect.</span>
                </li>
              </ol>
              {qrCode && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs px-2"
                  onClick={() =>
                    connectMutation.mutate({
                      sessionId: activeSessionId,
                      createNew: false,
                    })
                  }
                >
                  <RefreshCw className="w-3 h-3 mr-1.5" />
                  Refresh QR
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
