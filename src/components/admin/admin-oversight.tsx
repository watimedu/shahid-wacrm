'use client';

// Platform-admin oversight: every college's delivery queue, campaigns and
// recent activity, alongside college management on /admin. All routes use
// the service-role client behind requirePlatformAdmin().

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { toast } from 'sonner';
import {
  Activity,
  Briefcase,
  Building2,
  CalendarDays,
  ChevronDown,
  Clock,
  FileEdit,
  FileText,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Trash2,
  UserPlus,
  XCircle,
  Zap,
} from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/badge';
import { ChangeTemplateDialog } from '@/components/broadcasts/change-template-dialog';
import { DeliveryQueueTabs, type ClientDeliveryQueue } from '@/components/broadcasts/delivery-queue-tabs';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { AdminActivityItem, AdminBroadcast, CollegeRef } from '@/lib/admin/oversight';
import type { ActivityKind } from '@/lib/dashboard/types';
import { broadcastStatusConfig, getBroadcastStatus } from '@/lib/broadcast-status';
import type { BroadcastDeliveryAction } from '@/lib/whatsapp/broadcast-delivery-control';

const BROADCAST_REFRESH_MS = 30_000;

const KIND_ICON: Record<ActivityKind, ComponentType<{ className?: string }>> = {
  message: MessageSquare,
  contact: UserPlus,
  deal: Briefcase,
  broadcast: Radio,
  automation: Zap,
};

async function readError(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return (body && typeof body.error === 'string' && body.error) || fallback;
}

/** Fetch `/api/admin/<path>?college=` and re-fetch when the filter changes. */
function useAdminList<T>(path: string, key: string, collegeId: string, {
  openOnly = false, refreshMs = 0,
}: { openOnly?: boolean; refreshMs?: number } = {}) {
  const t = useTranslations('Admin');
  const params = new URLSearchParams();
  if (collegeId) params.set('college', collegeId);
  if (openOnly) params.set('delivery', 'open');
  const url = `/api/admin/${path}?${params.toString()}`;
  const [result, setResult] = useState<{ url: string; items: T[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const currentRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (background = false) => {
    if (background && currentRequest.current) return;
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    if (!background) setLoading(true);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) {
        if (!background) {
          const message = await readError(res, t('listLoadFailed'));
          if (!controller.signal.aborted) toast.error(message);
        }
        return;
      }
      const body = (await res.json()) as Record<string, T[]>;
      if (!controller.signal.aborted) setResult({ url, items: body[key] ?? [] });
    } catch {
      if (!background && !controller.signal.aborted) toast.error(t('networkError'));
    } finally {
      if (currentRequest.current === controller) {
        currentRequest.current = null;
        if (!background) setLoading(false);
      }
    }
  }, [url, key, t]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void load();
    });
    return () => {
      active = false;
      currentRequest.current?.abort();
      currentRequest.current = null;
    };
  }, [load]);

  useEffect(() => {
    if (!refreshMs) return;
    function refreshVisible() {
      if (document.visibilityState === 'visible') void load(true);
    }
    const timer = setInterval(refreshVisible, refreshMs);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [load, refreshMs]);

  const data = result?.url === url ? result.items : null;
  return { data, loading, load };
}

function Toolbar({
  title,
  description,
  colleges,
  collegeId,
  onCollegeChange,
  loading,
  onRefresh,
  disabled,
  children,
}: {
  title: string;
  description: string;
  colleges: CollegeRef[];
  collegeId: string;
  onCollegeChange: (id: string) => void;
  loading: boolean;
  onRefresh: () => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations('Admin');
  return (
    <Card className="border-border bg-card shadow-xs">
      <CardContent className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-foreground">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label={t('filterCollege')}
            className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground shadow-2xs"
            value={collegeId}
            disabled={disabled}
            onChange={(e) => onCollegeChange(e.target.value)}
          >
            <option value="">{t('allColleges')}</option>
            {colleges.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          {children}
          <Button variant="outline" onClick={onRefresh} disabled={loading || disabled}>
            <RefreshCw className={loading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
            {t('refresh')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function LoadingCard() {
  return (
    <Card className="border-border bg-card shadow-xs">
      <CardContent className="flex items-center justify-center p-12 text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin" />
      </CardContent>
    </Card>
  );
}

export function DeliveryQueueOverview({ colleges, collegeId, onCollegeChange }: {
  colleges: CollegeRef[];
  collegeId: string;
  onCollegeChange: (id: string) => void;
}) {
  const t = useTranslations('Admin');
  const { data, loading, load } = useAdminList<ClientDeliveryQueue>('delivery-queue', 'queues', collegeId, {
    refreshMs: BROADCAST_REFRESH_MS,
  });
  return (
    <div className="space-y-5">
      <Toolbar title={t('deliveryQueueTitle')} description={t('deliveryQueueDescription')}
        colleges={colleges} collegeId={collegeId} onCollegeChange={onCollegeChange}
        loading={loading} onRefresh={() => void load()} />
      {data === null ? <LoadingCard /> : data.length === 0 ? (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {t('broadcastsEmpty')}
          </CardContent>
        </Card>
      ) : (
        <DeliveryQueueTabs queues={data} />
      )}
    </div>
  );
}

export function BroadcastsOverview({
  colleges,
  collegeId,
  onCollegeChange,
}: {
  colleges: CollegeRef[];
  collegeId: string;
  onCollegeChange: (id: string) => void;
}) {
  const t = useTranslations('Admin');
  const tb = useTranslations('Broadcasts');
  const controls = useTranslations('Broadcasts.detail.controls');
  const format = useFormatter();
  const [openOnly, setOpenOnly] = useState(false);
  const { data, loading, load } = useAdminList<AdminBroadcast>('broadcasts', 'broadcasts', collegeId, {
    openOnly, refreshMs: BROADCAST_REFRESH_MS,
  });
  const [failuresFor, setFailuresFor] = useState<AdminBroadcast | null>(null);
  const [templateFor, setTemplateFor] = useState<AdminBroadcast | null>(null);
  const [confirmation, setConfirmation] = useState<{ broadcast: AdminBroadcast; action: 'cancel' | 'delete' } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const num = (n: number) => format.number(n);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dateTime = (value: string) =>
    format.dateTime(new Date(value), { dateStyle: 'medium', timeStyle: 'short', timeZone });

  async function runAction(broadcast: AdminBroadcast, action: BroadcastDeliveryAction) {
    setBusyId(broadcast.id);
    try {
      const response = await fetch(`/api/admin/broadcasts/${broadcast.id}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'StudyPak' },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) throw new Error(await readError(response, t('networkError')));
      toast.success(action === 'delete' ? tb('detail.toastDeleted') : controls(`success.${action}`));
    } catch (error) {
      toast.error(controls('failed', { error: error instanceof Error ? error.message : t('networkError') }));
    } finally {
      setConfirmation(null);
      await load();
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      <Toolbar
        title={t('broadcastsTitle')}
        description={t('broadcastsDescription')}
        colleges={colleges}
        collegeId={collegeId}
        onCollegeChange={onCollegeChange}
        loading={loading}
        disabled={busyId !== null}
        onRefresh={() => void load()}
      >
        <select
          aria-label={t('filterDelivery')}
          className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground shadow-2xs"
          value={openOnly ? 'open' : 'all'}
          onChange={(event) => setOpenOnly(event.target.value === 'open')}
          disabled={busyId !== null}
        >
          <option value="all">{t('allCampaigns')}</option>
          <option value="open">{t('openCampaigns')}</option>
        </select>
      </Toolbar>

      {data === null ? (
        <LoadingCard />
      ) : data.length === 0 ? (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {t('broadcastsEmpty')}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {data.map((b) => {
            const processed = b.sent + b.failed;
            const progressPct =
              b.recipients > 0 ? Math.min(100, Math.round((processed / b.recipients) * 100)) : 0;

            return (
              <Card
                key={b.id}
                className="border-border bg-card overflow-hidden shadow-xs transition-shadow hover:shadow-sm"
              >
                <div className="flex flex-col gap-3 border-b border-border bg-muted/25 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-foreground">{b.name}</h3>
                      <Badge variant="outline" className={getBroadcastStatus(b.status).classes}>
                        {tb(`status.${Object.hasOwn(broadcastStatusConfig, b.status) ? b.status : 'unknown'}`)}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1 font-medium text-foreground">
                        <Building2 className="size-3.5 text-primary" />
                        {b.college.name}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <FileText className="size-3.5" />
                        {b.templateName ?? '—'}
                      </span>
                      {b.creatorName && <span>{t('campaignCreator', { name: b.creatorName })}</span>}
                    </div>
                  </div>

                  <div className="shrink-0">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busyId !== null}
                            aria-label={t('campaignActionsFor', { campaign: b.name })}
                          />
                        }
                      >
                        {busyId === b.id ? <Loader2 className="animate-spin" /> : <ChevronDown />}
                        {t('colActions')}
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-max min-w-44">
                        {b.status === 'sending' && (
                          <DropdownMenuItem onClick={() => void runAction(b, 'pause')}>
                            <Pause />{controls('pause')}
                          </DropdownMenuItem>
                        )}
                        {b.status === 'paused' && (
                          <DropdownMenuItem onClick={() => void runAction(b, 'resume')}>
                            <Play />{controls('resume')}
                          </DropdownMenuItem>
                        )}
                        {(b.status === 'scheduled' || b.status === 'paused' || b.status === 'sending') && (
                          <DropdownMenuItem onClick={() => setTemplateFor(b)}>
                            <FileEdit />
                            {b.status === 'sending'
                              ? tb('detail.pauseAndChangeTemplate')
                              : tb('detail.changeTemplate')}
                          </DropdownMenuItem>
                        )}
                        {(b.status === 'sending' || b.status === 'paused') && (
                          <>
                            <DropdownMenuItem onClick={() => setConfirmation({ broadcast: b, action: 'cancel' })}>
                              <XCircle />{controls('cancel')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                          </>
                        )}
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => setConfirmation({ broadcast: b, action: 'delete' })}
                        >
                          <Trash2 />{tb('detail.delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <CardContent className="space-y-4 p-5">
                  {b.recipients > 0 && (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colRecipients')}</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">{num(b.recipients)}</p>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colSent')}</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">{num(b.sent)}</p>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colDelivered')}</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">{num(b.delivered)}</p>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colRead')}</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">{num(b.read)}</p>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colReplied')}</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">{num(b.replied)}</p>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colFailed')}</p>
                      {b.failed > 0 ? (
                        <button
                          type="button"
                          className="mt-0.5 text-base font-semibold tabular-nums text-destructive underline-offset-4 hover:underline"
                          title={t('viewFailures')}
                          onClick={() => setFailuresFor(b)}
                        >
                          {num(b.failed)}
                        </button>
                      ) : (
                        <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">{num(0)}</p>
                      )}
                    </div>
                    <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t('colCost')}</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                        {b.estimatedCostPkr === null ? '—' : t('pkr', { amount: num(b.estimatedCostPkr) })}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarDays className="size-3.5" />
                      {t('colCreated')}: {dateTime(b.createdAt)}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="size-3.5" />
                      {t('colScheduledSend')}: {b.scheduledAt ? dateTime(b.scheduledAt) : '—'}
                    </span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t('costHint')}</p>
      <FailuresDialog broadcast={failuresFor} onClose={() => setFailuresFor(null)} />
      {templateFor && (
        <ChangeTemplateDialog
          mode="admin"
          open={true}
          onOpenChange={(open) => {
            if (!open) setTemplateFor(null);
          }}
          broadcastId={templateFor.id}
          broadcastStatus={templateFor.status}
          pendingCount={Math.max(0, templateFor.recipients - templateFor.sent - templateFor.failed)}
          onSaved={load}
        />
      )}
      <Dialog open={confirmation !== null} onOpenChange={(open) => !open && !busyId && setConfirmation(null)}>
        {confirmation && (
          <DialogContent showCloseButton={!busyId}>
            <DialogHeader>
              <DialogTitle>{confirmation.action === 'delete' ? tb('detail.delete') : controls('cancel')}</DialogTitle>
              <DialogDescription>
                <span className="mb-1 block font-medium text-foreground">
                  {t('failuresDesc', {
                    campaign: confirmation.broadcast.name,
                    college: confirmation.broadcast.college.name,
                  })}
                </span>
                {confirmation.action === 'delete' ? controls('deletePrompt') : controls('cancelPrompt')}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={busyId !== null} onClick={() => setConfirmation(null)}>
                {controls('goBack')}
              </Button>
              <Button
                variant="destructive"
                disabled={busyId !== null}
                onClick={() => void runAction(confirmation.broadcast, confirmation.action)}
              >
                {busyId && <Loader2 className="animate-spin" />}
                {confirmation.action === 'delete' ? tb('detail.delete') : controls('cancel')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function FailuresDialog({ broadcast, onClose }: { broadcast: AdminBroadcast | null; onClose: () => void }) {
  const t = useTranslations('Admin');
  const [loaded, setLoaded] = useState<{ id: string; failures: { reason: string | null; count: number }[] } | null>(null);
  const failures = broadcast && loaded?.id === broadcast.id ? loaded.failures : null;

  useEffect(() => {
    if (!broadcast) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/admin/broadcasts/${broadcast.id}`, { cache: 'no-store' });
        if (!res.ok) {
          toast.error(await readError(res, t('listLoadFailed')));
          return;
        }
        const body = (await res.json()) as { failures: { reason: string | null; count: number }[] };
        if (!cancelled) setLoaded({ id: broadcast.id, failures: body.failures });
      } catch {
        toast.error(t('networkError'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [broadcast, t]);

  return (
    <Dialog open={!!broadcast} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="bg-popover border-border sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">{t('failuresTitle')}</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {broadcast ? t('failuresDesc', { campaign: broadcast.name, college: broadcast.college.name }) : ''}
          </DialogDescription>
        </DialogHeader>
        {failures === null ? (
          <div className="flex items-center justify-center p-8 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : failures.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('failuresNone')}</p>
        ) : (
          <ul className="space-y-2">
            {failures.map((f) => (
              <li key={f.reason ?? '—'} className="flex items-start justify-between gap-4 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-sm">
                <span className="text-foreground">{f.reason ?? t('failureNoReason')}</span>
                <span className="font-medium tabular-nums text-muted-foreground">{f.count}</span>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="bg-popover border-border">
          <Button onClick={onClose}>{t('done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ActivityOverview({
  colleges,
  collegeId,
  onCollegeChange,
}: {
  colleges: CollegeRef[];
  collegeId: string;
  onCollegeChange: (id: string) => void;
}) {
  const t = useTranslations('Admin');
  const format = useFormatter();
  const { data, loading, load } = useAdminList<AdminActivityItem>('activity', 'items', collegeId);

  return (
    <div className="space-y-5">
      <Toolbar
        title={t('activityTitle')}
        description={t('activityDescription')}
        colleges={colleges}
        collegeId={collegeId}
        onCollegeChange={onCollegeChange}
        loading={loading}
        onRefresh={() => void load()}
      />
      {data === null ? (
        <LoadingCard />
      ) : data.length === 0 ? (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {t('activityEmpty')}
          </CardContent>
        </Card>
      ) : (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="p-0">
            <ul className="divide-y divide-border">
              {data.map((item) => {
                const Icon = KIND_ICON[item.kind] ?? Activity;
                return (
                  <li key={item.id} className="flex items-start gap-3.5 px-5 py-4 transition-colors hover:bg-muted/25">
                    <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/15">
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-sm text-foreground">{item.text}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="rounded-md bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
                          {item.college.name}
                        </span>
                        <span>·</span>
                        <span>{format.relativeTime(new Date(item.at), new Date())}</span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
