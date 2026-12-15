'use client';

// Platform-admin college management.
// Lists every college as a clean, multi-zone card with usage totals, live
// WhatsApp health & 24h allowance, billing rate, sending pause control,
// and owner lifecycle/access actions. All writes go through /api/admin/colleges.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Activity,
  Building2,
  CheckCircle2,
  ChevronDown,
  Clock,
  KeyRound,
  Loader2,
  LogIn,
  Mail,
  Megaphone,
  Pause,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldOff,
  Trash2,
  User,
  X,
} from 'lucide-react';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
  totalDelivered?: number;
  totalConsumed?: number;
  whatsapp: {
    connected: boolean;
    phoneNumberIdTail: string;
    displayPhoneNumber?: string | null;
  } | null;
  broadcastRatePkr: number | null;
  dailyMessageCap: number | null;
  sendingPaused: boolean;
  sendingPauseReason: string | null;
  messageDelayMinSeconds: number;
  messageDelayMaxSeconds: number;
  quota: { used: number; cap: number; remaining: number; verified: boolean; metaCap: number | null } | null;
}

type FilterKey = 'all' | 'active' | 'paused' | 'pending' | 'suspended';
type DelayUnit = 's' | 'm';

interface DelayDraft {
  min: string;
  max: string;
  unit: DelayUnit;
}

const CAP_PRESETS = [100, 200, 250, 500] as const;

const DELAY_PRESETS: readonly { min: number; max: number; labelKey?: 'delayPresetDefault' | 'delayOff' }[] = [
  { min: 30, max: 60, labelKey: 'delayPresetDefault' },
  { min: 15, max: 30 },
  { min: 60, max: 120 },
  { min: 120, max: 300 },
  { min: 0, max: 0, labelKey: 'delayOff' },
];

function formatDelayShort(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function toDelayDraft(minSeconds: number, maxSeconds: number): DelayDraft {
  if (minSeconds >= 60 && maxSeconds >= 60 && minSeconds % 60 === 0 && maxSeconds % 60 === 0) {
    return { min: String(minSeconds / 60), max: String(maxSeconds / 60), unit: 'm' };
  }
  return { min: String(minSeconds), max: String(maxSeconds), unit: 's' };
}

function parseDelayDraftSeconds(draft: DelayDraft): { minSec: number; maxSec: number; valid: boolean } {
  const minRaw = Number(draft.min.trim());
  const maxRaw = Number(draft.max.trim());
  const mult = draft.unit === 'm' ? 60 : 1;
  const minSec = Math.round(minRaw * mult);
  const maxSec = Math.round(maxRaw * mult);
  const valid =
    draft.min.trim() !== '' &&
    draft.max.trim() !== '' &&
    Number.isFinite(minRaw) &&
    Number.isFinite(maxRaw) &&
    minSec >= 0 &&
    maxSec <= 3600 &&
    minSec <= maxSec;
  return { minSec, maxSec, valid };
}

const HEALTH_STYLE: Record<
  'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN',
  { dot: string; badge: string }
> = {
  GREEN: {
    dot: 'bg-emerald-500',
    badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  YELLOW: {
    dot: 'bg-amber-500',
    badge: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  RED: {
    dot: 'bg-red-500',
    badge: 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300',
  },
  UNKNOWN: {
    dot: 'bg-muted-foreground/60',
    badge: 'border-border bg-muted text-muted-foreground',
  },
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

function getInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed[0].toUpperCase() : '?';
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
  const [delayDrafts, setDelayDrafts] = useState<Record<string, DelayDraft>>({});
  const [healthByCollege, setHealthByCollege] = useState<Record<string, PhoneHealth | 'loading' | 'error'>>({});
  const [pauseTarget, setPauseTarget] = useState<College | null>(null);
  const [pauseReasonDraft, setPauseReasonDraft] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<College | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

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
      setDelayDrafts(
        Object.fromEntries(
          body.colleges.map((c) => [
            c.id,
            toDelayDraft(c.messageDelayMinSeconds ?? 30, c.messageDelayMaxSeconds ?? 60),
          ]),
        ),
      );
    } catch {
      toast.error(t('networkError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!isPlatformAdmin) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void load();
    });
    return () => {
      active = false;
    };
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

  const counts = useMemo(() => {
    const list = colleges ?? [];
    return {
      all: list.length,
      active: list.filter((c) => c.status === 'active').length,
      paused: list.filter((c) => c.sendingPaused).length,
      pending: list.filter((c) => c.status === 'pending').length,
      suspended: list.filter((c) => c.status === 'suspended').length,
    };
  }, [colleges]);

  const filteredColleges = useMemo(() => {
    if (!colleges) return null;
    const query = search.trim().toLowerCase();
    return colleges.filter((c) => {
      if (filter === 'paused' && !c.sendingPaused) return false;
      if (filter === 'active' && c.status !== 'active') return false;
      if (filter === 'pending' && c.status !== 'pending') return false;
      if (filter === 'suspended' && c.status !== 'suspended') return false;
      if (!query) return true;
      return (
        c.name.toLowerCase().includes(query) ||
        (c.ownerEmail?.toLowerCase().includes(query) ?? false) ||
        (c.ownerName?.toLowerCase().includes(query) ?? false) ||
        (c.whatsapp?.displayPhoneNumber?.toLowerCase().includes(query) ?? false)
      );
    });
  }, [colleges, filter, search]);

  if (profileLoading) return null;
  if (!isPlatformAdmin) {
    return <p className="text-sm text-muted-foreground">{t('notAllowed')}</p>;
  }

  const filterChips: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: t('filterAll'), count: counts.all },
    { key: 'active', label: t('status.active'), count: counts.active },
    { key: 'paused', label: t('filterPausedSending'), count: counts.paused },
    { key: 'pending', label: t('status.pending'), count: counts.pending },
    { key: 'suspended', label: t('status.suspended'), count: counts.suspended },
  ];

  return (
    <div className="space-y-5">
      <Card className="border-border bg-card shadow-xs">
        <CardContent className="space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2.5 text-xl font-semibold text-foreground">
                <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-lg">
                  <Building2 className="size-4" />
                </span>
                <span>{t('title')}</span>
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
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

          <div className="flex flex-col gap-3 border-t border-border/60 pt-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative w-full lg:max-w-sm">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('searchCollegesPlaceholder')}
                className="h-9 pr-8 pl-9"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={t('clearFilters')}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {filterChips.map((chip) => {
                const active = filter === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => setFilter(chip.key)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <span>{chip.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                        active ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {chip.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {filteredColleges === null ? (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="flex items-center justify-center p-12 text-muted-foreground">
            <Loader2 className="h-6 w-6 animate-spin" />
          </CardContent>
        </Card>
      ) : colleges && colleges.length === 0 ? (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {t('empty')}
          </CardContent>
        </Card>
      ) : filteredColleges.length === 0 ? (
        <Card className="border-border bg-card shadow-xs">
          <CardContent className="flex flex-col items-center gap-3 p-10 text-center">
            <p className="text-sm text-muted-foreground">{t('noMatchingColleges')}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearch('');
                setFilter('all');
              }}
            >
              {t('clearFilters')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-5">
          {filteredColleges.map((c) => {
            const busy = busyId === c.id;
            const draft = rateDrafts[c.id] ?? '';
            const savedRate = c.broadcastRatePkr === null ? '' : String(c.broadcastRatePkr);
            const capDraft = capDrafts[c.id] ?? '';
            const savedCap = c.dailyMessageCap === null ? '' : String(c.dailyMessageCap);
            const savedDelayMin = c.messageDelayMinSeconds ?? 30;
            const savedDelayMax = c.messageDelayMaxSeconds ?? 60;
            const delayDraft = delayDrafts[c.id] ?? toDelayDraft(savedDelayMin, savedDelayMax);
            const parsedDelay = parseDelayDraftSeconds(delayDraft);
            const delayDirty =
              parsedDelay.minSec !== savedDelayMin || parsedDelay.maxSec !== savedDelayMax;
            const health = healthByCollege[c.id];
            const connectedPhone =
              (health && health !== 'loading' && health !== 'error'
                ? health.displayPhoneNumber
                : null) ??
              c.whatsapp?.displayPhoneNumber ??
              null;

            const quotaPct =
              c.quota && c.quota.cap > 0
                ? Math.min(100, Math.round((c.quota.used / c.quota.cap) * 100))
                : 0;
            const quotaBarColor =
              quotaPct >= 100
                ? 'bg-destructive'
                : quotaPct >= 80
                  ? 'bg-amber-500'
                  : 'bg-primary';

            const cardBorder = c.sendingPaused
              ? 'border-destructive/40'
              : c.status === 'pending'
                ? 'border-amber-500/40'
                : 'border-border';

            const distinctOwnerName =
              c.ownerName &&
              c.ownerName.trim().toLowerCase() !== c.name.trim().toLowerCase()
                ? c.ownerName.trim()
                : null;

            return (
              <Card
                key={c.id}
                className={`${cardBorder} bg-card overflow-hidden shadow-xs transition-shadow hover:shadow-sm`}
              >
                {/* Zone 1: Header Band — Identity, Primary Quick Actions & Account Menu */}
                <div className="flex flex-col gap-3 border-b border-border bg-muted/25 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <span className="bg-primary/12 text-primary ring-primary/20 flex size-11 shrink-0 items-center justify-center rounded-xl text-base font-bold ring-1">
                      {getInitial(c.name)}
                    </span>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h3 className="truncate text-base font-semibold text-foreground sm:text-lg">
                        {c.name}
                      </h3>
                      <Badge variant={STATUS_VARIANT[c.status]}>{t(`status.${c.status}`)}</Badge>
                      {c.sendingPaused && (
                        <Badge variant="destructive" className="gap-1">
                          <ShieldAlert className="size-3" />
                          {t('sendingPausedBadge')}
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {c.status === 'pending' && (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void patch(c.id, { status: 'active' }, t('approved'))}
                      >
                        {t('approve')}
                      </Button>
                    )}
                    {onShowBroadcasts && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="bg-background"
                        onClick={() => onShowBroadcasts(c.id)}
                      >
                        <Megaphone className="size-3.5" />
                        {t('tabCampaigns')}
                      </Button>
                    )}
                    {onShowActivity && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="bg-background"
                        onClick={() => onShowActivity(c.id)}
                      >
                        <Activity className="size-3.5" />
                        {t('tabActivity')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="bg-background"
                      disabled={busy || c.deletionStarted}
                      onClick={() => void openDirectLogin(c)}
                    >
                      <LogIn className="size-3.5" />
                      {t('directLogin')}
                    </Button>

                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="sm"
                            variant="outline"
                            className="bg-background"
                            disabled={busy}
                          />
                        }
                      >
                        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <ChevronDown className="size-3.5" />}
                        {t('colActions')}
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-max min-w-48">
                        <DropdownMenuItem
                          disabled={busy || c.deletionStarted}
                          onClick={() => void resetPassword(c)}
                        >
                          <KeyRound />
                          {t('resetPassword')}
                        </DropdownMenuItem>
                        {c.status === 'suspended' && !c.deletionStarted && (
                          <DropdownMenuItem
                            disabled={busy}
                            onClick={() => void patch(c.id, { status: 'active' }, t('reactivated'))}
                          >
                            <CheckCircle2 />
                            {t('reactivate')}
                          </DropdownMenuItem>
                        )}
                        {c.status !== 'suspended' && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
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
                              <ShieldOff />
                              {t(c.status === 'pending' ? 'decline' : 'revokeApproval')}
                            </DropdownMenuItem>
                          </>
                        )}
                        {c.status === 'suspended' && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              disabled={busy || deleting}
                              onClick={() => {
                                setConfirmation('');
                                setDeleteTarget(c);
                              }}
                            >
                              <Trash2 />
                              {t(c.deletionStarted ? 'retryDeletion' : 'deleteCollege')}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                {/* Separated Owner & Contact Metadata Strip */}
                <div className="flex flex-wrap items-center gap-2.5 border-b border-border/60 bg-background/60 px-5 py-2.5 text-xs">
                  {distinctOwnerName && (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/35 px-2.5 py-1 font-medium text-foreground">
                      <User className="size-3.5 text-muted-foreground" />
                      {distinctOwnerName}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/35 px-2.5 py-1 text-muted-foreground">
                    <Mail className="size-3.5 shrink-0" />
                    <span className="truncate text-foreground">{c.ownerEmail ?? '—'}</span>
                  </span>
                  {connectedPhone && (
                    <span
                      dir="ltr"
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-300 tabular-nums"
                    >
                      <Phone className="size-3.5 shrink-0" />
                      {connectedPhone}
                    </span>
                  )}
                </div>

                {/* Zone 2: Prominent Alert Banner when Sending is Paused or Deleting */}
                {(c.sendingPaused || c.deletionStarted) && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-destructive/20 bg-destructive/10 px-5 py-3">
                    <div className="flex items-start gap-2.5 text-sm text-destructive">
                      <ShieldAlert className="mt-0.5 size-4 shrink-0" />
                      <div>
                        {c.sendingPaused && (
                          <p className="font-medium">
                            {t('sendingPausedBadge')}
                            {c.sendingPauseReason ? ` — ${c.sendingPauseReason}` : ''}
                          </p>
                        )}
                        {c.deletionStarted && (
                          <p className="text-xs">{t('deletionPending')}</p>
                        )}
                      </div>
                    </div>
                    {c.status === 'active' && !c.deletionStarted && c.sendingPaused && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        className="border-destructive/30 bg-background hover:bg-background/80"
                        onClick={() =>
                          void patch(c.id, { sendingPaused: false }, t('sendingResumed'))
                        }
                      >
                        <Play className="size-3.5" />
                        {t('resumeSending')}
                      </Button>
                    )}
                  </div>
                )}

                <CardContent className="space-y-5 p-5">
                  {/* Zone 3: Usage & Connection Stat Tiles */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-border/70 bg-muted/25 px-4 py-3">
                      <p className="text-xs font-medium text-muted-foreground">{t('colMembers')}</p>
                      <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                        {c.members.toLocaleString()}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-muted/25 px-4 py-3">
                      <p className="text-xs font-medium text-muted-foreground">{t('colContacts')}</p>
                      <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                        {c.contacts.toLocaleString()}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-muted/25 px-4 py-3">
                      <p className="text-xs font-medium text-muted-foreground">{t('colCampaigns')}</p>
                      {onShowBroadcasts ? (
                        <button
                          type="button"
                          onClick={() => onShowBroadcasts(c.id)}
                          title={t('showCampaigns', { college: c.name })}
                          className="mt-1 text-xl font-semibold tabular-nums text-primary underline-offset-4 hover:underline"
                        >
                          {c.broadcasts.toLocaleString()}
                        </button>
                      ) : (
                        <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                          {c.broadcasts.toLocaleString()}
                        </p>
                      )}
                    </div>
                    <div className="rounded-xl border border-border/70 bg-muted/25 px-4 py-3">
                      <p className="text-xs font-medium text-muted-foreground">{t('colWhatsapp')}</p>
                      <div className="mt-1.5 flex items-center gap-2 text-sm font-medium text-foreground">
                        <span
                          className={`inline-block size-2.5 shrink-0 rounded-full ${
                            c.whatsapp?.connected
                              ? 'bg-emerald-500'
                              : c.whatsapp
                                ? 'bg-amber-500'
                                : 'bg-muted-foreground/40'
                          }`}
                          aria-hidden
                        />
                        <span className="truncate">
                          {c.whatsapp
                            ? c.whatsapp.connected
                              ? t('waConnected', { tail: c.whatsapp.phoneNumberIdTail })
                              : t('waDisconnected')
                            : t('waNone')}
                        </span>
                      </div>
                      {connectedPhone && (
                        <p
                          dir="ltr"
                          className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-foreground tabular-nums"
                        >
                          <Phone className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span className="truncate">{connectedPhone}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Zone 4: Two Separated Management Panels */}
                  <div className="grid gap-4 lg:grid-cols-2">
                    {/* Panel A: WhatsApp Rating & 24h Quota */}
                    <div className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-card-2 p-4">
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-semibold text-foreground">
                            {t('sectionQuotaTitle')}
                          </h4>
                          {c.whatsapp?.connected && (
                            <div className="flex items-center gap-1.5">
                              {health && health !== 'loading' && health !== 'error' ? (
                                <>
                                  <span
                                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${HEALTH_STYLE[health.quality].badge}`}
                                  >
                                    <span
                                      className={`inline-block size-2 rounded-full ${HEALTH_STYLE[health.quality].dot}`}
                                      aria-hidden
                                    />
                                    {t(`rating.${health.quality}`)}
                                    {health.limit?.kind === 'tier'
                                      ? ` · ${health.limit.perDay.toLocaleString()}/24h`
                                      : health.limit?.kind === 'unlimited'
                                        ? ` · ${t('ratingUnlimited')}`
                                        : ''}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={t('checkRating')}
                                    title={t('checkRating')}
                                    onClick={() => void checkCollegeHealth(c.id)}
                                    className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  >
                                    <RefreshCw className="size-3.5" />
                                  </button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={health === 'loading'}
                                  onClick={() => void checkCollegeHealth(c.id)}
                                >
                                  {health === 'loading' && (
                                    <Loader2 className="size-3 animate-spin" />
                                  )}
                                  {health === 'loading'
                                    ? t('checkingRating')
                                    : health === 'error'
                                      ? t('ratingRetry')
                                      : t('checkRating')}
                                </Button>
                              )}
                            </div>
                          )}
                        </div>

                        {c.quota && (
                          <div className="space-y-1.5">
                            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={`h-full rounded-full transition-all ${quotaBarColor}`}
                                style={{ width: `${quotaPct}%` }}
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                              <span>
                                {t('quotaSummary', {
                                  used: c.quota.used,
                                  cap: c.quota.cap,
                                  meta: c.quota.metaCap !== null ? String(c.quota.metaCap) : '250*',
                                })}
                              </span>
                              <span className="font-medium text-foreground">
                                {t('remainingQuota', { remaining: c.quota.remaining.toLocaleString() })}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="space-y-2.5 border-t border-border/60 pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Label
                            htmlFor={`cap-${c.id}`}
                            className="text-xs font-medium text-muted-foreground"
                          >
                            {t('colDailyCap')}
                          </Label>
                          <div className="flex flex-wrap gap-1.5">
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
                                className={`rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums transition-colors ${
                                  c.dailyMessageCap === preset
                                    ? 'border-primary bg-primary/10 text-primary'
                                    : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                                }`}
                              >
                                {preset}
                              </button>
                            ))}
                            <button
                              type="button"
                              disabled={busy || c.deletionStarted || c.dailyMessageCap === null}
                              onClick={() =>
                                void patch(
                                  c.id,
                                  { dailyMessageCap: null },
                                  t('dailyCapSaved'),
                                )
                              }
                              className={`rounded-md border px-2 py-0.5 text-xs font-medium transition-colors ${
                                c.dailyMessageCap === null
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                              }`}
                            >
                              {t('dailyCapAuto')}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <Input
                            id={`cap-${c.id}`}
                            aria-label={t('dailyCapLabel', { college: c.name })}
                            className="h-9 flex-1 bg-background"
                            inputMode="numeric"
                            placeholder={t('dailyCapAuto')}
                            value={capDraft}
                            disabled={c.deletionStarted}
                            onChange={(e) =>
                              setCapDrafts((d) => ({ ...d, [c.id]: e.target.value }))
                            }
                          />
                          <Button
                            size="sm"
                            variant={capDraft !== savedCap ? 'default' : 'outline'}
                            disabled={busy || c.deletionStarted || capDraft === savedCap}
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
                        </div>
                      </div>
                    </div>

                    {/* Panel B: Outbound Sending Controls & Billing Rate */}
                    <div className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-card-2 p-4">
                      <div className="space-y-3">
                        <h4 className="text-sm font-semibold text-foreground">
                          {t('sectionControlsTitle')}
                        </h4>
                        <div
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 ${
                            c.sendingPaused
                              ? 'border-destructive/30 bg-destructive/10'
                              : 'border-emerald-500/25 bg-emerald-500/5'
                          }`}
                        >
                          <div className="flex items-center gap-2 text-sm font-medium">
                            {c.sendingPaused ? (
                              <>
                                <ShieldAlert className="size-4 text-destructive" />
                                <span className="text-destructive">{t('sendingPausedBadge')}</span>
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                                <span className="text-foreground">{t('sendingAllowedBadge')}</span>
                              </>
                            )}
                          </div>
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
                                <Play className="size-3.5" />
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
                                <Pause className="size-3.5" />
                                {t('pauseSending')}
                              </Button>
                            )
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3.5 py-2.5 text-xs">
                          <div className="space-y-0.5">
                            <p className="text-muted-foreground">{t('colDelivered')}</p>
                            <p className="text-sm font-semibold text-foreground tabular-nums">
                              {(c.totalDelivered ?? 0).toLocaleString()}
                            </p>
                          </div>
                          <div className="space-y-0.5 text-right">
                            <p className="text-muted-foreground">Consumption (PKR 4.5/msg)</p>
                            <p className="text-sm font-semibold text-foreground tabular-nums">
                              PKR {(c.totalConsumed ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2.5 border-t border-border/60 pt-3">
                        <Label
                          htmlFor={`rate-${c.id}`}
                          className="text-xs font-medium text-muted-foreground"
                        >
                          {t('colRate')}
                        </Label>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs font-medium text-muted-foreground">
                              PKR
                            </span>
                            <Input
                              id={`rate-${c.id}`}
                              aria-label={t('rateLabel', { college: c.name })}
                              className="h-9 bg-background pl-11"
                              inputMode="decimal"
                              placeholder={t('ratePlaceholder')}
                              value={draft}
                              disabled={c.deletionStarted}
                              onChange={(e) =>
                                setRateDrafts((d) => ({ ...d, [c.id]: e.target.value }))
                              }
                            />
                          </div>
                          <Button
                            size="sm"
                            variant={draft !== savedRate ? 'default' : 'outline'}
                            disabled={busy || c.deletionStarted || draft === savedRate}
                            onClick={() =>
                              void patch(c.id, { broadcastRatePkr: draft.trim() }, t('rateSaved'))
                            }
                          >
                            {t('save')}
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Zone 5: Per-message random pacing / delay */}
                  <div className="space-y-3.5 rounded-xl border border-border bg-card-2 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                        <Clock className="size-4 text-primary" />
                        <span>{t('sectionDelayTitle')}</span>
                      </h4>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                          savedDelayMax > 0
                            ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-border bg-muted text-muted-foreground'
                        }`}
                      >
                        {savedDelayMax === 0
                          ? t('delayOff')
                          : savedDelayMin === savedDelayMax
                            ? t('delayRangeFixed', { value: formatDelayShort(savedDelayMin) })
                            : t('delayRangeRandom', {
                                min: formatDelayShort(savedDelayMin),
                                max: formatDelayShort(savedDelayMax),
                              })}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {DELAY_PRESETS.map((preset) => {
                        const active =
                          savedDelayMin === preset.min && savedDelayMax === preset.max;
                        const label = preset.labelKey
                          ? t(preset.labelKey)
                          : `${formatDelayShort(preset.min)} – ${formatDelayShort(preset.max)}`;
                        return (
                          <button
                            key={`${preset.min}-${preset.max}`}
                            type="button"
                            disabled={busy || c.deletionStarted}
                            onClick={() =>
                              void patch(
                                c.id,
                                {
                                  messageDelayMinSeconds: preset.min,
                                  messageDelayMaxSeconds: preset.max,
                                },
                                t('delaySaved'),
                              )
                            }
                            className={`rounded-md border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                              active
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-end gap-3 border-t border-border/60 pt-3">
                      <div className="space-y-1">
                        <Label
                          htmlFor={`delay-min-${c.id}`}
                          className="text-xs font-medium text-muted-foreground"
                        >
                          {t('delayMinLabel')}
                        </Label>
                        <Input
                          id={`delay-min-${c.id}`}
                          className="h-9 w-24 bg-background tabular-nums"
                          inputMode="decimal"
                          value={delayDraft.min}
                          disabled={c.deletionStarted}
                          onChange={(e) =>
                            setDelayDrafts((prev) => ({
                              ...prev,
                              [c.id]: { ...delayDraft, min: e.target.value },
                            }))
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label
                          htmlFor={`delay-max-${c.id}`}
                          className="text-xs font-medium text-muted-foreground"
                        >
                          {t('delayMaxLabel')}
                        </Label>
                        <Input
                          id={`delay-max-${c.id}`}
                          className="h-9 w-24 bg-background tabular-nums"
                          inputMode="decimal"
                          value={delayDraft.max}
                          disabled={c.deletionStarted}
                          onChange={(e) =>
                            setDelayDrafts((prev) => ({
                              ...prev,
                              [c.id]: { ...delayDraft, max: e.target.value },
                            }))
                          }
                        />
                      </div>
                      <div className="inline-flex h-9 rounded-lg border border-border bg-background p-0.5">
                        {(['s', 'm'] as const).map((unit) => {
                          const active = delayDraft.unit === unit;
                          return (
                            <button
                              key={unit}
                              type="button"
                              disabled={c.deletionStarted}
                              onClick={() => {
                                if (delayDraft.unit === unit) return;
                                const factor = unit === 'm' ? 1 / 60 : 60;
                                const convert = (raw: string) => {
                                  const num = Number(raw.trim());
                                  if (!raw.trim() || !Number.isFinite(num)) return raw;
                                  const val = Math.round(num * factor * 10) / 10;
                                  return String(val);
                                };
                                setDelayDrafts((prev) => ({
                                  ...prev,
                                  [c.id]: {
                                    min: convert(delayDraft.min),
                                    max: convert(delayDraft.max),
                                    unit,
                                  },
                                }));
                              }}
                              className={`rounded-md px-2.5 text-xs font-medium transition-colors ${
                                active
                                  ? 'bg-primary/10 text-primary'
                                  : 'text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {unit === 's' ? t('delayUnitSeconds') : t('delayUnitMinutes')}
                            </button>
                          );
                        })}
                      </div>
                      <Button
                        size="sm"
                        variant={delayDirty && parsedDelay.valid ? 'default' : 'outline'}
                        disabled={
                          busy ||
                          c.deletionStarted ||
                          !parsedDelay.valid ||
                          !delayDirty
                        }
                        onClick={() =>
                          void patch(
                            c.id,
                            {
                              messageDelayMinSeconds: parsedDelay.minSec,
                              messageDelayMaxSeconds: parsedDelay.maxSec,
                            },
                            t('delaySaved'),
                          )
                        }
                      >
                        {t('save')}
                      </Button>
                    </div>
                    {!parsedDelay.valid ? (
                      <p className="text-xs text-destructive">{t('delayInvalid')}</p>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t('delayHint')}</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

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
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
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
