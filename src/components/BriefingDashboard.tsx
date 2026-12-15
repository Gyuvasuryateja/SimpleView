import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import { ArticleDispatch, CategoryId, EditionStats, IndianNewsRecord } from '../types/news';
import { INDIAN_WATCHLIST_TOPICS } from '../data/editionData';
import { formatFriendlyError, safeFetchJson } from '../utils/safeFetch';
import { ListenLoudButton, useListenLoud } from '../utils/listenLoud';

type WatchlistTopic = Exclude<CategoryId, 'all'>;
type DeliveryWindow = '07:00 Morning Brief' | '18:00 Evening Wrap';

interface BriefingDashboardProps {
  dispatches: ArticleDispatch[];
  records: IndianNewsRecord[];
  editionStats: EditionStats | null;
  selectedLanguage: string;
  savedCount: number;
  activeTopics: WatchlistTopic[];
  deliveryWindow: DeliveryWindow;
  user: User | null;
  authReady: boolean;
  authError: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onToggleTopic: (topic: WatchlistTopic) => void;
  onSelectDeliveryWindow: (window: DeliveryWindow) => void;
  onOpenArticle: (id: string) => void;
  onOpenRecord: (record: IndianNewsRecord) => void;
  onOpenFullEdition: () => void;
  onOpenSaved: () => void;
}

interface BriefingRowItem {
  key: string;
  title: string;
  deck: string;
  category: WatchlistTopic;
  categoryLabel: string;
  sourceLabel: string;
  timeLabel: string;
  isDiverging: boolean;
  open: () => void;
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .slice(0, 64);
}

function normalizeUrlKey(rawUrl: string | undefined): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function formatIstShort(iso: string | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ts));
}

export const BriefingDashboard: React.FC<BriefingDashboardProps> = ({
  dispatches,
  records,
  editionStats,
  selectedLanguage,
  savedCount,
  activeTopics,
  deliveryWindow,
  user,
  authReady,
  authError,
  onSignIn,
  onSignOut,
  onToggleTopic,
  onSelectDeliveryWindow,
  onOpenArticle,
  onOpenRecord,
  onOpenFullEdition,
  onOpenSaved,
}) => {
  const [aiDigest, setAiDigest] = useState<{ lede: string; bullets: string[] } | null>(null);
  const [digestLoading, setDigestLoading] = useState(false);
  const [digestError, setDigestError] = useState<string | null>(null);

  const matchedBriefingItems = useMemo<BriefingRowItem[]>(() => {
    const activeSet = new Set<WatchlistTopic>(activeTopics);
    if (activeSet.size === 0) return [];

    const seenTitles = new Set<string>();
    const seenUrls = new Set<string>();
    const seenIds = new Set<string>();
    const items: BriefingRowItem[] = [];

    const tryAdd = (
      id: string,
      title: string,
      url: string | undefined,
      row: Omit<BriefingRowItem, 'key'>
    ) => {
      const cleanTitle = title.trim();
      if (!cleanTitle || seenIds.has(id)) return;
      const tKey = normalizeTitleKey(cleanTitle);
      const uKey = normalizeUrlKey(url);
      if ((tKey && seenTitles.has(tKey)) || (uKey && seenUrls.has(uKey))) return;

      seenIds.add(id);
      if (tKey) seenTitles.add(tKey);
      if (uKey) seenUrls.add(uKey);
      items.push({ key: id, ...row });
    };

    for (const d of dispatches) {
      if (!activeSet.has(d.category)) continue;
      if (d.id.startsWith('rec-')) continue;
      const uniquePapers = Array.from(
        new Set(
          [
            ...(d.publishers || []),
            ...((d.attributions || []).map((a) => a.publisher).filter(Boolean)),
          ].filter(Boolean)
        )
      );
      const sourceLabel =
        uniquePapers.length >= 2
          ? `${uniquePapers.length} Newspapers`
          : uniquePapers[0] || 'Indian Press';
      tryAdd(d.id, d.title, d.attributions?.[0]?.url, {
        title: d.title,
        deck: d.deck,
        category: d.category,
        categoryLabel: d.categoryLabel,
        sourceLabel,
        timeLabel: d.updatedAgo || 'Live',
        isDiverging: d.consensusType === 'diverging' && uniquePapers.length >= 2,
        open: () => onOpenArticle(d.id),
      });
    }

    for (const rec of records) {
      if (items.length >= 24) break;
      if (!activeSet.has(rec.category)) continue;
      tryAdd(rec.id, rec.title, rec.link, {
        title: rec.title,
        deck: rec.snippet,
        category: rec.category,
        categoryLabel: rec.categoryLabel,
        sourceLabel: rec.newspaper,
        timeLabel: rec.timeAgo || 'Live',
        isDiverging: false,
        open: () => onOpenRecord(rec),
      });
    }

    return items;
  }, [dispatches, records, activeTopics, onOpenArticle, onOpenRecord]);

  const matchedNewspapersCount = useMemo(
    () => new Set(matchedBriefingItems.map((item) => item.sourceLabel)).size,
    [matchedBriefingItems]
  );

  const totalIndianRecords = editionStats?.totalRecords ?? 0;
  const activeNewspapersCount = editionStats?.newspapers.length ?? 0;

  const { prefetchListen, voicePreset } = useListenLoud();
  const topBriefTexts = useMemo(
    () => matchedBriefingItems.slice(0, 3).map((item) => `${item.title}. ${item.deck}`),
    [matchedBriefingItems]
  );

  useEffect(() => {
    if (topBriefTexts.length === 0) return;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    topBriefTexts.forEach((txt, idx) => {
      const t = setTimeout(() => {
        prefetchListen(txt, selectedLanguage);
      }, idx === 0 ? 120 : idx * 350);
      timers.push(t);
    });
    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [topBriefTexts, selectedLanguage, voicePreset, prefetchListen]);

  const handleGenerateBriefing = async () => {
    if (matchedBriefingItems.length === 0 || digestLoading) return;
    setDigestLoading(true);
    setDigestError(null);
    try {
      const data = await safeFetchJson<{ lede: string; bullets: string[] }>('/api/briefing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lang: selectedLanguage,
          topics: activeTopics.map(
            (t) => INDIAN_WATCHLIST_TOPICS.find((opt) => opt.id === t)?.label || t
          ),
          windowLabel: deliveryWindow,
          dispatches: matchedBriefingItems.slice(0, 8).map((item) => ({
            categoryLabel: item.categoryLabel,
            publisher: item.sourceLabel,
            title: item.title,
            deck: item.deck,
          })),
        }),
      });
      setAiDigest(data);
    } catch (err) {
      setDigestError(
        formatFriendlyError(err, 'Unable to generate executive digest right now. Please try again.')
      );
    } finally {
      setDigestLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-gutter-xl">
      {/* Dashboard Masthead */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
            Indian Press Intelligence · {editionStats?.editionDateLabel || 'IST Edition'}
          </span>
          <h1 className="font-display text-display-lg-mobile lg:text-display-lg text-light-on-surface dark:text-dark-on-surface text-balance">
            Personal Briefing Dashboard
          </h1>
        </div>
        <button
          type="button"
          onClick={onOpenFullEdition}
          className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm bg-transparent text-light-primary dark:text-dark-primary border border-light-primary dark:border-dark-primary rounded-sm font-label text-label-lg uppercase tracking-wider transition-colors duration-state-change hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low cursor-pointer whitespace-nowrap self-start md:self-auto"
        >
          Open Full Edition
        </button>
      </div>

      {/* Real Computed Metrics */}
      <section
        aria-label="Live Indian Edition Metrics"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-gutter-md items-stretch"
      >
        <article className="bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-sm h-full">
          <span className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Matched Live Stories
          </span>
          <p className="font-headline text-headline-lg text-light-primary dark:text-dark-primary tabular-nums">
            {matchedBriefingItems.length}
          </p>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {activeTopics.length > 0
              ? `Across ${activeTopics.length} ${activeTopics.length === 1 ? 'topic' : 'topics'} · ${matchedNewspapersCount} sources`
              : 'Select watchlist topics below'}
          </span>
        </article>

        <article className="bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-sm h-full">
          <span className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Indian Records Indexed
          </span>
          <p className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface tabular-nums">
            {totalIndianRecords}
          </p>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {activeNewspapersCount > 0
              ? `Live across ${activeNewspapersCount} Indian newspapers`
              : 'Connecting to Indian RSS feeds'}
          </span>
        </article>

        <button
          type="button"
          onClick={onOpenSaved}
          className="text-left bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-sm h-full hover:border-light-primary dark:hover:border-dark-primary transition-colors duration-state-change cursor-pointer"
        >
          <span className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Saved Dispatches
          </span>
          <p className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface tabular-nums">
            {savedCount}
          </p>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Synced reading archive
          </span>
        </button>

        <article className="bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-sm h-full">
          <span className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Live Auto-Update (IST)
          </span>
          <p className="font-headline text-headline-md text-light-secondary dark:text-dark-secondary tabular-nums">
            {editionStats ? formatIstShort(editionStats.nextAutoUpdateAt) : 'Syncing...'}
          </p>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {editionStats
              ? `Last synced ${formatIstShort(editionStats.lastUpdatedAt)} (every 15m)`
              : 'Automatic live update schedule'}
          </span>
        </article>
      </section>

      {/* Interactive Topic Watchlist & Continue with Google Sync */}
      <section
        aria-label="Briefing Personalization"
        className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-lg"
      >
        <div className="lg:col-span-6 flex flex-col gap-gutter-md">
          <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
            Active Topic Watchlist
          </h2>
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Toggle Indian press sections below to filter your daily Morning &amp; Evening Briefing.
          </p>
          <div className="flex flex-wrap gap-gutter-sm">
            {INDIAN_WATCHLIST_TOPICS.map((topic) => {
              const isActive = activeTopics.includes(topic.id);
              return (
                <button
                  key={topic.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onToggleTopic(topic.id)}
                  className={`px-gutter-md py-gutter-xs rounded-sm border font-label text-label-md uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'border-light-primary dark:border-dark-primary bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                      : 'border-light-outline-variant dark:border-dark-outline-variant bg-transparent text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
                  }`}
                >
                  {topic.label}
                </button>
              );
            })}
          </div>

          <div className="pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant flex flex-col gap-gutter-sm">
            <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
              Briefing Window
            </span>
            <div className="flex flex-wrap gap-gutter-sm">
              {(['07:00 Morning Brief', '18:00 Evening Wrap'] as DeliveryWindow[]).map((win) => {
                const active = deliveryWindow === win;
                return (
                  <button
                    key={win}
                    type="button"
                    onClick={() => onSelectDeliveryWindow(win)}
                    className={`px-gutter-md py-gutter-xs rounded-sm border font-label text-label-md uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-light-primary dark:border-dark-primary bg-light-surface-container dark:bg-dark-surface-container text-light-primary dark:text-dark-primary'
                        : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high'
                    }`}
                  >
                    {win}
                  </button>
                );
              })}
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Currently set to {deliveryWindow} with 3-point neutral takeaways.
            </p>
            <button
              type="button"
              disabled={digestLoading || matchedBriefingItems.length === 0}
              onClick={handleGenerateBriefing}
              className="self-start px-gutter-md py-gutter-xs bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary rounded-sm font-label text-label-md uppercase tracking-wider disabled:opacity-50 hover:bg-light-primary-container dark:hover:bg-dark-primary-container transition-colors duration-state-change cursor-pointer whitespace-nowrap"
            >
              {digestLoading ? 'Composing Digest...' : 'Generate Executive Digest'}
            </button>
          </div>
        </div>

        {/* Continue with Google Cloud Sync */}
        <div className="lg:col-span-6 bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-md">
          <div className="flex flex-col gap-gutter-sm">
            <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
              Reader Account &amp; Cloud Sync
            </span>
            <h2 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
              {user ? user.displayName || user.email : 'Sign in with your Google Account'}
            </h2>
            <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
              {user
                ? `Signed in as ${user.email}. Your saved dispatches, topic watchlist, and ${deliveryWindow} setting sync automatically.`
                : 'Continue with Google to keep your saved newspaper articles, custom summaries, and topic watchlist synced across devices.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-sm pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant">
            {!authReady ? (
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Checking Google session...
              </span>
            ) : user ? (
              <button
                type="button"
                onClick={onSignOut}
                className="px-gutter-md py-gutter-xs border border-light-secondary dark:border-dark-secondary text-light-secondary dark:text-dark-secondary rounded-sm font-label text-label-md uppercase hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-state-change cursor-pointer whitespace-nowrap"
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary rounded-sm font-label text-label-lg uppercase tracking-wider hover:bg-light-primary-container dark:hover:bg-dark-primary-container transition-colors duration-state-change cursor-pointer whitespace-nowrap"
              >
                Continue with Google
              </button>
            )}
          </div>

          {authError && (
            <p role="alert" className="font-body text-body-sm text-light-secondary dark:text-dark-secondary">
              {authError}
            </p>
          )}
        </div>
      </section>

      {/* AI Executive Digest Output */}
      {digestError && (
        <div
          role="alert"
          className="border border-light-secondary dark:border-dark-secondary bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md rounded-sm font-body text-body-md text-light-secondary dark:text-dark-secondary"
        >
          {digestError}
        </div>
      )}

      {aiDigest && (
        <section className="border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low rounded-sm p-gutter-lg flex flex-col gap-gutter-sm">
          <div className="flex items-center justify-between gap-gutter-sm">
            <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
              Synthesized {deliveryWindow}
            </span>
            <div className="flex items-center gap-gutter-sm">
              <ListenLoudButton
                postId={`digest-${deliveryWindow}`}
                text={`${aiDigest.lede} ${aiDigest.bullets.join('. ')}`}
                lang={selectedLanguage}
                compact
              />
              <button
                type="button"
                onClick={() => setAiDigest(null)}
                className="font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
          {aiDigest.lede && (
            <p className="font-body text-body-lg text-light-on-surface dark:text-dark-on-surface text-pretty">
              {aiDigest.lede}
            </p>
          )}
          <ul className="list-disc pl-gutter-lg font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant flex flex-col gap-gutter-xs">
            {aiDigest.bullets.map((bullet, idx) => (
              <li key={idx}>{bullet}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Personalized Briefing Feed */}
      <section
        aria-label="Your Morning Briefing"
        className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-lg flex flex-col gap-gutter-md"
      >
        <div className="flex items-baseline justify-between gap-gutter-sm">
          <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
            Your Personalized Briefing
          </h2>
          <span className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {matchedBriefingItems.length}{' '}
            {matchedBriefingItems.length === 1 ? 'unique story' : 'unique stories'} matched
          </span>
        </div>

        {matchedBriefingItems.length === 0 ? (
          <div className="border-t border-b border-light-outline-variant dark:border-dark-outline-variant py-gutter-lg">
            <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Select at least one topic in your watchlist above to populate your personalized briefing.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant border-t border-b border-light-outline-variant dark:border-dark-outline-variant">
            {matchedBriefingItems.map((item) => (
              <div
                key={item.key}
                className="py-gutter-md flex flex-col md:flex-row md:items-center justify-between gap-gutter-sm hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low px-gutter-sm transition-colors duration-state-change"
              >
                <button
                  type="button"
                  onClick={item.open}
                  className="flex-1 text-left flex flex-col gap-gutter-xs cursor-pointer"
                >
                  <span
                    className={`font-label text-label-md uppercase tabular-nums ${
                      item.isDiverging
                        ? 'text-light-secondary dark:text-dark-secondary'
                        : 'text-light-primary dark:text-dark-primary'
                    }`}
                  >
                    {item.categoryLabel} · {item.sourceLabel} · {item.timeLabel}
                  </span>
                  <h3 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface hover:underline">
                    {item.title}
                  </h3>
                </button>
                <div className="flex items-center gap-gutter-sm shrink-0">
                  <ListenLoudButton
                    postId={`brief-${item.key}`}
                    text={`${item.title}. ${item.deck}`}
                    lang={selectedLanguage}
                    compact
                  />
                  <button
                    type="button"
                    onClick={item.open}
                    className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary hover:underline cursor-pointer whitespace-nowrap"
                  >
                    {item.isDiverging ? 'Compare Claims →' : 'Read Story →'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
