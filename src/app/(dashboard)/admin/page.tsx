'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Activity,
  Building2,
  Megaphone,
  MessageCircleMore,
  Radio,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';

import {
  ActivityOverview,
  BroadcastsOverview,
  DeliveryQueueOverview,
} from '@/components/admin/admin-oversight';
import { CollegesAdmin } from '@/components/admin/colleges-admin';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import type { CollegeRef } from '@/lib/admin/oversight';

type Tab = 'colleges' | 'broadcasts' | 'delivery' | 'activity';

interface CollegeSummary extends CollegeRef {
  status: 'active' | 'pending' | 'suspended';
  members: number;
  contacts: number;
  broadcasts: number;
  totalDelivered: number;
  totalConsumed: number;
  whatsapp: { connected: boolean } | null;
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  prefix = '',
}: {
  label: string;
  value: number;
  detail: string;
  icon: typeof Building2;
  prefix?: string;
}) {
  return (
    <Card className="border-border bg-card overflow-hidden shadow-xs transition-colors hover:border-primary/30">
      <CardContent className="flex items-start justify-between gap-4 p-5">
        <div className="min-w-0 space-y-1.5">
          <p className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
            {label}
          </p>
          <p className="text-foreground text-2xl font-bold tracking-tight tabular-nums sm:text-3xl">
            {prefix}
            {value.toLocaleString(undefined, { maximumFractionDigits: 2 })}
          </p>
          <p className="text-muted-foreground text-xs">{detail}</p>
        </div>
        <span className="bg-primary/10 text-primary ring-primary/15 flex size-11 shrink-0 items-center justify-center rounded-xl ring-1">
          <Icon className="size-5" />
        </span>
      </CardContent>
    </Card>
  );
}

export default function AdminPage() {
  const t = useTranslations('Admin');
  const { isPlatformAdmin } = useAuth();
  const [tab, setTab] = useState<Tab>('colleges');
  const [collegeId, setCollegeId] = useState('');
  const [colleges, setColleges] = useState<CollegeSummary[]>([]);

  // Names for the college filter on the Campaigns and Activity tabs;
  // bumped when a college is created so the filter lists it.
  const [collegesVersion, setCollegesVersion] = useState(0);

  useEffect(() => {
    if (!isPlatformAdmin) return;
    let cancelled = false;
    void (async () => {
      const res = await fetch('/api/admin/colleges', {
        cache: 'no-store',
      }).catch(() => null);
      if (!res?.ok) return;
      const body = (await res.json()) as { colleges: CollegeSummary[] };
      if (!cancelled) setColleges(body.colleges);
    })();
    return () => {
      cancelled = true;
    };
  }, [isPlatformAdmin, collegesVersion]);

  const show = (next: Tab) => (id: string) => {
    setCollegeId(id);
    setTab(next);
  };

  if (!isPlatformAdmin) return <CollegesAdmin />;

  const activeColleges = colleges.filter(
    (college) => college.status === 'active'
  ).length;
  const connectedColleges = colleges.filter(
    (college) => college.whatsapp?.connected
  ).length;
  const members = colleges.reduce(
    (total, college) => total + college.members,
    0
  );
  const contacts = colleges.reduce(
    (total, college) => total + college.contacts,
    0
  );
  const broadcasts = colleges.reduce(
    (total, college) => total + (college.broadcasts || 0),
    0
  );
  const totalDelivered = colleges.reduce(
    (total, college) => total + (college.totalDelivered || 0),
    0
  );
  const totalConsumed = colleges.reduce(
    (total, college) => total + (college.totalConsumed || 0),
    0
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-8">
      <div className="border-border bg-card rounded-2xl border p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <span className="bg-primary/10 text-primary ring-primary/20 hidden size-12 shrink-0 items-center justify-center rounded-2xl ring-1 sm:flex">
              <ShieldCheck className="size-6" />
            </span>
            <div>
              <p className="text-primary text-xs font-semibold tracking-[0.18em] uppercase">
                {t('platformLabel')}
              </p>
              <h1 className="text-foreground mt-1 text-2xl font-bold tracking-tight sm:text-3xl">
                {t('portalTitle')}
              </h1>
              <p className="text-muted-foreground mt-1.5 max-w-2xl text-sm">
                {t('portalDescription')}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <MetricCard
          label={t('metricColleges')}
          value={colleges.length}
          detail={t('metricCollegesDetail', { active: activeColleges })}
          icon={Building2}
        />
        <MetricCard
          label={t('metricUsers')}
          value={members}
          detail={t('metricUsersDetail')}
          icon={Users}
        />
        <MetricCard
          label={t('metricContacts')}
          value={contacts}
          detail={t('metricContactsDetail', { connected: connectedColleges })}
          icon={MessageCircleMore}
        />
        <MetricCard
          label={t('metricCampaigns')}
          value={broadcasts}
          detail={t('metricCampaignsDetail')}
          icon={Megaphone}
        />
        <MetricCard
          label="Total Consumption"
          value={totalConsumed}
          prefix="PKR "
          detail={`${totalDelivered.toLocaleString()} delivered · PKR 4.5 / msg`}
          icon={Wallet}
        />
      </div>

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as Tab)}
        className="space-y-5"
      >
        <div className="border-border bg-card inline-flex w-full rounded-xl border p-1.5 shadow-xs sm:w-auto">
          <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 bg-transparent p-0 sm:w-auto">
            <TabsTrigger value="colleges" className="gap-2 rounded-lg px-3.5 py-2 text-sm">
              <Building2 className="size-4 shrink-0" />
              <span>{t('tabColleges')}</span>
            </TabsTrigger>
            <TabsTrigger value="broadcasts" className="gap-2 rounded-lg px-3.5 py-2 text-sm">
              <Megaphone className="size-4 shrink-0" />
              <span>{t('tabCampaigns')}</span>
            </TabsTrigger>
            <TabsTrigger value="delivery" className="gap-2 rounded-lg px-3.5 py-2 text-sm">
              <Radio className="size-4 shrink-0" />
              <span>{t('deliveryQueueTitle')}</span>
            </TabsTrigger>
            <TabsTrigger value="activity" className="gap-2 rounded-lg px-3.5 py-2 text-sm">
              <Activity className="size-4 shrink-0" />
              <span>{t('tabActivity')}</span>
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="colleges" className="mt-0">
          <CollegesAdmin
            onShowBroadcasts={show('broadcasts')}
            onShowActivity={show('activity')}
            onChanged={() => setCollegesVersion((v) => v + 1)}
          />
        </TabsContent>
        <TabsContent value="delivery" className="mt-0">
          <DeliveryQueueOverview
            colleges={colleges}
            collegeId={collegeId}
            onCollegeChange={setCollegeId}
          />
        </TabsContent>
        <TabsContent value="broadcasts" className="mt-0">
          <BroadcastsOverview
            colleges={colleges}
            collegeId={collegeId}
            onCollegeChange={setCollegeId}
          />
        </TabsContent>
        <TabsContent value="activity" className="mt-0">
          <ActivityOverview
            colleges={colleges}
            collegeId={collegeId}
            onCollegeChange={setCollegeId}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
