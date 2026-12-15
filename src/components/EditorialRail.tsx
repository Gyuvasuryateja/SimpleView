import React, { useState } from 'react';
import { User } from 'firebase/auth';
import {
  AppView,
  CategoryId,
  IndianLanguageId,
  VerificationFilter,
} from '../types/news';
import { INDIAN_CATEGORIES, INDIAN_LANGUAGE_OPTIONS } from '../data/editionData';
import {
  useListenLoud,
  VOICE_PRESET_OPTIONS,
  VoicePresetId,
} from '../utils/listenLoud';

const VOICE_TEST_SAMPLES: Record<IndianLanguageId, string> = {
  en: 'SimpleView India News Desk. Clear verified headlines ready to read aloud.',
  hi: 'सिंपलव्यू इंडिया समाचार डेस्क। मुख्य खबरें सुनने के लिए तैयार हैं।',
  te: 'సింపుల్‌వ్యూ ఇండియా వార్తలు. ప్రధాన వార్తలు వినడానికి సిద్ధంగా ఉన్నాయి.',
  ta: 'சிம்பிள்வியூ இந்தியா செய்திகள். முக்கிய செய்திகள் கேட்கத் தயாராக உள்ளன.',
  kn: 'ಸಿಂಪಲ್‌ವ್ಯೂ ಇಂಡಿಯಾ ಸುದ್ದಿ. ಪ್ರಮುಖ ಸುದ್ದಿಗಳು ಕೇಳಲು ಸಿದ್ಧವಾಗಿವೆ.',
  ml: 'സിംപിൾവ്യൂ ഇന്ത്യ വാർത്തകൾ. പ്രധാന വാർത്തകൾ കേൾക്കാൻ തയ്യാറാണ്.',
  mr: 'सिम्पलव्ह्यू इंडिया बातम्या. मुख्य बातम्या ऐकण्यासाठी तयार आहेत.',
  bn: 'সিম্পলভিউ ইন্ডিয়া সংবাদ। প্রধান খবরগুলো শোনার জন্য প্রস্তুত।',
  gu: 'સિમ્પલવ્યૂ ઇન્ડિયા સમાચાર. મુખ્ય સમાચાર સાંભળવા માટે તૈયાર છે.',
};

interface EditorialRailProps {
  currentView: AppView;
  activeCategory: CategoryId;
  activeVerification: VerificationFilter;
  selectedLanguage: IndianLanguageId;
  savedCount: number;
  editionDateLabel: string;
  activeNewspapers: string[];
  isDark: boolean;
  user: User | null;
  authReady: boolean;
  authError: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onToggleTheme: () => void;
  onSelectLanguage: (lang: IndianLanguageId) => void;
  onSelectCategory: (category: CategoryId) => void;
  onSelectVerification: (filter: VerificationFilter) => void;
  onNavigateView: (view: AppView) => void;
  onJumpToSection?: (tab: 'summary' | 'facts' | 'conflicts' | 'attribution') => void;
  articleSourceCount?: number;
}

export const EditorialRail: React.FC<EditorialRailProps> = ({
  currentView,
  activeCategory,
  activeVerification,
  selectedLanguage,
  savedCount,
  editionDateLabel,
  activeNewspapers,
  isDark,
  user,
  authReady,
  authError,
  onSignIn,
  onSignOut,
  onToggleTheme,
  onSelectLanguage,
  onSelectCategory,
  onSelectVerification,
  onNavigateView,
  onJumpToSection,
  articleSourceCount = 0,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const {
    activeId,
    status,
    voicePreset,
    setVoicePreset,
    toggleListen,
  } = useListenLoud();
  const isTestingVoice = activeId === 'rail-voice-preview';
  const isTestingLoading = isTestingVoice && status === 'loading';
  const isTestingPlaying = isTestingVoice && status === 'playing';

  const handleCategoryClick = (cat: CategoryId) => {
    onSelectCategory(cat);
    setMobileMenuOpen(false);
  };

  const handleViewClick = (view: AppView) => {
    onNavigateView(view);
    setMobileMenuOpen(false);
  };

  const railContent = (
    <>
      <div className="flex flex-col gap-gutter-lg">
        {/* Brand Masthead */}
        <div className="border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md flex flex-col gap-gutter-xs">
          <div className="flex items-center justify-between gap-gutter-sm">
            <button
              type="button"
              onClick={() => handleViewClick('feed')}
              className="font-headline text-headline-md text-light-primary dark:text-dark-primary tracking-tight text-left hover:opacity-85 transition-opacity duration-state-change whitespace-nowrap shrink-0 cursor-pointer"
            >
              SimpleView
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center justify-center w-9 h-9 bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant rounded-sm transition-colors duration-state-change ease-state-change hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                {isDark ? 'light_mode' : 'dark_mode'}
              </span>
            </button>
          </div>
          <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {editionDateLabel || 'Indian Press Edition'}
          </p>
          <p className="font-label text-label-sm uppercase text-light-primary dark:text-dark-primary">
            Live Updates Every 15m · 24h Edition
          </p>
        </div>

        {/* Language Selector */}
        <div className="flex flex-col gap-gutter-xs border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
          <label
            htmlFor="rail-language-select"
            className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant"
          >
            Newspaper Language
          </label>
          <select
            id="rail-language-select"
            value={selectedLanguage}
            onChange={(e) => {
              onSelectLanguage(e.target.value as IndianLanguageId);
              setMobileMenuOpen(false);
            }}
            className="w-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface rounded-sm px-gutter-sm py-gutter-xs font-body text-body-md focus:border-light-primary dark:focus:border-dark-primary focus:outline-none cursor-pointer"
          >
            {INDIAN_LANGUAGE_OPTIONS.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.nativeName} ({lang.name})
              </option>
            ))}
          </select>
        </div>

        {/* Audio Voice Picker */}
        <div className="flex flex-col gap-gutter-xs border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
          <div className="flex items-center justify-between gap-gutter-xs">
            <label
              htmlFor="rail-voice-preset"
              className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant"
            >
              Audio Voice
            </label>
            <button
              type="button"
              onClick={() =>
                toggleListen(
                  'rail-voice-preview',
                  VOICE_TEST_SAMPLES[selectedLanguage] || VOICE_TEST_SAMPLES.en,
                  selectedLanguage
                )
              }
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm border font-label text-label-sm uppercase transition-colors duration-state-change cursor-pointer ${
                isTestingVoice
                  ? 'border-light-primary dark:border-dark-primary bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                  : 'border-light-outline-variant dark:border-dark-outline-variant text-light-primary dark:text-dark-primary hover:border-light-primary dark:hover:border-dark-primary'
              }`}
            >
              <span className="material-symbols-outlined text-body-sm" aria-hidden="true">
                {isTestingLoading ? 'hourglass_top' : isTestingPlaying ? 'stop_circle' : 'volume_up'}
              </span>
              <span>{isTestingLoading ? 'Wait...' : isTestingPlaying ? 'Stop' : 'Test'}</span>
            </button>
          </div>
          <select
            id="rail-voice-preset"
            value={voicePreset}
            onChange={(e) => setVoicePreset(e.target.value as VoicePresetId)}
            className="w-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface rounded-sm px-gutter-sm py-gutter-xs font-body text-body-sm focus:border-light-primary dark:focus:border-dark-primary focus:outline-none cursor-pointer"
          >
            {VOICE_PRESET_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Category Navigation */}
        <nav aria-label="News categories" className="flex flex-col gap-gutter-xs">
          <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant mb-gutter-xs">
            Sections
          </p>
          {INDIAN_CATEGORIES.map((cat) => {
            const isActive =
              (currentView === 'feed' && activeCategory === cat.id) ||
              (currentView === 'article' && activeCategory === cat.id);
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => handleCategoryClick(cat.id)}
                className={`text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-light-surface-container dark:bg-dark-surface-container text-light-primary dark:text-dark-primary font-medium'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
                }`}
              >
                {cat.label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => handleViewClick('briefing')}
            className={`mt-gutter-sm flex items-center justify-between px-gutter-sm py-gutter-xs rounded-sm border font-label text-label-md uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
              currentView === 'briefing'
                ? 'border-light-primary dark:border-dark-primary bg-light-surface-container dark:bg-dark-surface-container text-light-primary dark:text-dark-primary'
                : 'border-light-outline-variant dark:border-dark-outline-variant text-light-primary dark:text-dark-primary hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
            }`}
          >
            <span>Briefing Dashboard</span>
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              dashboard
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleViewClick('saved')}
            className={`flex items-center justify-between px-gutter-sm py-gutter-xs rounded-sm font-label text-label-md uppercase tabular-nums transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
              currentView === 'saved'
                ? 'bg-light-surface-container dark:bg-dark-surface-container text-light-primary dark:text-dark-primary'
                : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
            }`}
          >
            <span>Saved Dispatches</span>
            <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface tabular-nums">
              {savedCount}
            </span>
          </button>
        </nav>

        {/* Contextual Secondary Rail Section */}
        {(currentView === 'feed' || currentView === 'saved') && (
          <div className="flex flex-col gap-gutter-xs border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md">
            <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant mb-gutter-xs">
              Verification Filter
            </p>
            {(
              [
                { id: 'all', label: 'All Coverage' },
                { id: 'consensus', label: 'High Consensus' },
                { id: 'diverging', label: 'Diverging Reports' },
              ] as { id: VerificationFilter; label: string }[]
            ).map((item) => {
              const active = activeVerification === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectVerification(item.id);
                    if (currentView === 'saved') onNavigateView('feed');
                    setMobileMenuOpen(false);
                  }}
                  className={`text-left px-gutter-sm py-gutter-xs rounded-sm font-label text-label-md uppercase transition-colors duration-state-change cursor-pointer ${
                    active
                      ? 'text-light-primary dark:text-dark-primary bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant'
                      : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low border border-transparent'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        )}

        {currentView === 'article' && onJumpToSection && (
          <div className="flex flex-col gap-gutter-xs border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md">
            <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant mb-gutter-xs">
              On This Dispatch
            </p>
            <button
              type="button"
              onClick={() => {
                onJumpToSection('summary');
                setMobileMenuOpen(false);
              }}
              className="text-left font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-primary dark:hover:text-dark-primary py-0.5 cursor-pointer"
            >
              Neutral Summary
            </button>
            <button
              type="button"
              onClick={() => {
                onJumpToSection('facts');
                setMobileMenuOpen(false);
              }}
              className="text-left font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-primary dark:hover:text-dark-primary py-0.5 cursor-pointer"
            >
              Fact Comparison Matrix
            </button>
            <button
              type="button"
              onClick={() => {
                onJumpToSection('conflicts');
                setMobileMenuOpen(false);
              }}
              className="text-left font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-primary dark:hover:text-dark-primary py-0.5 cursor-pointer"
            >
              Conflicting Reports
            </button>
            <button
              type="button"
              onClick={() => {
                onJumpToSection('attribution');
                setMobileMenuOpen(false);
              }}
              className="text-left font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-primary dark:hover:text-dark-primary py-0.5 cursor-pointer tabular-nums"
            >
              Source Attribution ({articleSourceCount})
            </button>
          </div>
        )}

        {/* Reader Cloud Sync / Auth Block */}
        <div className="flex flex-col gap-gutter-xs border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md">
          <p className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Reader Archive
          </p>
          {!authReady ? (
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Checking session...
            </p>
          ) : user ? (
            <div className="flex flex-col gap-gutter-xs">
              <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface truncate">
                {user.displayName || user.email}
              </p>
              <button
                type="button"
                onClick={onSignOut}
                className="text-left font-label text-label-md uppercase text-light-secondary dark:text-dark-secondary hover:underline cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="px-gutter-sm py-gutter-xs border border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary rounded-sm font-label text-label-md uppercase text-center hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low transition-colors duration-state-change cursor-pointer whitespace-nowrap"
            >
              Continue with Google
            </button>
          )}
          {authError && (
            <p className="font-body text-body-sm text-light-secondary dark:text-dark-secondary">
              {authError}
            </p>
          )}
        </div>
      </div>

      {/* Bottom Editorial Note */}
      <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md flex flex-col gap-gutter-xs mt-gutter-xl">
        <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
          Active Newspapers
        </span>
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
          {activeNewspapers.length > 0
            ? `${activeNewspapers.join(', ')}. Real news & photos updated time to time automatically.`
            : 'Real Indian newspapers updated time to time automatically.'}
        </p>
      </div>
    </>
  );

  return (
    <>
      <header className="lg:hidden flex items-center justify-between px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface sticky top-0 z-30">
        <div className="flex items-center gap-gutter-sm">
          {currentView === 'feed' ? (
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              className="inline-flex items-center justify-center w-10 h-10 border border-light-outline-variant dark:border-dark-outline-variant rounded-sm text-light-on-surface dark:text-dark-on-surface cursor-pointer"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                {mobileMenuOpen ? 'close' : 'menu'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigateView('feed')}
              aria-label="Back to Homepage"
              className="inline-flex items-center justify-center w-10 h-10 border border-light-outline-variant dark:border-dark-outline-variant rounded-sm text-light-on-surface dark:text-dark-on-surface cursor-pointer"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                arrow_back
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleViewClick('feed')}
            className="font-display text-headline-sm text-light-primary dark:text-dark-primary tracking-tight whitespace-nowrap cursor-pointer"
          >
            SimpleView
          </button>
        </div>
        <div className="flex items-center gap-gutter-sm">
          <select
            aria-label="Select newspaper language"
            value={selectedLanguage}
            onChange={(e) => onSelectLanguage(e.target.value as IndianLanguageId)}
            className="border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface rounded-sm px-gutter-xs py-1 font-label text-label-sm cursor-pointer"
          >
            {INDIAN_LANGUAGE_OPTIONS.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.nativeName}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex items-center justify-center w-10 h-10 bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant rounded-sm transition-colors duration-state-change ease-state-change hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              {isDark ? 'light_mode' : 'dark_mode'}
            </span>
          </button>
        </div>
      </header>

      {mobileMenuOpen && (
        <div className="lg:hidden border-b border-light-outline-variant dark:border-dark-outline-variant p-gutter-lg bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col justify-between">
          {railContent}
        </div>
      )}

      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 flex-col justify-between border-r border-light-outline-variant dark:border-dark-outline-variant p-gutter-lg bg-light-surface-container-low dark:bg-dark-surface-container-low min-h-screen">
        {railContent}
      </aside>
    </>
  );
};
