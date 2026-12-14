'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertTriangle } from 'lucide-react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Step1ChooseTemplate } from '@/components/broadcasts/step1-choose-template';
import { Step3Personalize } from '@/components/broadcasts/step3-personalize';
import type { VariableMapping } from '@/lib/broadcast-variables';
import type { MessageTemplate } from '@/types';

interface ChangeTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  broadcastId: string;
  broadcastStatus: string;
  pendingCount: number;
  onSaved: () => Promise<void> | void;
}

export function ChangeTemplateDialog({
  open,
  onOpenChange,
  broadcastId,
  broadcastStatus,
  pendingCount,
  onSaved,
}: ChangeTemplateDialogProps) {
  const t = useTranslations('Broadcasts.detail');
  const [step, setStep] = useState<'choose' | 'personalize'>('choose');
  const [selectedTemplate, setSelectedTemplate] = useState<MessageTemplate | null>(null);
  const [variables, setVariables] = useState<Record<string, VariableMapping>>({});
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');
  const [saving, setSaving] = useState(false);

  function resetState() {
    setStep('choose');
    setSelectedTemplate(null);
    setVariables({});
    setHeaderMediaUrl('');
  }

  function handleOpenChange(nextOpen: boolean) {
    if (saving) return;
    if (!nextOpen) resetState();
    onOpenChange(nextOpen);
  }

  async function handleSave() {
    if (!selectedTemplate) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/whatsapp/broadcast/${broadcastId}/template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateName: selectedTemplate.name,
          templateLanguage: selectedTemplate.language ?? 'en_US',
          variables,
          headerMediaUrl,
          pauseFirst: broadcastStatus === 'sending',
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        status?: string;
      };
      if (!response.ok) {
        toast.error(t('changeTemplateFailed', { error: payload.error || `HTTP ${response.status}` }));
        return;
      }
      toast.success(
        payload.status === 'paused'
          ? t('toastTemplateChangedPaused')
          : t('toastTemplateChanged'),
      );
      resetState();
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      toast.error(
        t('changeTemplateFailed', {
          error: err instanceof Error ? err.message : t('unknownError'),
        }),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={!saving}
        className="max-h-[90vh] overflow-y-auto border-border bg-popover sm:max-w-3xl"
      >
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">
            {t('changeTemplateTitle')}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t('changeTemplateDesc', { count: pendingCount })}
          </DialogDescription>
        </DialogHeader>

        {broadcastStatus === 'sending' && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{t('changeTemplatePauseNotice')}</p>
          </div>
        )}

        {step === 'choose' && (
          <Step1ChooseTemplate
            selectedTemplate={selectedTemplate}
            onSelect={(tpl) => {
              setSelectedTemplate(tpl);
              setVariables({});
              setHeaderMediaUrl('');
            }}
            onNext={() => setStep('personalize')}
            onBack={() => handleOpenChange(false)}
          />
        )}

        {step === 'personalize' && selectedTemplate && (
          <Step3Personalize
            template={selectedTemplate}
            variables={variables}
            onUpdate={setVariables}
            headerMediaUrl={headerMediaUrl}
            onHeaderMediaUrlChange={setHeaderMediaUrl}
            onBack={() => setStep('choose')}
            onNext={() => void handleSave()}
            nextLabel={t('changeTemplateSave')}
            isSubmitting={saving}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
