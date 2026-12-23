import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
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
import { Briefcase, Plus, Pencil, Trash2, MapPin, Loader2 } from "lucide-react";

interface CareerRole {
  id: number;
  title: string;
  department: string;
  location: string;
  type: string;
  experience: string;
  description: string;
  requirements: string[];
  isActive: boolean;
}

const emptyForm = {
  title: "",
  department: "engineering",
  location: "Lagos, Nigeria / Remote",
  type: "Full-time",
  experience: "1–3 years",
  description: "",
  requirements: "",
  isActive: true,
};

export function CareersManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<CareerRole | null>(null);
  const [form, setForm] = useState(emptyForm);

  const { data: rolesResp, isLoading } = useQuery<{ success: boolean; data: CareerRole[] }>({
    queryKey: ["/api/admin/careers/roles"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/careers/roles");
      return res.json();
    },
  });
  const roles = rolesResp?.data || [];

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        ...form,
        requirements: form.requirements
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const res = editingRole
        ? await apiRequest("PUT", `/api/admin/careers/roles/${editingRole.id}`, payload)
        : await apiRequest("POST", "/api/admin/careers/roles", payload);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to save role");
      return json;
    },
    onSuccess: () => {
      toast({
        title: editingRole ? "Role updated" : "Role published",
        description: "The Careers page has been updated live.",
      });
      setDialogOpen(false);
      setEditingRole(null);
      setForm(emptyForm);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/careers/roles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/careers/roles"] });
    },
    onError: (err: any) => {
      toast({
        title: "Error",
        description: err?.message || "Could not save role.",
        variant: "destructive",
      });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: number; isActive: boolean }) => {
      const res = await apiRequest("PUT", `/api/admin/careers/roles/${id}`, { isActive });
      if (!res.ok) throw new Error("Failed to toggle role");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/careers/roles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/careers/roles"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("DELETE", `/api/admin/careers/roles/${id}`);
      if (!res.ok) throw new Error("Failed to delete role");
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Role removed" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/careers/roles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/careers/roles"] });
    },
  });

  const openCreate = () => {
    setEditingRole(null);
    setForm(emptyForm);
    setDialogOpen(true);
  };

  const openEdit = (role: CareerRole) => {
    setEditingRole(role);
    setForm({
      title: role.title,
      department: role.department,
      location: role.location,
      type: role.type,
      experience: role.experience,
      description: role.description,
      requirements: (role.requirements || []).join(", "),
      isActive: role.isActive,
    });
    setDialogOpen(true);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center text-base sm:text-lg">
              <Briefcase className="w-5 h-5 mr-2 text-primary" />
              Careers & Open Roles
            </CardTitle>
            <CardDescription className="mt-1">
              Control the open positions displayed on the public <strong>/careers</strong> page.
              Toggle any role off to pause hiring immediately.
            </CardDescription>
          </div>
          <Button onClick={openCreate} size="sm">
            <Plus className="w-4 h-4 mr-2" />
            Add Role
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        ) : roles.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground border rounded-lg">
            No career roles yet. Click <strong>Add Role</strong> to post your first opening.
          </div>
        ) : (
          <div className="space-y-3">
            {roles.map((role) => (
              <div
                key={role.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg border bg-card"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-semibold text-sm">{role.title}</h4>
                    <Badge variant={role.isActive ? "default" : "secondary"} className="text-[10px]">
                      {role.isActive ? "Open" : "Paused"}
                    </Badge>
                    <Badge variant="outline" className="text-[10px] capitalize">
                      {role.department}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    <MapPin className="w-3 h-3" />
                    {role.location} • {role.type} • {role.experience}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Switch
                    checked={role.isActive}
                    onCheckedChange={(checked) =>
                      toggleMutation.mutate({ id: role.id, isActive: checked })
                    }
                    title={role.isActive ? "Pause role" : "Reopen role"}
                  />
                  <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => openEdit(role)}>
                    <Pencil className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 text-destructive hover:text-destructive"
                    onClick={() => deleteMutation.mutate(role.id)}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingRole ? "Edit Career Role" : "Post New Career Role"}</DialogTitle>
            <DialogDescription>
              Changes appear immediately on the public Careers page.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Role Title</Label>
              <Input
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g. Customer Success Specialist"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Department</Label>
                <Select
                  value={form.department}
                  onValueChange={(v) => setForm({ ...form, department: v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="engineering">Engineering</SelectItem>
                    <SelectItem value="support">Support</SelectItem>
                    <SelectItem value="marketing">Marketing</SelectItem>
                    <SelectItem value="sales">Sales</SelectItem>
                    <SelectItem value="product">Product</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Employment Type</Label>
                <Input
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value })}
                  placeholder="Full-time"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Location</Label>
                <Input
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  placeholder="Lagos, Nigeria / Remote"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Experience</Label>
                <Input
                  value={form.experience}
                  onChange={(e) => setForm({ ...form, experience: e.target.value })}
                  placeholder="1–3 years"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Description</Label>
              <Textarea
                rows={3}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Describe what this role will build and own at Conecta..."
              />
            </div>

            <div className="space-y-1.5">
              <Label>Key Skills (comma-separated)</Label>
              <Input
                value={form.requirements}
                onChange={(e) => setForm({ ...form, requirements: e.target.value })}
                placeholder="React, Node.js, Customer Support"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Open for applications</p>
                <p className="text-xs text-muted-foreground">
                  Show this role publicly on the Careers page
                </p>
              </div>
              <Switch
                checked={form.isActive}
                onCheckedChange={(checked) => setForm({ ...form, isActive: checked })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={saveMutation.isPending || !form.title.trim() || !form.description.trim()}
              onClick={() => saveMutation.mutate()}
            >
              {saveMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              {editingRole ? "Save Changes" : "Publish Role"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
