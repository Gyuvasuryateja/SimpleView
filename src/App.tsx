import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  AppView,
  ArticleDispatch,
  CategoryId,
  EditionStats,
  IndianLanguageId,
  IndianNewsRecord,
  VerificationFilter,
} from './types/news';
import { INDIAN_LANGUAGE_OPTIONS } from './data/editionData';
import { formatFriendlyError, safeFetchJson } from './utils/safeFetch';
import { ListenLoudProvider } from './utils/listenLoud';
import {
  auth,
  DeliveryWindow,
  fetchSavedDispatches,
  isRealNewsDispatchId,
  loadOrCreateUserProfile,
  removeSavedDispatchFromCloud,
  saveCustomSynthesisToCloud,
  saveDispatchToCloud,
  signInWithGoogle,
  signOutUser,
  updateUserPreferences,
  WatchlistTopic,
} from './firebase';
import { EditorialRail } from './components/EditorialRail';
import { HomepageFeed, LiveFeedStatus } from './components/HomepageFeed';
import { ArticleDetail, DetailTab } from './components/ArticleDetail';
import { BriefingDashboard } from './components/BriefingDashboard';

const DEFAULT_TOPICS: WatchlistTopic[] = ['national', 'economy', 'tech'];
const VALID_LANG_SET = new Set<string>(INDIAN_LANGUAGE_OPTIONS.map((l) => l.id));

function recordToDispatch(record: IndianNewsRecord): ArticleDispatch {
  return {
    id: record.id,
    category: record.category,
    categoryLabel: record.categoryLabel,
    consensusType: 'consensus',
    consensusPercent: 100,
    sourceCount: 1,
    spectrum: {
      left: record.lean === 'left' ? 1 : 0,
      center: record.lean === 'center' ? 1 : 0,
      right: record.lean === 'right' ? 1 : 0,
    },
    updatedAgo: record.timeAgo,
    title: record.title,
    shortTitle: record.title,
    deck: record.snippet,
    image: record.imageUrl,
    imageAlt: `${record.newspaper}: ${record.title}`,
    inMainFeed: false,
    keywords: `${record.title} ${record.newspaper} ${record.categoryLabel}`.toLowerCase(),
    publishers: [record.newspaper],
    quickTakeaways: [`${record.newspaper}: ${record.title}`],
    summaries: {
      quick: `${record.title} (${record.newspaper}).`,
      standard: record.snippet,
      standardSecondary: `Published by ${record.newspaper} (${record.desk}) · ${record.timeAgo}.`,
      deep: `${record.snippet} Primary newspaper record published under ${record.categoryLabel} by ${record.newspaper}.`,
    },
    verifiedFigures: [
      { label: 'Newspaper', value: record.newspaper },
      { label: 'Desk', value: record.desk },
      { label: 'Published', value: record.timeAgo },
    ],
    factMatrix: [
      {
        claim: record.title,
        reportedBy: record.newspaper,
        status: 'Primary Newspaper Record',
      },
    ],
    conflicts: [],
    attributions: [
      {
        desk: record.desk,
        publisher: record.newspaper,
        quote: `"${record.title}"`,
        timeAgo: record.timeAgo,
        url: record.link,
      },
    ],
  };
}

export default function App() {
  const [selectedLanguage, setSelectedLanguage] = useState<IndianLanguageId>(() => {
    try {
      const saved = localStorage.getItem('sv-language');
      if (saved && VALID_LANG_SET.has(saved)) return saved as IndianLanguageId;
    } catch {}
    return 'en';
  });

  const readCachedEdition = (lang: IndianLanguageId) => {
    try {
      const raw = localStorage.getItem(`sv-edition-cache-${lang}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        dispatches: ArticleDispatch[];
        records: IndianNewsRecord[];
        editionStats: EditionStats;
        breakingHeadline: string;
      };
      if (Array.isArray(parsed?.records) && parsed.records.length > 0) {
        return parsed;
      }
    } catch {}
    return null;
  };

  const initialCache = readCachedEdition(selectedLanguage);

  const [dispatches, setDispatches] = useState<ArticleDispatch[]>(() => initialCache?.dispatches || []);
  const [records, setRecords] = useState<IndianNewsRecord[]>(() => initialCache?.records || []);
  const [editionStats, setEditionStats] = useState<EditionStats | null>(() => initialCache?.editionStats || null);
  const [breakingHeadline, setBreakingHeadline] = useState<string>(() => initialCache?.breakingHeadline || '');
  const [liveStatus, setLiveStatus] = useState<LiveFeedStatus>({
    loading: !initialCache,
    error: null,
  });

  const activeLanguageRef = useRef<IndianLanguageId>(selectedLanguage);
  activeLanguageRef.current = selectedLanguage;
  const clientEditionCacheRef = useRef<
    Map<
      IndianLanguageId,
      {
        dispatches: ArticleDispatch[];
        records: IndianNewsRecord[];
        editionStats: EditionStats;
        breakingHeadline: string;
      }
    >
  >(new Map());
  if (initialCache && !clientEditionCacheRef.current.has(selectedLanguage)) {
    clientEditionCacheRef.current.set(selectedLanguage, initialCache);
  }

  const [currentView, setCurrentView] = useState<AppView>('feed');
  const [selectedArticleId, setSelectedArticleId] = useState<string>('');
  const [inspectedRecordDispatch, setInspectedRecordDispatch] = useState<ArticleDispatch | null>(null);
  const [activeDetailTab, setActiveDetailTab] = useState<DetailTab>('summary');

  const [activeCategory, setActiveCategory] = useState<CategoryId>('all');
  const [activeVerification, setActiveVerification] = useState<VerificationFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [synthesisError, setSynthesisError] = useState<string | null>(null);

  // Firebase Auth state
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return document.documentElement.classList.contains('dark');
    } catch {
      return false;
    }
  });

  const [savedIds, setSavedIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('sv-saved-ids');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return Array.from(
            new Set(parsed.map(String).filter((id) => isRealNewsDispatchId(id)))
          );
        }
      }
    } catch {}
    return [];
  });

  const [activeTopics, setActiveTopics] = useState<WatchlistTopic[]>(() => {
    try {
      const raw = localStorage.getItem('sv-watchlist-topics');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((t) =>
            ['national', 'economy', 'climate', 'tech'].includes(String(t))
          ) as WatchlistTopic[];
          if (valid.length > 0) return valid;
        }
      }
    } catch {}
    return DEFAULT_TOPICS;
  });

  const [deliveryWindow, setDeliveryWindow] = useState<DeliveryWindow>('07:00 Morning Brief');

  // Load real Indian newspaper edition for selectedLanguage + periodic live sync
  const loadLiveEdition = useCallback(
    async (forceRefresh = false, langOverride?: IndianLanguageId) => {
      const targetLang = langOverride || selectedLanguage;
      setLiveStatus((prev) => ({ loading: true, error: prev.error ? null : null }));
      try {
        const data = await safeFetchJson<{
          language?: IndianLanguageId;
          languageName?: string;
          languageNativeName?: string;
          fetchedAt: number;
          lastUpdatedAt: string;
          nextAutoUpdateAt: string;
          editionDateIst: string;
          editionDateLabel: string;
          breakingHeadline?: string;
          dispatches?: ArticleDispatch[];
          records?: IndianNewsRecord[];
          sourceStats?: {
            succeededFeeds?: number;
            totalFeeds?: number;
            totalRecords?: number;
            newspapers?: string[];
            newspaperCounts?: Record<string, number>;
            aiSynthesized?: boolean;
          };
        }>(
          `/api/live-edition?lang=${encodeURIComponent(targetLang)}${forceRefresh ? '&refresh=true' : ''}`,
          { timeoutMs: 18000 }
        );

        const fetchedDispatches: ArticleDispatch[] = Array.isArray(data.dispatches)
          ? data.dispatches
          : [];
        const fetchedRecords: IndianNewsRecord[] = Array.isArray(data.records)
          ? data.records
          : [];

        if (activeLanguageRef.current !== targetLang) return;

        const nextStats: EditionStats = {
          language: data.language || targetLang,
          languageName: data.languageName || 'English',
          languageNativeName: data.languageNativeName || 'English',
          fetchedAt: data.fetchedAt,
          lastUpdatedAt: data.lastUpdatedAt,
          nextAutoUpdateAt: data.nextAutoUpdateAt,
          editionDateIst: data.editionDateIst,
          editionDateLabel: data.editionDateLabel,
          succeededFeeds: data.sourceStats?.succeededFeeds || 0,
          totalFeeds: data.sourceStats?.totalFeeds || 0,
          totalRecords: data.sourceStats?.totalRecords || fetchedRecords.length,
          newspapers: Array.isArray(data.sourceStats?.newspapers)
            ? data.sourceStats.newspapers
            : [],
          newspaperCounts: data.sourceStats?.newspaperCounts || {},
          aiSynthesized: Boolean(data.sourceStats?.aiSynthesized),
        };
        const nextHeadline = data.breakingHeadline || '';

        const cacheEntry = {
          dispatches: fetchedDispatches,
          records: fetchedRecords,
          editionStats: nextStats,
          breakingHeadline: nextHeadline,
        };
        clientEditionCacheRef.current.set(targetLang, cacheEntry);
        try {
          localStorage.setItem(`sv-edition-cache-${targetLang}`, JSON.stringify(cacheEntry));
        } catch {}

        setDispatches((prev) => {
          const customOnes = prev.filter((d) => d.id.startsWith('custom-'));
          return [...customOnes, ...fetchedDispatches];
        });
        setRecords(fetchedRecords);

        setSelectedArticleId((prevId) => {
          if (prevId && fetchedDispatches.some((d) => d.id === prevId)) return prevId;
          return fetchedDispatches[0]?.id || '';
        });

        setBreakingHeadline(nextHeadline);
        setEditionStats(nextStats);

        setLiveStatus({ loading: false, error: null });
      } catch (err) {
        if (activeLanguageRef.current !== targetLang) return;
        setLiveStatus({
          loading: false,
          error: formatFriendlyError(err, 'Indian newspaper feeds are temporarily unavailable.'),
        });
      }
    },
    [selectedLanguage]
  );

  useEffect(() => {
    loadLiveEdition(false, selectedLanguage);
    const interval = setInterval(() => {
      loadLiveEdition(false, selectedLanguage);
    }, 5 * 60 * 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        loadLiveEdition(false, selectedLanguage);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadLiveEdition, selectedLanguage]);

  // Trigger an automatic refresh right when nextAutoUpdateAt arrives
  useEffect(() => {
    if (!editionStats?.nextAutoUpdateAt) return;
    const targetMs = Date.parse(editionStats.nextAutoUpdateAt);
    if (Number.isNaN(targetMs)) return;
    const delayMs = Math.max(15000, targetMs - Date.now() + 2000);
    const timer = setTimeout(() => {
      loadLiveEdition(true, selectedLanguage);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [editionStats?.nextAutoUpdateAt, loadLiveEdition, selectedLanguage]);

  const handleSelectLanguage = (lang: IndianLanguageId) => {
    setSelectedLanguage(lang);
    activeLanguageRef.current = lang;
    try {
      localStorage.setItem('sv-language', lang);
    } catch {}
    const cached = clientEditionCacheRef.current.get(lang) || readCachedEdition(lang);
    if (cached) {
      clientEditionCacheRef.current.set(lang, cached);
      setDispatches(cached.dispatches);
      setRecords(cached.records);
      setEditionStats(cached.editionStats);
      setBreakingHeadline(cached.breakingHeadline);
      setSelectedArticleId(cached.dispatches[0]?.id || '');
      setLiveStatus({ loading: true, error: null });
    } else {
      setDispatches([]);
      setRecords([]);
      setEditionStats(null);
      setBreakingHeadline('');
      setLiveStatus({ loading: true, error: null });
    }
    setActiveCategory('all');
    setActiveVerification('all');
    setSearchQuery('');
    setInspectedRecordDispatch(null);
    setCurrentView('feed');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Firebase Auth listener & Cloud Firestore hydration
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          const profile = await loadOrCreateUserProfile(firebaseUser, {
            topics: activeTopics,
            deliveryWindow,
          });
          setActiveTopics(profile.watchlistTopics);
          setDeliveryWindow(profile.deliveryWindow);

          const cloudSaved = await fetchSavedDispatches(firebaseUser.uid);
          setSavedIds(cloudSaved.map((d) => d.id));
          if (cloudSaved.length > 0) {
            setDispatches((prev) => {
              const existingIds = new Set(prev.map((p) => p.id));
              const existingTitles = new Set(
                prev.map((p) =>
                  p.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 64)
                )
              );
              const missing = cloudSaved.filter((s) => {
                const tKey = s.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 64);
                return !existingIds.has(s.id) && (!tKey || !existingTitles.has(tKey));
              });
              return missing.length > 0 ? [...prev, ...missing] : prev;
            });
          }
        } catch (err) {
          setAuthError(formatFriendlyError(err, 'Unable to sync your Google profile right now.'));
        }
      }
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('sv-saved-ids', JSON.stringify(savedIds));
    } catch {}
  }, [savedIds]);

  useEffect(() => {
    try {
      localStorage.setItem('sv-watchlist-topics', JSON.stringify(activeTopics));
    } catch {}
  }, [activeTopics]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(formatFriendlyError(err, 'Google sign-in was cancelled.'));
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    try {
      await signOutUser();
    } catch (err) {
      setAuthError(formatFriendlyError(err, 'Unable to sign out right now.'));
    }
  };

  const handleToggleTheme = () => {
    const nextDark = !isDark;
    setIsDark(nextDark);
    document.documentElement.classList.toggle('dark', nextDark);
    try {
      localStorage.setItem('sv-theme', nextDark ? 'dark' : 'light');
    } catch {}
  };

  const handleSelectCategory = (category: CategoryId) => {
    setActiveCategory(category);
    setCurrentView('feed');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenArticle = (id: string) => {
    setInspectedRecordDispatch(null);
    setSelectedArticleId(id);
    setActiveDetailTab('summary');
    setCurrentView('article');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenRecord = (record: IndianNewsRecord) => {
    const converted = recordToDispatch(record);
    setInspectedRecordDispatch(converted);
    setSelectedArticleId(converted.id);
    setActiveDetailTab('summary');
    setCurrentView('article');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleToggleSave = async (id: string) => {
    const currentlySaved = savedIds.includes(id);
    const nextSaved = currentlySaved
      ? savedIds.filter((item) => item !== id)
      : [...savedIds, id];
    setSavedIds(nextSaved);

    const target =
      dispatches.find((d) => d.id === id) ||
      (inspectedRecordDispatch?.id === id ? inspectedRecordDispatch : undefined);

    if (!currentlySaved && target && !dispatches.some((d) => d.id === target.id)) {
      setDispatches((prev) => [...prev, target]);
    }

    if (authReady && user && user.emailVerified) {
      try {
        if (currentlySaved) {
          await removeSavedDispatchFromCloud(user.uid, id);
        } else if (target) {
          await saveDispatchToCloud(user.uid, target);
        }
      } catch (err) {
        setAuthError(
          formatFriendlyError(err, 'Cloud sync is temporarily unavailable. Saved locally in this browser.')
        );
      }
    }
  };

  const syncPrefsIfSignedIn = async (
    nextTopics: WatchlistTopic[],
    nextWindow: DeliveryWindow
  ) => {
    if (authReady && user && user.emailVerified) {
      try {
        await updateUserPreferences(user.uid, {
          watchlistTopics: nextTopics,
          deliveryWindow: nextWindow,
          digestEmail: user.email || '',
          digestEmailVerified: Boolean(user.emailVerified),
        });
      } catch (err) {
        setAuthError(
          formatFriendlyError(err, 'Unable to save cloud preferences right now. Saved locally.')
        );
      }
    }
  };

  const handleToggleTopic = (topic: WatchlistTopic) => {
    const nextTopics = activeTopics.includes(topic)
      ? activeTopics.filter((t) => t !== topic)
      : [...activeTopics, topic];
    setActiveTopics(nextTopics);
    syncPrefsIfSignedIn(nextTopics, deliveryWindow);
  };

  const handleSelectDeliveryWindow = (win: DeliveryWindow) => {
    setDeliveryWindow(win);
    syncPrefsIfSignedIn(activeTopics, win);
  };

  const handleResetFilters = () => {
    setActiveCategory('all');
    setActiveVerification('all');
    setSearchQuery('');
    setSynthesisError(null);
    setCurrentView('feed');
  };

  const handleJumpToSection = (section: 'summary' | 'facts' | 'conflicts' | 'attribution') => {
    if (section === 'attribution') {
      document.getElementById('source-attribution')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    setActiveDetailTab(section);
    setTimeout(() => {
      document.getElementById('analysis-tabs')?.scrollIntoView({ behavior: 'smooth' });
    }, 20);
  };

  const handleSynthesizeTopic = async (topic: string) => {
    if (!topic.trim() || isSynthesizing) return;
    setIsSynthesizing(true);
    setSynthesisError(null);
    try {
      const data = await safeFetchJson<{ dispatch: ArticleDispatch }>('/api/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, lang: selectedLanguage }),
      });
      const created: ArticleDispatch = data.dispatch;
      setDispatches((prev) => [created, ...prev]);
      setInspectedRecordDispatch(null);
      setSelectedArticleId(created.id);
      setActiveDetailTab('summary');
      setCurrentView('article');
      setSearchQuery('');
      window.scrollTo({ top: 0, behavior: 'smooth' });

      if (authReady && user && user.emailVerified) {
        saveCustomSynthesisToCloud(user.uid, topic, created).catch(() => {});
      }
    } catch (err) {
      setSynthesisError(
        formatFriendlyError(err, 'Unable to prepare a combined summary right now. Please try again.')
      );
    } finally {
      setIsSynthesizing(false);
    }
  };

  const realSavedCount = dispatches.filter((d) => savedIds.includes(d.id)).length;

  const activeArticle =
    inspectedRecordDispatch?.id === selectedArticleId
      ? inspectedRecordDispatch
      : dispatches.find((d) => d.id === selectedArticleId) ?? dispatches[0];

  return (
    <ListenLoudProvider>
      <div className="min-h-screen max-w-[1360px] mx-auto flex flex-col lg:flex-row">
      <EditorialRail
        currentView={currentView}
        activeCategory={
          currentView === 'article' && activeArticle ? activeArticle.category : activeCategory
        }
        activeVerification={activeVerification}
        selectedLanguage={selectedLanguage}
        savedCount={realSavedCount}
        editionDateLabel={editionStats?.editionDateLabel || ''}
        activeNewspapers={editionStats?.newspapers || []}
        isDark={isDark}
        user={user}
        authReady={authReady}
        authError={authError}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onToggleTheme={handleToggleTheme}
        onSelectLanguage={handleSelectLanguage}
        onSelectCategory={handleSelectCategory}
        onSelectVerification={setActiveVerification}
        onNavigateView={(view) => {
          setCurrentView(view);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onJumpToSection={handleJumpToSection}
        articleSourceCount={activeArticle?.sourceCount || 0}
      />

      <main className="flex-1 min-w-0 p-gutter-md lg:p-gutter-xl flex flex-col gap-gutter-xl">
        {(currentView === 'feed' || currentView === 'saved') && (
          <HomepageFeed
            dispatches={dispatches}
            records={records}
            editionStats={editionStats}
            selectedLanguage={selectedLanguage}
            savedIds={savedIds}
            activeCategory={activeCategory}
            activeVerification={activeVerification}
            searchQuery={searchQuery}
            breakingHeadline={breakingHeadline}
            liveStatus={liveStatus}
            isSavedView={currentView === 'saved'}
            isSynthesizing={isSynthesizing}
            synthesisError={synthesisError}
            onSelectLanguage={handleSelectLanguage}
            onSearchChange={setSearchQuery}
            onResetFilters={handleResetFilters}
            onRefreshLive={() => loadLiveEdition(true, selectedLanguage)}
            onOpenArticle={handleOpenArticle}
            onOpenRecord={handleOpenRecord}
            onToggleSave={handleToggleSave}
            onSynthesizeTopic={handleSynthesizeTopic}
            onOpenBriefing={() => setCurrentView('briefing')}
          />
        )}

        {currentView === 'article' && activeArticle && (
          <ArticleDetail
            article={activeArticle}
            selectedLanguage={selectedLanguage}
            isSaved={savedIds.includes(activeArticle.id)}
            activeTab={activeDetailTab}
            onTabChange={setActiveDetailTab}
            onToggleSave={handleToggleSave}
            onBackToFeed={() => {
              setCurrentView('feed');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {currentView === 'briefing' && (
          <BriefingDashboard
            dispatches={dispatches}
            records={records}
            editionStats={editionStats}
            selectedLanguage={selectedLanguage}
            savedCount={realSavedCount}
            activeTopics={activeTopics}
            deliveryWindow={deliveryWindow}
            user={user}
            authReady={authReady}
            authError={authError}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onToggleTopic={handleToggleTopic}
            onSelectDeliveryWindow={handleSelectDeliveryWindow}
            onOpenArticle={handleOpenArticle}
            onOpenRecord={handleOpenRecord}
            onOpenFullEdition={() => {
              setCurrentView('feed');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenSaved={() => {
              setCurrentView('saved');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        <footer className="mt-auto border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-lg pb-gutter-md flex flex-col sm:flex-row items-start sm:items-center justify-between gap-gutter-sm">
          <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            SimpleView · Multi-Language Indian Newspapers
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Real news &amp; photos collected across 9 Indian languages, updated time to time every 15 minutes.
          </p>
        </footer>
      </main>
      </div>
    </ListenLoudProvider>
  );
}
