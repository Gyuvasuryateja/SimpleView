import React, { useEffect, useState } from 'react';
import {
  ArticleDispatch,
  CategoryId,
  EditionStats,
  IndianLanguageId,
  IndianNewsRecord,
  VerificationFilter,
} from '../types/news';
import { INDIAN_LANGUAGE_OPTIONS } from '../data/editionData';
import { formatFriendlyError, safeFetchJson } from '../utils/safeFetch';
import { ListenLoudButton, useListenLoud } from '../utils/listenLoud';
import { NewsPhoto } from './NewsPhoto';

export interface LiveFeedStatus {
  loading: boolean;
  error: string | null;
}

interface AskSource {
  newspaper: string;
  title: string;
  timeAgo: string;
  link: string;
}

interface HomepageFeedProps {
  dispatches: ArticleDispatch[];
  records: IndianNewsRecord[];
  editionStats: EditionStats | null;
  selectedLanguage: IndianLanguageId;
  savedIds: string[];
  activeCategory: CategoryId;
  activeVerification: VerificationFilter;
  searchQuery: string;
  breakingHeadline: string;
  liveStatus: LiveFeedStatus;
  isSavedView?: boolean;
  isSynthesizing: boolean;
  synthesisError: string | null;
  onSelectLanguage: (lang: IndianLanguageId) => void;
  onSearchChange: (q: string) => void;
  onResetFilters: () => void;
  onRefreshLive: () => void;
  onOpenArticle: (id: string) => void;
  onOpenRecord: (record: IndianNewsRecord) => void;
  onToggleSave: (id: string) => void;
  onSynthesizeTopic: (topic: string) => Promise<void>;
  onOpenBriefing: () => void;
}

function formatIstClock(iso: string | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ts)) + ' IST'
  );
}

function formatRelativeAge(iso: string | undefined, nowMs: number): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  return `${diffHrs}h ago`;
}

function formatCountdown(iso: string | undefined, nowMs: number): string {
  if (!iso) return '';
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return '';
  const remSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  if (remSec === 0) return 'Refreshing now...';
  const mins = Math.floor(remSec / 60);
  const secs = remSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function formatLiveIstClock(nowMs: number): string {
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(new Date(nowMs)) + ' IST'
  );
}



export const HomepageFeed: React.FC<HomepageFeedProps> = ({
  dispatches,
  records,
  editionStats,
  selectedLanguage,
  savedIds,
  activeCategory,
  activeVerification,
  searchQuery,
  breakingHeadline,
  liveStatus,
  isSavedView = false,
  isSynthesizing,
  synthesisError,
  onSelectLanguage,
  onSearchChange,
  onResetFilters,
  onRefreshLive,
  onOpenArticle,
  onOpenRecord,
  onToggleSave,
  onSynthesizeTopic,
  onOpenBriefing,
}) => {
  const [showHeroBrief, setShowHeroBrief] = useState(false);
  const [selectedNewspaper, setSelectedNewspaper] = useState<string>('all');
  const [visibleRecordLimit, setVisibleRecordLimit] = useState<number>(30);

  // Genuine Common-Answer Q&A State
  const [askInput, setAskInput] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askResult, setAskResult] = useState<{
    question: string;
    answer: string;
    sources: AskSource[];
  } | null>(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const ticker = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, []);

  useEffect(() => {
    setSelectedNewspaper('all');
    setVisibleRecordLimit(30);
    setAskResult(null);
    setAskError(null);
  }, [selectedLanguage]);

  useEffect(() => {
    setVisibleRecordLimit(30);
  }, [activeCategory, selectedNewspaper, searchQuery]);

  const { prefetchListen, voicePreset } = useListenLoud();

  const activeLangOption =
    INDIAN_LANGUAGE_OPTIONS.find((l) => l.id === selectedLanguage) || INDIAN_LANGUAGE_OPTIONS[0];

  const leadStory = dispatches.find((d) => d.isLead) ?? dispatches[0];
  const trendingStories = dispatches
    .filter((d) => d.id !== leadStory?.id && typeof d.trendingOrder === 'number')
    .sort((a, b) => (a.trendingOrder ?? 99) - (b.trendingOrder ?? 99));
  const trendingIds = new Set(trendingStories.map((s) => s.id));
  const divergingStories = dispatches
    .filter(
      (d) =>
        d.id !== leadStory?.id &&
        !trendingIds.has(d.id) &&
        typeof d.divergingOrder === 'number'
    )
    .sort((a, b) => (a.divergingOrder ?? 99) - (b.divergingOrder ?? 99));
  const breakingStory = dispatches.find((d) => d.isBreaking) ?? leadStory;

  const extraPerspectives =
    divergingStories.length > 0
      ? divergingStories
      : dispatches
          .filter((d) => d.id !== leadStory?.id && !trendingIds.has(d.id))
          .slice(0, 2);

  const upperSpreadIds = new Set<string>([
    ...(leadStory ? [leadStory.id] : []),
    ...trendingStories.map((s) => s.id),
    ...extraPerspectives.map((s) => s.id),
  ]);

  const trendingImage =
    trendingStories.find((s) => Boolean(s.image))?.image ||
    records.find((r) => Boolean(r.imageUrl))?.imageUrl;
  const divergingImage =
    extraPerspectives.find((s) => Boolean(s.image))?.image ||
    records.find((r) => Boolean(r.imageUrl) && r.imageUrl !== trendingImage)?.imageUrl;

  const isFiltered =
    isSavedView ||
    activeCategory !== 'all' ||
    activeVerification !== 'all' ||
    searchQuery.trim().length > 0 ||
    selectedNewspaper !== 'all';

  const seenFeedTitles = new Set<string>();
  const feedPool = (isFiltered
    ? dispatches
    : dispatches.filter(
        (d) =>
          (d.inMainFeed || d.id.startsWith('custom-')) && !upperSpreadIds.has(d.id)
      )
  ).filter((d) => {
    const key = d.title.toLowerCase().trim();
    if (seenFeedTitles.has(key)) return false;
    seenFeedTitles.add(key);
    return true;
  });

  const qLower = searchQuery.trim().toLowerCase();

  const visibleFeedStories = feedPool.filter((story) => {
    if (isSavedView && !savedIds.includes(story.id)) return false;
    const catMatch = activeCategory === 'all' || story.category === activeCategory;
    const verMatch = activeVerification === 'all' || story.consensusType === activeVerification;
    const paperMatch =
      selectedNewspaper === 'all' ||
      story.publishers.some((p) => p.toLowerCase() === selectedNewspaper.toLowerCase());
    const searchMatch =
      !qLower ||
      story.title.toLowerCase().includes(qLower) ||
      story.deck.toLowerCase().includes(qLower) ||
      story.categoryLabel.toLowerCase().includes(qLower) ||
      story.keywords.toLowerCase().includes(qLower) ||
      story.publishers.some((p) => p.toLowerCase().includes(qLower));
    return catMatch && verMatch && paperMatch && searchMatch;
  });

  const topTickerRecords = records.slice(0, 4);
  const topTickerIds = new Set(topTickerRecords.map((r) => r.id));

  const visibleRecords = records.filter((rec) => {
    if (!isFiltered && topTickerIds.has(rec.id)) return false;
    const catMatch = activeCategory === 'all' || rec.category === activeCategory;
    const paperMatch = selectedNewspaper === 'all' || rec.newspaper === selectedNewspaper;
    const searchMatch =
      !qLower ||
      rec.title.toLowerCase().includes(qLower) ||
      rec.snippet.toLowerCase().includes(qLower) ||
      rec.newspaper.toLowerCase().includes(qLower) ||
      rec.categoryLabel.toLowerCase().includes(qLower);
    return catMatch && paperMatch && searchMatch;
  });

  // Live headline-driven quick prompts derived strictly from today's real records (no static sample text)
  const livePrompts: string[] = [];
  const usedPromptCats = new Set<string>();
  for (const rec of records) {
    if (!usedPromptCats.has(rec.category)) {
      usedPromptCats.add(rec.category);
      livePrompts.push(`What do ${rec.newspaper} and others report on "${rec.title.slice(0, 56)}${rec.title.length > 56 ? '...' : ''}"?`);
    }
    if (livePrompts.length >= 3) break;
  }

  const availablePapers = editionStats?.newspapers || [];
  const newspaperCounts = editionStats?.newspaperCounts || {};

  const leadListenText = leadStory ? `${leadStory.title}. ${leadStory.deck}` : '';
  const trendOneListenText = trendingStories[0] ? `${trendingStories[0].title}. ${trendingStories[0].deck}` : '';
  const trendTwoListenText = trendingStories[1] ? `${trendingStories[1].title}. ${trendingStories[1].deck}` : '';

  useEffect(() => {
    if (isSavedView) return;
    const queue = [leadListenText, trendOneListenText, trendTwoListenText].filter(Boolean);
    if (queue.length === 0) return;

    const timers: Array<ReturnType<typeof setTimeout>> = [];
    queue.forEach((txt, idx) => {
      const t = setTimeout(() => {
        prefetchListen(txt, selectedLanguage);
      }, idx === 0 ? 120 : idx * 380);
      timers.push(t);
    });

    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [
    isSavedView,
    leadListenText,
    trendOneListenText,
    trendTwoListenText,
    selectedLanguage,
    voicePreset,
    prefetchListen,
  ]);

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (q && visibleFeedStories.length === 0 && visibleRecords.length === 0) {
      await onSynthesizeTopic(q);
    }
  };

  const submitAskNews = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || askLoading) return;
    setAskLoading(true);
    setAskError(null);
    try {
      const data = await safeFetchJson<{
        answer: string;
        sources?: AskSource[];
      }>('/api/ask-news', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmed, lang: selectedLanguage }),
      });
      setAskResult({
        question: trimmed,
        answer: data.answer,
        sources: Array.isArray(data.sources) ? data.sources : [],
      });
    } catch (err) {
      setAskError(formatFriendlyError(err, 'Unable to reach the news desk right now. Please try again.'));
    } finally {
      setAskLoading(false);
    }
  };

  const leadSaved = leadStory ? savedIds.includes(leadStory.id) : false;

  return (
    <div className="flex flex-col gap-gutter-xl">
      {/* Top Utility Bar: Live Indian Press Wire + Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
        <button
          type="button"
          onClick={() => breakingStory && onOpenArticle(breakingStory.id)}
          className="flex items-center gap-gutter-sm min-w-0 text-left group cursor-pointer"
        >
          <span className="font-label text-label-md uppercase text-light-secondary dark:text-dark-secondary shrink-0">
            Latest Wire ·
          </span>
          <p className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface truncate group-hover:underline">
            {breakingHeadline || `Loading ${activeLangOption.name} newspapers...`}
          </p>
        </button>

        <form
          role="search"
          onSubmit={handleSearchSubmit}
          className="flex items-center border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low rounded-sm px-gutter-md py-gutter-xs w-full md:w-80 focus-within:border-light-primary dark:focus-within:border-dark-primary transition-colors duration-state-change"
        >
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Search Indian newspaper headlines, topics, or papers"
            placeholder="Search news or newspaper..."
            className="w-full bg-transparent border-0 p-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:ring-0 focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Submit search"
            className="ml-gutter-sm text-light-primary dark:text-dark-primary hover:opacity-80 cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              search
            </span>
          </button>
        </form>
      </div>

      {/* Prominent Indian Language Selector + Clear 24-Hour Update Bar */}
      {!isSavedView && (
        <section
          aria-label="Newspaper Language and 24-Hour Edition Status"
          className="flex flex-col gap-gutter-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md rounded-sm"
        >
          {/* Language Buttons */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-sm">
            <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary shrink-0">
              Select Language:
            </span>
            <div className="flex flex-wrap gap-gutter-xs" role="group" aria-label="Choose newspaper language">
              {INDIAN_LANGUAGE_OPTIONS.map((langOpt) => {
                const active = selectedLanguage === langOpt.id;
                return (
                  <button
                    key={langOpt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectLanguage(langOpt.id)}
                    className={`px-gutter-sm py-1 rounded-sm border font-body text-body-sm transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-light-primary dark:border-dark-primary bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-medium'
                        : 'border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
                    }`}
                  >
                    {langOpt.nativeName}
                    {langOpt.id !== 'en' ? ` · ${langOpt.name}` : ''}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Clear Live Time-to-Time Update & Real Newspaper Stats */}
          <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
            <div className="flex flex-wrap items-center gap-x-gutter-md gap-y-1 font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              <span className="text-light-on-surface dark:text-dark-on-surface">
                {activeLangOption.nativeName} ({activeLangOption.name})
              </span>
              <span>
                {editionStats
                  ? `${editionStats.totalRecords} Real Articles · ${editionStats.newspapers.length} Newspapers · ${editionStats.succeededFeeds}/${editionStats.totalFeeds} Live Feeds`
                  : `Fetching live ${activeLangOption.name} newspapers...`}
              </span>
              <span>Live Time: {formatLiveIstClock(nowMs)}</span>
              {editionStats && (
                <span>
                  Last Updated: {formatIstClock(editionStats.lastUpdatedAt)} (
                  {formatRelativeAge(editionStats.lastUpdatedAt, nowMs)}) · Next Auto-Update in{' '}
                  {formatCountdown(editionStats.nextAutoUpdateAt, nowMs)}
                </span>
              )}
              {liveStatus.loading && editionStats && (
                <span className="text-light-primary dark:text-dark-primary">
                  Syncing latest headlines...
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={liveStatus.loading}
              onClick={onRefreshLive}
              className="inline-flex items-center gap-gutter-xs px-gutter-sm py-1 border border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary rounded-sm font-label text-label-sm uppercase hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                refresh
              </span>
              <span>{liveStatus.loading ? 'Updating...' : 'Update Now'}</span>
            </button>
          </div>

          {/* Visible Time-to-Time Latest Arrivals */}
          {records.length > 0 && (
            <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-sm flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm uppercase text-light-primary dark:text-dark-primary">
                Latest Time-to-Time Updates
              </span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-xs">
                {records.slice(0, 4).map((rec) => (
                  <div
                    key={`tick-${rec.id}`}
                    className="flex items-center justify-between gap-gutter-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-gutter-sm py-1.5 rounded-sm"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenRecord(rec)}
                      className="min-w-0 flex-1 text-left font-body text-body-sm text-light-on-surface dark:text-dark-on-surface hover:underline truncate cursor-pointer"
                    >
                      <span className="font-label text-label-sm uppercase text-light-secondary dark:text-dark-secondary mr-1.5 tabular-nums">
                        {rec.timeAgo} · {rec.newspaper}:
                      </span>
                      {rec.title}
                    </button>
                    <ListenLoudButton
                      postId={`tick-${rec.id}`}
                      text={`${rec.newspaper}. ${rec.title}. ${rec.snippet}`}
                      lang={selectedLanguage}
                      compact
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Ask Today's Newspapers — Genuine Common-Sense Reader Desk */}
      {!isSavedView && (
        <section
          aria-label="Ask Today's Newspapers"
          className="border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low rounded-sm p-gutter-lg flex flex-col gap-gutter-md"
        >
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-gutter-xs">
            <div className="flex flex-col gap-0.5">
              <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                Genuine Reader Desk · {activeLangOption.nativeName}
              </span>
              <h2 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                Ask Any Question About Today&apos;s News
              </h2>
            </div>
            <span className="font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Clear, common-sense answers strictly from collected newspapers
            </span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const fallbackLiveQ = livePrompts[0] || '';
              const q = askInput.trim() || fallbackLiveQ;
              if (!q) {
                setAskError('Type your question above about today’s news.');
                return;
              }
              if (!askInput.trim()) setAskInput(q);
              submitAskNews(q);
            }}
            className="flex flex-col sm:flex-row gap-gutter-sm"
          >
            <input
              type="text"
              value={askInput}
              onChange={(e) => setAskInput(e.target.value)}
              aria-label="Ask a question about today's Indian newspapers"
              placeholder={
                records[0]
                  ? `Ask in ${activeLangOption.name} or English about today's headlines...`
                  : `Ask clearly in ${activeLangOption.name} or English...`
              }
              className="flex-1 border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low rounded-sm px-gutter-md py-gutter-xs font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:border-light-primary dark:focus:border-dark-primary focus:outline-none"
            />
            <button
              type="submit"
              disabled={askLoading}
              className="px-gutter-lg py-gutter-xs bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary rounded-sm font-label text-label-md uppercase tracking-wider disabled:opacity-50 hover:bg-light-primary-container dark:hover:bg-dark-primary-container transition-colors duration-state-change cursor-pointer whitespace-nowrap"
            >
              {askLoading ? 'Reading Papers...' : 'Get Genuine Answer'}
            </button>
          </form>

          {livePrompts.length > 0 && (
            <div className="flex flex-wrap gap-gutter-xs">
              {livePrompts.map((promptText) => (
                <button
                  key={promptText}
                  type="button"
                  disabled={askLoading}
                  onClick={() => {
                    setAskInput(promptText);
                    submitAskNews(promptText);
                  }}
                  className="px-gutter-sm py-1 border border-light-outline-variant dark:border-dark-outline-variant rounded-sm font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:border-light-primary dark:hover:border-dark-primary hover:text-light-primary dark:hover:text-dark-primary transition-colors duration-state-change cursor-pointer text-left"
                >
                  {promptText}
                </button>
              ))}
            </div>
          )}

          {askError && (
            <p role="alert" className="font-body text-body-sm text-light-secondary dark:text-dark-secondary">
              {askError}
            </p>
          )}

          {askResult && (
            <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <span className="font-label text-label-sm uppercase text-light-primary dark:text-dark-primary">
                  Verified Answer · Based on Real Newspaper Coverage
                </span>
                <div className="flex items-center gap-gutter-sm">
                  <ListenLoudButton
                    postId={`ask-${askResult.question.slice(0, 24)}`}
                    text={askResult.answer}
                    lang={selectedLanguage}
                    compact
                  />
                  <button
                    type="button"
                    onClick={() => setAskResult(null)}
                    className="font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant hover:underline cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
              <p className="font-body text-body-lg text-light-on-surface dark:text-dark-on-surface text-pretty">
                {askResult.answer}
              </p>
              {askResult.sources.length > 0 && (
                <div className="flex flex-wrap gap-x-gutter-md gap-y-gutter-xs pt-gutter-xs">
                  {askResult.sources.map((src, i) => (
                    <a
                      key={i}
                      href={src.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-label text-label-sm text-light-primary dark:text-dark-primary hover:underline"
                    >
                      {src.newspaper}: {src.title.slice(0, 60)}
                      {src.title.length > 60 ? '...' : ''} →
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {liveStatus.error && (
        <div
          role="alert"
          className="border border-light-secondary dark:border-dark-secondary bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md rounded-sm flex flex-wrap items-center justify-between gap-gutter-sm font-body text-body-md text-light-secondary dark:text-dark-secondary"
        >
          <span>{liveStatus.error}</span>
          <button
            type="button"
            onClick={onRefreshLive}
            className="px-gutter-sm py-1 border border-light-secondary dark:border-dark-secondary rounded-sm font-label text-label-sm uppercase hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer whitespace-nowrap"
          >
            Retry Update
          </button>
        </div>
      )}

      {/* Initial Loading State */}
      {liveStatus.loading && dispatches.length === 0 && records.length === 0 && (
        <section className="border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low rounded-sm p-gutter-xl flex flex-col gap-gutter-sm">
          <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
            Collecting {activeLangOption.nativeName} ({activeLangOption.name}) Edition
          </span>
          <h1 className="font-display text-display-lg-mobile lg:text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Gathering real stories and news photos from {activeLangOption.name} newspapers...
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Populating verified current headlines, full summaries, and photographs.
          </p>
        </section>
      )}

      {/* Saved Dispatches Header Banner */}
      {isSavedView && (
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
          <div className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
              Personal Reading Archive
            </span>
            <h1 className="font-display text-display-lg-mobile lg:text-display-lg text-light-on-surface dark:text-dark-on-surface text-balance">
              Saved Dispatches
            </h1>
          </div>
          <div className="flex items-center gap-gutter-sm">
            <button
              type="button"
              onClick={() => {
                setSelectedNewspaper('all');
                onResetFilters();
              }}
              className="px-gutter-md py-gutter-xs border border-light-outline-variant dark:border-dark-outline-variant rounded-sm font-label text-label-md uppercase text-light-primary dark:text-dark-primary hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low transition-colors duration-state-change cursor-pointer whitespace-nowrap"
            >
              Return to Full Edition
            </button>
          </div>
        </section>
      )}

      {/* Upper Asymmetric Spread */}
      {!isSavedView && !isFiltered && leadStory && (
        <>
          <section
            aria-label="Lead Consensus Story and Trending Wire"
            className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-xl items-start"
          >
            {/* Center Tall Hero Photo (7 cols on xl) */}
            <article className="xl:col-span-7 flex flex-col gap-gutter-md border border-light-outline-variant dark:border-dark-outline-variant p-gutter-lg bg-light-surface-container-lowest dark:bg-dark-surface-container-low rounded-sm">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                  Lead Dispatch · {leadStory.categoryLabel}
                </span>
                <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                  {leadStory.sourceCount} {leadStory.sourceCount === 1 ? 'Report' : 'Reports'} ·{' '}
                  {leadStory.consensusPercent}% Consensus
                </span>
              </div>

              <NewsPhoto
                src={leadStory.image}
                alt={leadStory.imageAlt || leadStory.title}
                sourceName={leadStory.publishers[0] || leadStory.categoryLabel}
                fallbackQuery={leadStory.title}
                fallbackLink={leadStory.attributions?.[0]?.url}
                heightClass="h-80"
              />

              <div className="flex flex-col gap-gutter-sm pt-gutter-xs">
                <h1 className="font-display text-display-lg-mobile lg:text-display-lg text-light-on-surface dark:text-dark-on-surface text-balance">
                  {leadStory.title}
                </h1>
                <p className="font-body text-body-lg text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-prose text-pretty">
                  {leadStory.deck}
                </p>
              </div>

              {/* Source Coverage Spectrum Bar */}
              <div className="flex flex-col gap-gutter-xs pt-gutter-xs">
                <div className="flex items-center justify-between font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                  <span>
                    Desk Balance: {leadStory.spectrum.left}L · {leadStory.spectrum.center}C ·{' '}
                    {leadStory.spectrum.right}R
                  </span>
                  <span>{leadStory.publishers.join(' · ')}</span>
                </div>
                <div className="grid grid-cols-12 h-2 rounded-sm overflow-hidden border border-light-outline-variant dark:border-dark-outline-variant">
                  <div
                    className="col-span-3 bg-light-secondary dark:bg-dark-secondary"
                    title={`Center-Left / Left outlets: ${leadStory.spectrum.left}`}
                  />
                  <div
                    className="col-span-6 bg-light-primary dark:bg-dark-primary"
                    title={`Center outlets: ${leadStory.spectrum.center}`}
                  />
                  <div
                    className="col-span-3 bg-light-tertiary dark:bg-dark-tertiary"
                    title={`Center-Right outlets: ${leadStory.spectrum.right}`}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-gutter-sm pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant">
                <button
                  type="button"
                  onClick={() => onOpenArticle(leadStory.id)}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary border border-light-primary dark:border-dark-primary rounded-sm font-label text-label-lg uppercase tracking-wider transition-colors duration-state-change hover:bg-light-primary-container dark:hover:bg-dark-primary-container cursor-pointer whitespace-nowrap"
                >
                  Read Full Breakdown
                </button>
                <button
                  type="button"
                  onClick={() => setShowHeroBrief((prev) => !prev)}
                  aria-expanded={showHeroBrief}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm bg-transparent text-light-primary dark:text-dark-primary border border-light-primary dark:border-dark-primary rounded-sm font-label text-label-lg uppercase tracking-wider transition-colors duration-state-change hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer whitespace-nowrap"
                >
                  {showHeroBrief ? 'Hide Brief' : 'Quick Takeaways'}
                </button>
                <ListenLoudButton
                  postId={`hero-${leadStory.id}`}
                  text={`${leadStory.title}. ${leadStory.deck}`}
                  lang={selectedLanguage}
                />
                <button
                  type="button"
                  onClick={() => onToggleSave(leadStory.id)}
                  aria-pressed={leadSaved}
                  className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant rounded-sm font-label text-label-lg uppercase tracking-wider transition-colors duration-state-change hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                    {leadSaved ? 'bookmark' : 'bookmark_border'}
                  </span>
                  <span>{leadSaved ? 'Saved' : 'Save'}</span>
                </button>
              </div>

              {showHeroBrief && leadStory.quickTakeaways.length > 0 && (
                <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
                  <p className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                    Key Takeaways
                  </p>
                  <ul className="list-disc pl-gutter-lg font-body text-body-md text-light-on-surface dark:text-dark-on-surface flex flex-col gap-gutter-xs">
                    {leadStory.quickTakeaways.map((point, idx) => (
                      <li key={idx}>{point}</li>
                    ))}
                  </ul>
                </div>
              )}
            </article>

            {/* Right Stacked Photo + List Pairs (5 cols on xl) */}
            <div className="xl:col-span-5 flex flex-col gap-gutter-xl">
              <section className="flex flex-col gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-lg">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-gutter-md items-start">
                  <div className="sm:col-span-5">
                    <NewsPhoto
                      src={trendingImage}
                      alt={trendingStories[0]?.title || 'Trending newspaper wire'}
                      sourceName={trendingStories[0]?.publishers[0] || activeLangOption.name}
                      fallbackQuery={trendingStories[0]?.title}
                      fallbackLink={trendingStories[0]?.attributions?.[0]?.url}
                      heightClass="h-36"
                    />
                  </div>
                  <div className="sm:col-span-7 flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                      Trending Today
                    </span>
                    <ul className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                      {trendingStories.map((story) => (
                        <li key={story.id} className="py-gutter-xs flex flex-col gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenArticle(story.id)}
                            className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface hover:underline block text-left cursor-pointer"
                          >
                            {story.shortTitle || story.title}
                          </button>
                          <div className="flex flex-wrap items-center justify-between gap-gutter-xs">
                            <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                              {story.sourceCount} Reports · {story.consensusPercent}% Consensus
                            </span>
                            <ListenLoudButton
                              postId={`trend-${story.id}`}
                              text={`${story.title}. ${story.deck}`}
                              lang={selectedLanguage}
                              compact
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </section>

              {extraPerspectives.length > 0 && (
                <section className="flex flex-col gap-gutter-md">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-gutter-md items-start">
                    <div className="sm:col-span-5">
                      <NewsPhoto
                        src={divergingImage}
                        alt={extraPerspectives[0]?.title || 'Multi-angle newspaper reporting'}
                        sourceName={extraPerspectives[0]?.publishers[0] || activeLangOption.name}
                        fallbackQuery={extraPerspectives[0]?.title}
                        fallbackLink={extraPerspectives[0]?.attributions?.[0]?.url}
                        heightClass="h-36"
                      />
                    </div>
                    <div className="sm:col-span-7 flex flex-col gap-gutter-xs">
                      <span className="font-label text-label-md uppercase text-light-secondary dark:text-dark-secondary">
                        Multiple Perspectives
                      </span>
                      <ul className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                        {extraPerspectives.map((story) => (
                          <li key={story.id} className="py-gutter-xs flex flex-col gap-1">
                            <button
                              type="button"
                              onClick={() => onOpenArticle(story.id)}
                              className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface hover:underline block text-left cursor-pointer"
                            >
                              {story.shortTitle || story.title}
                            </button>
                            <div className="flex flex-wrap items-center justify-between gap-gutter-xs">
                              <span className="font-label text-label-md text-light-secondary dark:text-dark-secondary tabular-nums">
                                {story.sourceCount} Reports · {story.publishers.slice(0, 2).join(', ')}
                              </span>
                              <ListenLoudButton
                                postId={`div-${story.id}`}
                                text={`${story.title}. ${story.deck}`}
                                lang={selectedLanguage}
                                compact
                              />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </section>
              )}
            </div>
          </section>

          <hr className="border-light-outline-variant dark:border-dark-outline-variant" />
        </>
      )}

      {/* Lower Staggered Editorial Dispatches */}
      <section aria-label="Synthesized Indian Press Dispatches" className="flex flex-col gap-gutter-lg">
        <div className="flex flex-wrap items-baseline justify-between gap-gutter-md">
          <div>
            <h2 className="font-headline text-headline-lg-mobile lg:text-headline-lg text-light-on-surface dark:text-dark-on-surface">
              {isSavedView ? 'Saved Archive' : `Synthesized ${activeLangOption.name} Dispatches`}
            </h2>
            <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              Showing {visibleFeedStories.length} synthesized{' '}
              {visibleFeedStories.length === 1 ? 'dispatch' : 'dispatches'}
              {!isSavedView && editionStats
                ? ` · ${editionStats.succeededFeeds} live feeds`
                : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-gutter-md">
            {searchQuery.trim().length > 1 && !isSavedView && (
              <button
                type="button"
                disabled={isSynthesizing}
                onClick={() => onSynthesizeTopic(searchQuery.trim())}
                className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs border border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary rounded-sm font-label text-label-md uppercase hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low disabled:opacity-50 transition-colors duration-state-change cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  auto_awesome
                </span>
                <span>{isSynthesizing ? 'Synthesizing...' : `Synthesize "${searchQuery.trim()}"`}</span>
              </button>
            )}
            {isFiltered && !isSavedView && (
              <button
                type="button"
                onClick={() => {
                  setSelectedNewspaper('all');
                  onResetFilters();
                }}
                className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>

        {synthesisError && (
          <div
            role="alert"
            className="border border-light-secondary dark:border-dark-secondary bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md rounded-sm font-body text-body-md text-light-secondary dark:text-dark-secondary"
          >
            {synthesisError}
          </div>
        )}

        {visibleFeedStories.length === 0 && !liveStatus.loading ? (
          <div className="border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low rounded-sm p-gutter-xl flex flex-col items-start gap-gutter-md">
            <h3 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
              {isSavedView
                ? 'No saved dispatches yet.'
                : 'No matching synthesized dispatches.'}
            </h3>
            <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-prose">
              {isSavedView
                ? 'Bookmark any story from Today’s Edition or your Personalized Briefing to keep it here.'
                : searchQuery.trim()
                  ? `You can inspect matching newspaper records below or synthesize a combined brief on "${searchQuery.trim()}".`
                  : 'Adjust your category, newspaper, or verification filter to view dispatches.'}
            </p>
            <div className="flex flex-wrap gap-gutter-sm">
              {searchQuery.trim() && !isSavedView && (
                <button
                  type="button"
                  disabled={isSynthesizing}
                  onClick={() => onSynthesizeTopic(searchQuery.trim())}
                  className="px-gutter-lg py-gutter-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary rounded-sm font-label text-label-md uppercase tracking-wider disabled:opacity-50 cursor-pointer"
                >
                  {isSynthesizing ? 'Synthesizing Dispatch...' : `Synthesize "${searchQuery.trim()}"`}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectedNewspaper('all');
                  onResetFilters();
                }}
                className="px-gutter-lg py-gutter-sm border border-light-outline-variant dark:border-dark-outline-variant rounded-sm font-label text-label-md uppercase text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
              >
                Open Full Edition
              </button>
              {isSavedView && (
                <button
                  type="button"
                  onClick={onOpenBriefing}
                  className="px-gutter-lg py-gutter-sm border border-light-primary dark:border-dark-primary rounded-sm font-label text-label-md uppercase text-light-primary dark:text-dark-primary cursor-pointer"
                >
                  Briefing Dashboard
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-xl items-start">
            {visibleFeedStories.map((story, idx) => {
              const isDiverging = story.consensusType === 'diverging';
              const isSaved = savedIds.includes(story.id);
              const useStagger = !isFiltered && story.staggerOffset;
              const imgHeight = idx === 0 ? 'h-52' : 'h-44';

              return (
                <article
                  key={story.id}
                  className={`group bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg transition-colors duration-state-change hover:border-light-outline dark:hover:border-dark-outline ${
                    useStagger ? 'md:mt-gutter-xl' : ''
                  }`}
                >
                  <header className="flex items-center justify-between gap-gutter-sm mb-gutter-md">
                    <span
                      className={`font-label text-label-md uppercase ${
                        isDiverging
                          ? 'text-light-secondary dark:text-dark-secondary'
                          : 'text-light-primary dark:text-dark-primary'
                      }`}
                    >
                      {story.categoryLabel} · {story.sourceCount}{' '}
                      {story.sourceCount === 1 ? 'Report' : 'Reports'}
                    </span>
                    <span
                      className={`font-label text-label-md tabular-nums ${
                        isDiverging
                          ? 'text-light-secondary dark:text-dark-secondary'
                          : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                      }`}
                    >
                      {isDiverging
                        ? `${story.divergencePercent ?? 100 - story.consensusPercent}% Divergence`
                        : `${story.consensusPercent}% Consensus`}
                    </span>
                  </header>

                  <button
                    type="button"
                    onClick={() => onOpenArticle(story.id)}
                    className="block w-full text-left mb-gutter-md cursor-pointer"
                    aria-label={`Open ${story.title}`}
                  >
                    <NewsPhoto
                      src={story.image}
                      alt={story.imageAlt || story.title}
                      sourceName={story.publishers[0] || story.categoryLabel}
                      fallbackQuery={story.title}
                      fallbackLink={story.attributions?.[0]?.url}
                      heightClass={imgHeight}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenArticle(story.id)}
                    className="block w-full text-left cursor-pointer"
                  >
                    <h3 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface group-hover:underline mb-gutter-sm text-balance">
                      {story.title}
                    </h3>
                    <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant mb-gutter-md text-pretty">
                      {story.deck}
                    </p>
                  </button>

                  <footer className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant">
                    <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {story.publishers.join(' · ')}
                    </span>
                    <div className="flex flex-wrap items-center gap-gutter-sm">
                      <ListenLoudButton
                        postId={`disp-${story.id}`}
                        text={`${story.title}. ${story.deck}`}
                        lang={selectedLanguage}
                        compact
                      />
                      <button
                        type="button"
                        onClick={() => onToggleSave(story.id)}
                        aria-pressed={isSaved}
                        aria-label={isSaved ? `Unsave ${story.title}` : `Save ${story.title}`}
                        className="inline-flex items-center gap-1 font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-primary dark:hover:text-dark-primary cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                          {isSaved ? 'bookmark' : 'bookmark_border'}
                        </span>
                        <span>{isSaved ? 'Saved' : 'Save'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenArticle(story.id)}
                        className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Read Synthesis →
                      </button>
                    </div>
                  </footer>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Complete Populated Newspaper Records Ledger */}
      {!isSavedView && records.length > 0 && (
        <section
          aria-label="All Newspaper Records"
          className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-xl flex flex-col gap-gutter-lg"
        >
          <div className="flex flex-col gap-gutter-md">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-gutter-md">
              <div>
                <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                  Collected {activeLangOption.nativeName} ({activeLangOption.name}) Press Wire
                </span>
                <h2 className="font-headline text-headline-lg-mobile lg:text-headline-lg text-light-on-surface dark:text-dark-on-surface">
                  All Newspaper Records
                </h2>
                <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                  Showing {Math.min(visibleRecordLimit, visibleRecords.length)} of {visibleRecords.length}{' '}
                  live newspaper {visibleRecords.length === 1 ? 'record' : 'records'}
                </p>
              </div>
            </div>

            {/* Newspaper Filter Buttons with Exact Live Article Counts */}
            <div className="flex flex-wrap gap-gutter-xs" role="group" aria-label="Filter by newspaper">
              <button
                type="button"
                onClick={() => setSelectedNewspaper('all')}
                className={`px-gutter-sm py-gutter-xs rounded-sm border font-label text-label-sm uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer tabular-nums ${
                  selectedNewspaper === 'all'
                    ? 'border-light-primary dark:border-dark-primary bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                    : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
                }`}
              >
                All Papers ({records.length})
              </button>
              {availablePapers.map((paper) => {
                const active = selectedNewspaper === paper;
                const count = newspaperCounts[paper] ?? records.filter((r) => r.newspaper === paper).length;
                return (
                  <button
                    key={paper}
                    type="button"
                    onClick={() => setSelectedNewspaper(paper)}
                    className={`px-gutter-sm py-gutter-xs rounded-sm border font-label text-label-sm uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer tabular-nums ${
                      active
                        ? 'border-light-primary dark:border-dark-primary bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                        : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
                    }`}
                  >
                    {paper} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {visibleRecords.length === 0 ? (
            <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No records match the current newspaper and category filters.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-gutter-lg items-stretch">
                {visibleRecords.slice(0, visibleRecordLimit).map((rec) => (
                  <article
                    key={rec.id}
                    className="bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-md flex flex-col justify-between gap-gutter-sm hover:border-light-outline dark:hover:border-dark-outline transition-colors duration-state-change"
                  >
                    <div className="flex flex-col gap-gutter-sm">
                      <div className="flex items-center justify-between gap-gutter-xs font-label text-label-sm uppercase">
                        <span className="text-light-primary dark:text-dark-primary truncate">
                          {rec.newspaper} · {rec.categoryLabel}
                        </span>
                        <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums shrink-0">
                          {rec.timeAgo}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onOpenRecord(rec)}
                        className="block w-full text-left cursor-pointer"
                        aria-label={`Inspect ${rec.title}`}
                      >
                        <NewsPhoto
                          src={rec.imageUrl}
                          alt={`${rec.newspaper}: ${rec.title}`}
                          sourceName={rec.newspaper}
                          fallbackQuery={rec.title}
                          fallbackLink={rec.link}
                          heightClass="h-44"
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenRecord(rec)}
                        className="block w-full text-left cursor-pointer"
                      >
                        <h3 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface hover:underline text-balance">
                          {rec.title}
                        </h3>
                      </button>
                      <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty line-clamp-3">
                        {rec.snippet}
                      </p>
                    </div>

                    <footer className="pt-gutter-xs border-t border-light-outline-variant dark:border-dark-outline-variant flex flex-wrap items-center justify-between gap-gutter-xs">
                      <ListenLoudButton
                        postId={`rec-${rec.id}`}
                        text={`${rec.newspaper}. ${rec.title}. ${rec.snippet}`}
                        lang={selectedLanguage}
                        compact
                      />
                      <div className="flex items-center gap-gutter-sm">
                        <button
                          type="button"
                          onClick={() => onOpenRecord(rec)}
                          className="font-label text-label-sm uppercase text-light-primary dark:text-dark-primary hover:underline cursor-pointer whitespace-nowrap"
                        >
                          Read &amp; Verify
                        </button>
                        <a
                          href={rec.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-primary dark:hover:text-dark-primary hover:underline whitespace-nowrap"
                        >
                          Open →
                        </a>
                      </div>
                    </footer>
                  </article>
                ))}
              </div>

              {visibleRecords.length > visibleRecordLimit && (
                <div className="flex flex-wrap items-center justify-center gap-gutter-md pt-gutter-md">
                  <button
                    type="button"
                    onClick={() => setVisibleRecordLimit((prev) => prev + 30)}
                    className="px-gutter-lg py-gutter-sm border border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary rounded-sm font-label text-label-md uppercase hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low transition-colors duration-state-change cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    Load 30 More ({visibleRecords.length - visibleRecordLimit} remaining)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleRecordLimit(visibleRecords.length)}
                    className="px-gutter-lg py-gutter-sm border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface rounded-sm font-label text-label-md uppercase hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low transition-colors duration-state-change cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    Show All {visibleRecords.length} Records
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
};
