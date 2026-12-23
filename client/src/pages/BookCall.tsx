import { useState } from "react";
import { useRoute } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Calendar, Clock, CheckCircle2, Loader2, MapPin } from "lucide-react";

export default function BookCall() {
  const [, params] = useRoute("/book/:slug");
  const slug = params?.slug || "";
  const [selectedDate, setSelectedDate] = useState(
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  );
  const [selectedTime, setSelectedTime] = useState("");
  const [form, setForm] = useState({
    visitorName: "",
    companyName: "",
    phone: "",
    email: "",
    notes: "",
  });
  const [confirmed, setConfirmed] = useState<any>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const { data: resp, isLoading } = useQuery<any>({
    queryKey: ["/api/public/book", slug],
    queryFn: async () => {
      const r = await fetch(`/api/public/book/${encodeURIComponent(slug)}`);
      return r.json();
    },
    enabled: Boolean(slug),
  });

  const profile = resp?.data;
  const startHour = Number(profile?.slot_start_hour ?? 9);
  const endHour = Number(profile?.slot_end_hour ?? 17);
  const slots: string[] = [];
  for (let h = startHour; h < endHour; h++) {
    slots.push(`${String(h).padStart(2, "0")}:00`);
  }

  const bookMutation = useMutation({
    mutationFn: async () => {
      const r = await fetch(`/api/public/book/${encodeURIComponent(slug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          scheduledDate: selectedDate,
          scheduledTime: selectedTime,
        }),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json?.error || "Could not confirm booking");
      return json?.data;
    },
    onSuccess: (data) => {
      setErrorMsg("");
      setConfirmed(data);
    },
    onError: (err: any) => setErrorMsg(err?.message || "Booking failed"),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <Card className="max-w-md w-full text-center">
          <CardContent className="p-8 space-y-2">
            <h2 className="text-lg font-bold">Booking link not found</h2>
            <p className="text-sm text-muted-foreground">
              Please double-check the link shared with you.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-emerald-50/40 via-white to-slate-50 py-8 px-4">
      <Card className="max-w-xl mx-auto shadow-md">
        <CardHeader>
          <CardTitle className="text-xl">
            Book a Call with {profile.business_name || "Our Team"}
          </CardTitle>
          <CardDescription className="flex flex-wrap items-center gap-3 pt-1">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" /> {profile.meeting_duration_min || 30} min
            </span>
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5" /> {profile.meeting_location || "WhatsApp Call"}
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {confirmed ? (
            <div className="py-8 text-center space-y-3">
              <div className="mx-auto w-14 h-14 rounded-full bg-emerald-100 flex items-center justify-center">
                <CheckCircle2 className="w-8 h-8 text-emerald-600" />
              </div>
              <h3 className="text-lg font-bold">Your Call is Confirmed!</h3>
              <p className="text-sm text-muted-foreground">
                We'll speak with you on <strong>{confirmed.scheduled_date}</strong> at{" "}
                <strong>{confirmed.scheduled_time}</strong>.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" /> Select Date
                </Label>
                <Input
                  type="date"
                  value={selectedDate}
                  min={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setSelectedDate(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Select Time</Label>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {slots.map((slot) => (
                    <button
                      type="button"
                      key={slot}
                      onClick={() => setSelectedTime(slot)}
                      className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors ${
                        selectedTime === slot
                          ? "bg-emerald-600 text-white border-emerald-600"
                          : "bg-white hover:border-emerald-400"
                      }`}
                    >
                      {slot}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Your Name *</Label>
                  <Input
                    value={form.visitorName}
                    onChange={(e) => setForm({ ...form, visitorName: e.target.value })}
                    placeholder="John Doe"
                  />
                </div>
                <div className="space-y-1">
                  <Label>Company</Label>
                  <Input
                    value={form.companyName}
                    onChange={(e) => setForm({ ...form, companyName: e.target.value })}
                    placeholder="Acme Nigeria Ltd"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>WhatsApp Phone *</Label>
                  <Input
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder="+234 803..."
                  />
                </div>
                <div className="space-y-1">
                  <Label>Email</Label>
                  <Input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="you@company.com"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label>What would you like to discuss?</Label>
                <Textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </div>

              {errorMsg && <p className="text-xs text-destructive">{errorMsg}</p>}

              <Button
                className="w-full bg-emerald-600 hover:bg-emerald-700"
                disabled={
                  bookMutation.isPending ||
                  !form.visitorName.trim() ||
                  !form.phone.trim() ||
                  !selectedTime
                }
                onClick={() => bookMutation.mutate()}
              >
                {bookMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                Confirm Call Booking
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
