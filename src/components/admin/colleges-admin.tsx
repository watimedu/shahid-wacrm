'use client';

// Platform-admin college management (contract requirement 1).
// Lists every college with usage, creates colleges (one-time login for
// the college admin), approves / suspends / reactivates, sets the PKR
// per-message rate, and issues a new one-time password to a locked-out
// college owner. All writes go through /api/admin/colleges.

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Activity, Building2, KeyRound, Loader2, LogIn, Pause, Play, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PhoneHealth } from '@/lib/whatsapp/phone-health';

import { Badge } from '@/components/ui/badge';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DirectLoginDialog, type DirectLoginTarget } from './direct-login-dialog';
import { LoginDialog, type Login } from './login-dialog';
import { useAuth } from '@/hooks/use-auth';
import type { CollegeStatus } from '@/lib/admin/college-status';

interface College {
  id: string;
  name: string;
  status: CollegeStatus;
  deletionStarted: boolean;
  createdAt: string;
  ownerEmail: string | null;
  ownerName: string | null;
  members: number;
  contacts: number;
  broadcasts: number;
  whatsapp: { connected: boolean; phoneNumberIdTail: string } | null;
  broadcastRatePkr: number | null;
  dailyMessageCap: number | null;
  sendingPaused: boolean;
  sendingPauseReason: string | null;
  quota: { used: number; cap: number; remaining: number; verified: boolean; metaCap: number | null } | null;
}

const CAP_PRESETS = [100, 200, 250, 500] as const;

const HEALTH_DOT: Record<'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN', string> = {
  GREEN: 'bg-emerald-500',
  YELLOW: 'bg-amber-500',
  RED: 'bg-red-500',
  UNKNOWN: 'bg-muted-foreground/60',
};

const STATUS_VARIANT: Record<CollegeStatus, 'default' | 'secondary' | 'destructive'> = {
  active: 'default',
  pending: 'secondary',
  suspended: 'destructive',
};

async function readError(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return (body && typeof body.error === 'string' && body.error) || fallback;
}

export function CollegesAdmin({
  onShowBroadcasts,
  onShowActivity,
  onChanged,
}: {
  /** Jump to the Campaigns tab filtered to this college. */
  onShowBroadcasts?: (collegeId: string) => void;
  /** Jump to the Activity tab filtered to this college. */
  onShowActivity?: (collegeId: string) => void;
  /** A college changed — refresh the portal totals and college filters. */
  onChanged?: () => void;
} = {}) {
  const t = useTranslations('Admin');
  const { isPlatformAdmin, profileLoading } = useAuth();

  const [colleges, setColleges] = useState<College[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [login, setLogin] = useState<{ title: string; login: Login } | null>(null);
  const [directLogin, setDirectLogin] = useState<DirectLoginTarget | null>(null);
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});
  const [capDrafts, setCapDrafts] = useState<Record<string, string>>({});
  const [healthByCollege, setHealthByCollege] = useState<Record<string, PhoneHealth | 'loading' | 'error'>>({});
  const [pauseTarget, setPauseTarget] = useState<College | null>(null);
  const [pauseReasonDraft, setPauseReasonDraft] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<College | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/colleges', { cache: 'no-store' });
      if (!res.ok) {
        toast.error(await readError(res, t('loadFailed')));
        return;
      }
      const body = (await res.json()) as { colleges: College[] };
      setColleges(body.colleges);
      setRateDrafts(
        Object.fromEntries(
          body.colleges.map((c) => [c.id, c.broadcastRatePkr === null ? '' : String(c.broadcastRatePkr)]),
        ),
      );
      setCapDrafts(
        Object.fromEntries(
          body.colleges.map((c) => [c.id, c.dailyMessageCap === null ? '' : String(c.dailyMessageCap)]),
        ),
      );
    } catch {
      toast.error(t('networkError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (isPlatformAdmin) void load();
  }, [isPlatformAdmin, load]);

  const patch = useCallback(
    async (id: string, body: Record<string, unknown>, success: string) => {
      setBusyId(id);
      try {
        const res = await fetch(`/api/admin/colleges/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          toast.error(await readError(res, t('updateFailed')));
          return;
        }
        toast.success(success);
        await load();
        onChanged?.();
      } catch {
        toast.error(t('networkError'));
      } finally {
        setBusyId(null);
      }
    },
    [load, onChanged, t],
  );

  const resetPassword = useCallback(
    async (college: College) => {
      if (!window.confirm(t('resetConfirm', { email: college.ownerEmail ?? '' }))) return;
      setBusyId(college.id);
      try {
        const res = await fetch(`/api/admin/colleges/${college.id}/reset-password`, {
          method: 'POST',
          headers: { 'X-Requested-With': 'StudyPak' },
        });
        if (!res.ok) {
          toast.error(await readError(res, t('updateFailed')));
          return;
        }
        const body = (await res.json()) as { login: Login };
        setLogin({ title: t('newPasswordTitle', { college: college.name }), login: body.login });
      } catch {
        toast.error(t('networkError'));
      } finally {
        setBusyId(null);
      }
    },
    [t],
  );

  const openDirectLogin = useCallback(
    async (college: College) => {
      setBusyId(college.id);
      try {
        const res = await fetch(`/api/admin/colleges/${college.id}/direct-login`, {
          method: 'POST',
          headers: { 'X-Requested-With': 'StudyPak' },
        });
        if (!res.ok) {
          toast.error(await readError(res, t('directLoginFailed')));
          return;
        }
        const body = (await res.json()) as { directLogin: { email: string; url: string } };
        setDirectLogin({
          title: t('directLoginTitle', { target: college.name }),
          email: body.directLogin.email,
          url: body.directLogin.url,
        });
      } catch {
        toast.error(t('networkError'));
      } finally {
        setBusyId(null);
      }
    },
    [t],
  );

  async function deleteCollege(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deleteTarget || deleting || confirmation.trim() !== deleteTarget.name.trim()) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/colleges/${deleteTarget.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'StudyPak' },
        body: JSON.stringify({ confirmation }),
      });
      if (!res.ok) {
        toast.error(await readError(res, t('deleteFailed')));
        if (res.status === 404) setDeleteTarget(null);
        return;
      }
      const deletedId = deleteTarget.id;
      setDeleteTarget(null);
      setColleges((previous) => previous?.filter((college) => college.id !== deletedId) ?? null);
      toast.success(t('deleted'));
      onChanged?.();
    } catch {
      toast.error(t('networkError'));
    } finally {
      await load();
      setDeleting(false);
    }
  }

  const checkCollegeHealth = useCallback(async (collegeId: string) => {
    setHealthByCollege((prev) => ({ ...prev, [collegeId]: 'loading' }));
    try {
      const res = await fetch(`/api/whatsapp/health?accountId=${encodeURIComponent(collegeId)}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('Health lookup failed');
      const data = (await res.json()) as PhoneHealth;
      setHealthByCollege((prev) => ({ ...prev, [collegeId]: data }));
    } catch {
      setHealthByCollege((prev) => ({ ...prev, [collegeId]: 'error' }));
    }
  }, []);

  if (profileLoading) return null;
  if (!isPlatformAdmin) {
    return <p className="text-sm text-muted-foreground">{t('notAllowed')}</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-foreground">
            <Building2 className="h-6 w-6 text-primary" />
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
            {t('refresh')}
          </Button>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            {t('newCollege')}
          </Button>
        </div>
      </div>

      <Card className="border-border bg-card">
        <CardContent className="p-0">
          {colleges === null ? (
            <div className="flex items-center justify-center p-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : colleges.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">{t('empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('colCollege')}</TableHead>
                    <TableHead>{t('colStatus')}</TableHead>
                    <TableHead className="text-right">{t('colMembers')}</TableHead>
                    <TableHead className="text-right">{t('colContacts')}</TableHead>
                    <TableHead className="text-right">{t('colCampaigns')}</TableHead>
                    <TableHead>{t('colWhatsapp')}</TableHead>
                    <TableHead>{t('colDailyCap')}</TableHead>
                    <TableHead>{t('colRate')}</TableHead>
                    <TableHead className="text-right">{t('colActions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {colleges.map((c) => {
                    const busy = busyId === c.id;
                    const draft = rateDrafts[c.id] ?? '';
                    const savedRate = c.broadcastRatePkr === null ? '' : String(c.broadcastRatePkr);
                    const capDraft = capDrafts[c.id] ?? '';
                    const savedCap = c.dailyMessageCap === null ? '' : String(c.dailyMessageCap);
                    const health = healthByCollege[c.id];
                    return (
                      <TableRow key={c.id}>
                        <TableCell>
                          <div className="font-medium text-foreground">{c.name}</div>
                          <div className="text-xs text-muted-foreground">{c.ownerEmail ?? '—'}</div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col items-start gap-1">
                            <Badge variant={STATUS_VARIANT[c.status]}>{t(`status.${c.status}`)}</Badge>
                            {c.sendingPaused && (
                              <Badge variant="destructive" className="gap-1 text-[10px]">
                                <ShieldAlert className="h-3 w-3" />
                                {t('sendingPausedBadge')}
                              </Badge>
                            )}
                            {c.sendingPaused && c.sendingPauseReason && (
                              <p className="max-w-44 text-[11px] text-muted-foreground">
                                {c.sendingPauseReason}
                              </p>
                            )}
                            {c.deletionStarted && (
                              <p className="mt-1 text-xs text-muted-foreground">{t('deletionPending')}</p>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{c.members}</TableCell>
                        <TableCell className="text-right tabular-nums">{c.contacts}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {onShowBroadcasts ? (
                            <button
                              type="button"
                              className="text-primary underline-offset-2 hover:underline"
                              title={t('showCampaigns', { college: c.name })}
                              onClick={() => onShowBroadcasts(c.id)}
                            >
                              {c.broadcasts}
                            </button>
                          ) : (
                            c.broadcasts
                          )}
                        </TableCell>
                        <TableCell className="text-sm">
                          <div className="space-y-1">
                            <div>
                              {c.whatsapp
                                ? c.whatsapp.connected
                                  ? t('waConnected', { tail: c.whatsapp.phoneNumberIdTail })
                                  : t('waDisconnected')
                                : t('waNone')}
                            </div>
                            {c.quota && (
                              <p className="text-xs text-muted-foreground tabular-nums">
                                {t('quotaSummary', {
                                  used: c.quota.used,
                                  cap: c.quota.cap,
                                  meta: c.quota.metaCap !== null ? String(c.quota.metaCap) : '250*',
                                })}
                              </p>
                            )}
                            {c.whatsapp?.connected && (
                              <div className="flex items-center gap-1.5">
                                {health && health !== 'loading' && health !== 'error' ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
                                    <span
                                      className={`inline-block size-2 rounded-full ${HEALTH_DOT[health.quality]}`}
                                      aria-hidden
                                    />
                                    {t(`rating.${health.quality}`)}
                                    {health.limit?.kind === 'tier'
                                      ? ` · ${health.limit.perDay.toLocaleString()}/24h`
                                      : health.limit?.kind === 'unlimited'
                                        ? ` · ${t('ratingUnlimited')}`
                                        : ''}
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    className="text-xs text-primary underline-offset-2 hover:underline disabled:opacity-50"
                                    disabled={health === 'loading'}
                                    onClick={() => void checkCollegeHealth(c.id)}
                                  >
                                    {health === 'loading'
                                      ? t('checkingRating')
                                      : health === 'error'
                                        ? t('ratingRetry')
                                        : t('checkRating')}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              <Input
                                aria-label={t('dailyCapLabel', { college: c.name })}
                                className="h-8 w-24"
                                inputMode="numeric"
                                placeholder={t('dailyCapAuto')}
                                value={capDraft}
                                disabled={c.deletionStarted}
                                onChange={(e) =>
                                  setCapDrafts((d) => ({ ...d, [c.id]: e.target.value }))
                                }
                              />
                              {capDraft !== savedCap && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy || c.deletionStarted}
                                  onClick={() =>
                                    void patch(
                                      c.id,
                                      { dailyMessageCap: capDraft.trim() || null },
                                      t('dailyCapSaved'),
                                    )
                                  }
                                >
                                  {t('save')}
                                </Button>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {CAP_PRESETS.map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  disabled={busy || c.deletionStarted}
                                  onClick={() =>
                                    void patch(
                                      c.id,
                                      { dailyMessageCap: preset },
                                      t('dailyCapSaved'),
                                    )
                                  }
                                  className={`rounded border px-1.5 py-0.5 text-[10px] tabular-nums transition-colors ${
                                    c.dailyMessageCap === preset
                                      ? 'border-primary bg-primary/10 text-primary'
                                      : 'border-border text-muted-foreground hover:bg-muted'
                                  }`}
                                >
                                  {preset}
                                </button>
                              ))}
                              {c.dailyMessageCap !== null && (
                                <button
                                  type="button"
                                  disabled={busy || c.deletionStarted}
                                  onClick={() =>
                                    void patch(
                                      c.id,
                                      { dailyMessageCap: null },
                                      t('dailyCapSaved'),
                                    )
                                  }
                                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted"
                                >
                                  {t('dailyCapAuto')}
                                </button>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Input
                              aria-label={t('rateLabel', { college: c.name })}
                              className="h-8 w-24"
                              inputMode="decimal"
                              placeholder={t('ratePlaceholder')}
                              value={draft}
                              disabled={c.deletionStarted}
                              onChange={(e) => setRateDrafts((d) => ({ ...d, [c.id]: e.target.value }))}
                            />
                            {draft !== savedRate && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy || c.deletionStarted}
                                onClick={() =>
                                  void patch(c.id, { broadcastRatePkr: draft.trim() }, t('rateSaved'))
                                }
                              >
                                {t('save')}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            {c.status === 'active' && !c.deletionStarted && (
                              c.sendingPaused ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() =>
                                    void patch(
                                      c.id,
                                      { sendingPaused: false },
                                      t('sendingResumed'),
                                    )
                                  }
                                >
                                  <Play className="h-3.5 w-3.5" />
                                  {t('resumeSending')}
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => {
                                    setPauseReasonDraft(t('pauseReasonDefault'));
                                    setPauseTarget(c);
                                  }}
                                >
                                  <Pause className="h-3.5 w-3.5" />
                                  {t('pauseSending')}
                                </Button>
                              )
                            )}
                            {c.status === 'pending' && (
                              <Button size="sm" disabled={busy}
                                onClick={() => void patch(c.id, { status: 'active' }, t('approved'))}>
                                {t('approve')}
                              </Button>
                            )}
                            {c.status !== 'suspended' && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  const pending = c.status === 'pending';
                                  const action = pending ? 'decline' : 'revokeApproval';
                                  const message = pending ? 'declined' : 'approvalRevoked';
                                  if (window.confirm(t(`${action}Confirm`, { college: c.name }))) {
                                    void patch(c.id, { status: 'suspended' }, t(message));
                                  }
                                }}
                              >
                                {t(c.status === 'pending' ? 'decline' : 'revokeApproval')}
                              </Button>
                            )}
                            {c.status === 'suspended' && !c.deletionStarted && (
                              <Button size="sm" variant="outline" disabled={busy}
                                onClick={() => void patch(c.id, { status: 'active' }, t('reactivated'))}>
                                {t('reactivate')}
                              </Button>
                            )}
                            {c.status === 'suspended' && (
                              <Button
                                size="sm"
                                variant="destructive"
                                disabled={busy || deleting}
                                onClick={() => {
                                  setConfirmation('');
                                  setDeleteTarget(c);
                                }}
                              >
                                <Trash2 className="h-4 w-4" />
                                {t(c.deletionStarted ? 'retryDeletion' : 'deleteCollege')}
                              </Button>
                            )}
                            {onShowActivity && (
                              <Button size="sm" variant="ghost"
                                aria-label={t('showActivity', { college: c.name })}
                                title={t('showActivity', { college: c.name })}
                                onClick={() => onShowActivity(c.id)}>
                                <Activity className="h-4 w-4" />
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" disabled={busy || c.deletionStarted}
                              aria-label={t('directLogin')} title={t('directLogin')}
                              onClick={() => void openDirectLogin(c)}>
                              <LogIn className="h-4 w-4" />
                            </Button>
                            <Button size="sm" variant="ghost" disabled={busy || c.deletionStarted}
                              aria-label={t('resetPassword')} title={t('resetPassword')}
                              onClick={() => void resetPassword(c)}>
                              <KeyRound className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">{t('rateHint')}</p>

      <Dialog
        open={pauseTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busyId) setPauseTarget(null);
        }}
      >
        {pauseTarget && (
          <DialogContent showCloseButton={!busyId} className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('pauseSendingTitle', { college: pauseTarget.name })}</DialogTitle>
              <DialogDescription>{t('pauseSendingDesc')}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {(['pausePresetRed', 'pausePresetLow', 'pausePresetHold'] as const).map((key) => {
                  const text = t(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setPauseReasonDraft(text)}
                      className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      {text}
                    </button>
                  );
                })}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pause-sending-reason">{t('pauseReasonLabel')}</Label>
                <Input
                  id="pause-sending-reason"
                  value={pauseReasonDraft}
                  onChange={(e) => setPauseReasonDraft(e.target.value)}
                  maxLength={300}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={busyId !== null} onClick={() => setPauseTarget(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="destructive"
                disabled={busyId !== null}
                onClick={() => {
                  const target = pauseTarget;
                  void patch(
                    target.id,
                    {
                      sendingPaused: true,
                      sendingPauseReason: pauseReasonDraft.trim() || null,
                    },
                    t('sendingPausedToast'),
                  ).then(() => setPauseTarget(null));
                }}
              >
                {busyId === pauseTarget.id && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('pauseSending')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <CreateCollegeDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(collegeName, created) => {
          setCreateOpen(false);
          setLogin({ title: t('createdTitle', { college: collegeName }), login: created });
          void load();
          onChanged?.();
        }}
      />
      <LoginDialog value={login} onClose={() => setLogin(null)} />
      <DirectLoginDialog value={directLogin} onClose={() => setDirectLogin(null)} />
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent showCloseButton={!deleting} className="sm:max-w-md">
          <form className="space-y-4" onSubmit={(event) => void deleteCollege(event)}>
            <DialogHeader>
              <DialogTitle>{t('deleteCollegeTitle', { college: deleteTarget?.name ?? '' })}</DialogTitle>
              <DialogDescription>{t('deleteCollegeDescription')}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="delete-college-name">{t('deleteNameLabel')}</Label>
              <Input
                id="delete-college-name"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                disabled={deleting}
                autoComplete="off"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={!deleteTarget || deleting || confirmation.trim() !== deleteTarget.name.trim()}
              >
                {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('deletePermanently')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateCollegeDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (collegeName: string, login: Login) => void;
}) {
  const t = useTranslations('Admin');
  const [collegeName, setCollegeName] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/colleges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collegeName, adminName, adminEmail }),
      });
      if (!res.ok) {
        toast.error(await readError(res, t('createFailed')));
        return;
      }
      const body = (await res.json()) as { college: { name: string }; login: Login };
      setCollegeName('');
      setAdminName('');
      setAdminEmail('');
      onCreated(body.college.name, body.login);
    } catch {
      toast.error(t('networkError'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-popover border-border sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">{t('newCollege')}</DialogTitle>
          <DialogDescription className="text-muted-foreground">{t('newCollegeDesc')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="college-name">{t('collegeName')}</Label>
            <Input id="college-name" value={collegeName} onChange={(e) => setCollegeName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="admin-name">{t('adminName')}</Label>
            <Input id="admin-name" value={adminName} onChange={(e) => setAdminName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="admin-email">{t('adminEmail')}</Label>
            <Input id="admin-email" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
          </div>
        </div>
        <DialogFooter className="bg-popover border-border">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={saving || !collegeName || !adminName || !adminEmail}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
