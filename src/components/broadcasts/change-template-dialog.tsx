'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Loader2 } from 'lucide-react';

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
import type { Contact, CustomField, MessageTemplate } from '@/types';

interface AdminTemplateContext {
  templates: MessageTemplate[];
  customFields: CustomField[];
  sampleContact: Contact | null;
  sampleCustomValues: Record<string, string>;
  pendingCount: number;
}

interface ChangeTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  broadcastId: string;
  broadcastStatus: string;
  pendingCount: number;
  onSaved: () => Promise<void> | void;
  mode?: 'broadcast' | 'admin';
}

export function ChangeTemplateDialog({
  open,
  onOpenChange,
  broadcastId,
  broadcastStatus,
  pendingCount,
  onSaved,
  mode = 'broadcast',
}: ChangeTemplateDialogProps) {
  const t = useTranslations('Broadcasts.detail');
  const [step, setStep] = useState<'choose' | 'personalize'>('choose');
  const [selectedTemplate, setSelectedTemplate] = useState<MessageTemplate | null>(null);
  const [variables, setVariables] = useState<Record<string, VariableMapping>>({});
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [adminFetch, setAdminFetch] = useState<{
    broadcastId: string;
    ctx: AdminTemplateContext | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!open || mode !== 'admin' || !broadcastId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/admin/broadcasts/${broadcastId}/template`, {
          cache: 'no-store',
        });
        const body = (await res.json().catch(() => ({}))) as Partial<AdminTemplateContext> & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        if (!cancelled) {
          setAdminFetch({
            broadcastId,
            ctx: {
              templates: body.templates ?? [],
              customFields: body.customFields ?? [],
              sampleContact: body.sampleContact ?? null,
              sampleCustomValues: body.sampleCustomValues ?? {},
              pendingCount: body.pendingCount ?? pendingCount,
            },
            error: null,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setAdminFetch({
            broadcastId,
            ctx: null,
            error: err instanceof Error ? err.message : t('unknownError'),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, mode, broadcastId, pendingCount, t]);

  const adminCtx = adminFetch?.broadcastId === broadcastId ? adminFetch.ctx : null;
  const adminLoadError = adminFetch?.broadcastId === broadcastId ? adminFetch.error : null;
  const loadingAdminCtx = open && mode === 'admin' && adminFetch?.broadcastId !== broadcastId;

  function resetState() {
    setStep('choose');
    setSelectedTemplate(null);
    setVariables({});
    setHeaderMediaUrl('');
    setAdminFetch(null);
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
      const endpoint =
        mode === 'admin'
          ? `/api/admin/broadcasts/${broadcastId}/template`
          : `/api/whatsapp/broadcast/${broadcastId}/template`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (mode === 'admin') headers['X-Requested-With'] = 'StudyPak';

      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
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

  const effectivePendingCount =
    mode === 'admin' && adminCtx ? adminCtx.pendingCount : pendingCount;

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
            {t('changeTemplateDesc', { count: effectivePendingCount })}
          </DialogDescription>
        </DialogHeader>

        {broadcastStatus === 'sending' && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{t('changeTemplatePauseNotice')}</p>
          </div>
        )}

        {mode === 'admin' && loadingAdminCtx ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : mode === 'admin' && adminLoadError ? (
          <p className="py-6 text-center text-sm text-destructive">{adminLoadError}</p>
        ) : (
          <>
            {step === 'choose' && (
              <Step1ChooseTemplate
                selectedTemplate={selectedTemplate}
                initialTemplates={mode === 'admin' ? adminCtx?.templates : undefined}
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
                initialCustomFields={mode === 'admin' ? adminCtx?.customFields : undefined}
                initialSampleContact={mode === 'admin' ? adminCtx?.sampleContact : undefined}
                initialSampleCustomValues={
                  mode === 'admin' ? adminCtx?.sampleCustomValues : undefined
                }
                onBack={() => setStep('choose')}
                onNext={() => void handleSave()}
                nextLabel={t('changeTemplateSave')}
                isSubmitting={saving}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
