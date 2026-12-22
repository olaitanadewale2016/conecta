import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Phone, FileText, MessageSquare, Send, Loader2 } from "lucide-react";
import { type Contact } from "./types";
import { TemplatePickerDialog } from "@/components/shared/TemplatePickerDialog";

interface TemplateMessageDialogProps {
  showMessageDialog: boolean;
  setShowMessageDialog: (show: boolean) => void;
  selectedContact: Contact | null;
  activeChannel: any;
  sendMessageMutation: any;
  user: any;
  headerType: string | null;
  setHeaderType: (type: string | null) => void;
}

export function TemplateMessageDialog({
  showMessageDialog,
  setShowMessageDialog,
  selectedContact,
  activeChannel,
  sendMessageMutation,
  user,
  headerType,
  setHeaderType,
}: TemplateMessageDialogProps) {
  const { t } = useTranslation();
  const [messageTab, setMessageTab] = useState<"text" | "template">("text");
  const [normalMessage, setNormalMessage] = useState("");

  useEffect(() => {
    if (!showMessageDialog) {
      setNormalMessage("");
      setMessageTab("text");
    }
  }, [showMessageDialog]);

  const handleSendNormalMessage = () => {
    if (!selectedContact || !activeChannel || !normalMessage.trim()) return;
    sendMessageMutation.mutate({
      phone: selectedContact.phone,
      type: "text",
      message: normalMessage.trim(),
    });
  };

  const handleSelectTemplate = (
    template: any,
    variables: { type?: string; value?: string }[],
    mediaId?: string,
    pickerHeaderType?: string | null,
    buttonParameters?: string[],
    expirationTimeMs?: number,
    carouselCardMediaIds?: Record<number, string>,
  ) => {
    if (!selectedContact || !activeChannel) return;

    setHeaderType(pickerHeaderType ?? null);

    sendMessageMutation.mutate({
      phone: selectedContact.phone,
      type: "template",
      templateName: template.name,
      templateLanguage: template.language || "en_US",
      templateVariables: variables,
      headerMediaId: mediaId || undefined,
      headerType: pickerHeaderType,
      buttonParameters: buttonParameters && buttonParameters.length > 0 ? buttonParameters : undefined,
      expirationTimeMs,
      ...(carouselCardMediaIds && Object.keys(carouselCardMediaIds).length > 0
        ? { carouselCardMediaIds }
        : {}),
    });
  };

  const isDisabled =
    !activeChannel || user?.username === "demouser" || sendMessageMutation.isPending;

  return (
    <Dialog open={showMessageDialog} onOpenChange={setShowMessageDialog}>
      <DialogContent className="max-h-[90dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t("contacts.sendMessage.title")}</DialogTitle>
          <DialogDescription>
            {t("contacts.sendMessage.description")} {selectedContact?.name} (
            {selectedContact?.phone})
          </DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto space-y-4 py-3 px-1">
          {activeChannel && (
            <div className="p-3 bg-gray-50 rounded-md border border-gray-200">
              <div className="flex items-center gap-2">
                <Phone className="w-4 h-4 text-gray-600" />
                <div className="text-sm">
                  <span className="font-medium">
                    {t("contacts.sendMessage.activeChannel")}
                  </span>{" "}
                  <span className="text-gray-700">{activeChannel.name}</span>
                </div>
              </div>
            </div>
          )}

          {!activeChannel && (
            <div className="p-3 bg-yellow-50 rounded-md border border-yellow-200">
              <p className="text-sm text-yellow-800">
                {t("contacts.sendMessage.noChannel")}
              </p>
            </div>
          )}

          <Tabs
            value={messageTab}
            onValueChange={(v) => setMessageTab(v as "text" | "template")}
            className="w-full"
          >
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="text" className="gap-1.5">
                <MessageSquare className="h-4 w-4" />
                Normal Message
              </TabsTrigger>
              <TabsTrigger value="template" className="gap-1.5">
                <FileText className="h-4 w-4" />
                Template Message
              </TabsTrigger>
            </TabsList>

            <TabsContent value="text" className="space-y-3 pt-3">
              <div className="space-y-2">
                <Label htmlFor="contact-direct-message">Message</Label>
                <Textarea
                  id="contact-direct-message"
                  rows={5}
                  placeholder={`Type a WhatsApp message to ${selectedContact?.name || "this contact"}...`}
                  value={normalMessage}
                  onChange={(e) => setNormalMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      handleSendNormalMessage();
                    }
                  }}
                  disabled={isDisabled}
                />
                <p className="text-xs text-muted-foreground">
                  Press Ctrl+Enter (or Cmd+Enter) to send.
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowMessageDialog(false)}
                >
                  {t("contacts.addContact.cancel")}
                </Button>
                <Button
                  type="button"
                  onClick={handleSendNormalMessage}
                  disabled={isDisabled || !normalMessage.trim()}
                  className="bg-green-600 hover:bg-green-700 gap-2"
                >
                  {sendMessageMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  Send Message
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="template" className="pt-3">
              <div className="flex flex-col items-center gap-3 py-4">
                <p className="text-sm text-gray-600 text-center">
                  Select a template to send to this contact
                </p>
                <TemplatePickerDialog
                  channelId={activeChannel?.id}
                  onSelectTemplate={handleSelectTemplate}
                  submitLabel="Send Template"
                  trigger={
                    <Button
                      variant="outline"
                      className="gap-2"
                      disabled={isDisabled}
                    >
                      <FileText className="h-4 w-4" />
                      Choose & Send Template
                    </Button>
                  }
                />
              </div>
              <div className="flex justify-end pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowMessageDialog(false)}
                >
                  {t("contacts.addContact.cancel")}
                </Button>
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
    </Dialog>
  );
}
