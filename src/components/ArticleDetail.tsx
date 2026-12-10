import React, { useState } from 'react';
import { ArticleDispatch, SummaryDepth } from '../types/news';
import { formatFriendlyError, safeFetchJson } from '../utils/safeFetch';
import { ListenLoudButton } from '../utils/listenLoud';
import { NewsPhoto } from './NewsPhoto';

export type DetailTab = 'summary' | 'facts' | 'conflicts';

interface ArticleDetailProps {
  article: ArticleDispatch;
  selectedLanguage: string;
  isSaved: boolean;
  activeTab: DetailTab;
  onTabChange: (tab: DetailTab) => void;
  onToggleSave: (id: string) => void;
  onBackToFeed: () => void;
}

export const ArticleDetail: React.FC<ArticleDetailProps> = ({
  article,
  selectedLanguage,
  isSaved,
  activeTab,
  onTabChange,
  onToggleSave,
  onBackToFeed,
}) => {
  const [depth, setDepth] = useState<SummaryDepth>('standard');
  const [claimQuestion, setClaimQuestion] = useState('');
  const [claimAnswer, setClaimAnswer] = useState<string | null>(null);
  const [claimLoading, setClaimLoading] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  const isDiverging = article.consensusType === 'diverging';

  const summaryText =
    depth === 'quick'
      ? article.summaries.quick
      : depth === 'deep'
        ? article.summaries.deep
        : article.summaries.standard;

  const totalSpectrum =
    article.spectrum.left + article.spectrum.center + article.spectrum.right || 1;
  const leftCols = Math.max(0, Math.round((article.spectrum.left / totalSpectrum) * 12));
  const rightCols = Math.max(0, Math.round((article.spectrum.right / totalSpectrum) * 12));
  const centerCols = Math.max(0, 12 - leftCols - rightCols);

  const handleVerifyClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = claimQuestion.trim();
    if (!q || claimLoading) return;

    setClaimLoading(true);
    setClaimError(null);
    try {
      const data = await safeFetchJson<{ answer: string }>('/api/verify-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          title: article.title,
          lang: selectedLanguage,
          context: `${article.deck}\n${article.summaries.deep}\nClaims: ${article.factMatrix
            .map((f) => `${f.claim} (${f.status})`)
            .join('; ')}`,
        }),
      });
      setClaimAnswer(data.answer);
    } catch (err) {
      setClaimError(
        formatFriendlyError(err, 'Unable to verify this claim right now. Please try again.')
      );
    } finally {
      setClaimLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-gutter-xl">
      {/* Contextual Back Header */}
      <div className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
        <button
          type="button"
          onClick={onBackToFeed}
          className="inline-flex items-center gap-gutter-xs font-label text-label-md uppercase text-light-primary dark:text-dark-primary hover:underline cursor-pointer whitespace-nowrap"
        >
          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
            arrow_back
          </span>
          <span>Back to Indian Edition</span>
        </button>

        <div className="flex flex-wrap items-center gap-gutter-sm">
          <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {article.sourceCount} {article.sourceCount === 1 ? 'Report' : 'Reports'} ·{' '}
            {isDiverging
              ? `${article.divergencePercent ?? 100 - article.consensusPercent}% Divergence`
              : `${article.consensusPercent}% Consensus`}
          </span>
          <ListenLoudButton
            postId={`detail-${article.id}`}
            text={`${article.title}. ${summaryText}`}
            lang={selectedLanguage}
          />
          <button
            type="button"
            onClick={() => onToggleSave(article.id)}
            aria-pressed={isSaved}
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant rounded-sm font-label text-label-md uppercase transition-colors duration-state-change hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              {isSaved ? 'bookmark' : 'bookmark_border'}
            </span>
            <span>{isSaved ? 'Saved' : 'Save Dispatch'}</span>
          </button>
        </div>
      </div>

      {/* Article Masthead & Real News Photograph */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-xl items-start">
        <div className="xl:col-span-7 flex flex-col gap-gutter-md">
          <span
            className={`font-label text-label-md uppercase tabular-nums ${
              isDiverging
                ? 'text-light-secondary dark:text-dark-secondary'
                : 'text-light-primary dark:text-dark-primary'
            }`}
          >
            {article.categoryLabel} · {article.updatedAgo}
          </span>
          <h1 className="font-display text-display-lg-mobile lg:text-display-lg text-light-on-surface dark:text-dark-on-surface text-balance">
            {article.title}
          </h1>
          <p className="font-body text-body-lg text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-prose text-pretty">
            {article.deck}
          </p>

          {/* Source Coverage Spectrum Bar */}
          <div className="flex flex-col gap-gutter-xs pt-gutter-xs max-w-md">
            <div className="flex items-center justify-between font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              <span>
                Desk Balance: {article.spectrum.left}L · {article.spectrum.center}C ·{' '}
                {article.spectrum.right}R
              </span>
              <span>{article.sourceCount} {article.sourceCount === 1 ? 'Newspaper' : 'Reports'}</span>
            </div>
            <div className="grid grid-cols-12 h-2 rounded-sm overflow-hidden border border-light-outline-variant dark:border-dark-outline-variant">
              {leftCols > 0 && (
                <div
                  style={{ gridColumn: `span ${leftCols} / span ${leftCols}` }}
                  className="bg-light-secondary dark:bg-dark-secondary"
                  title={`Center-Left / Left: ${article.spectrum.left}`}
                />
              )}
              {centerCols > 0 && (
                <div
                  style={{ gridColumn: `span ${centerCols} / span ${centerCols}` }}
                  className="bg-light-primary dark:bg-dark-primary"
                  title={`Center: ${article.spectrum.center}`}
                />
              )}
              {rightCols > 0 && (
                <div
                  style={{ gridColumn: `span ${rightCols} / span ${rightCols}` }}
                  className="bg-light-tertiary dark:bg-dark-tertiary"
                  title={`Center-Right: ${article.spectrum.right}`}
                />
              )}
            </div>
          </div>
        </div>

        <div className="xl:col-span-5">
          <NewsPhoto
            src={article.image}
            alt={article.imageAlt || article.title}
            sourceName={article.publishers[0] || article.categoryLabel}
            fallbackQuery={article.title}
            fallbackLink={article.attributions?.[0]?.url}
            heightClass="h-72"
          />
        </div>
      </section>

      {/* Interactive Analysis Tabs */}
      <section
        id="analysis-tabs"
        className="w-full border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-lg"
      >
        <div
          role="tablist"
          aria-label="Story verification views"
          className="flex flex-wrap items-center gap-gutter-lg border-b border-light-outline-variant dark:border-dark-outline-variant"
        >
          <button
            type="button"
            role="tab"
            id="tab-summary"
            aria-selected={activeTab === 'summary'}
            aria-controls="panel-summary"
            onClick={() => onTabChange('summary')}
            className={`inline-flex items-center gap-gutter-xs pb-gutter-sm border-b-2 font-label text-label-lg uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
              activeTab === 'summary'
                ? 'border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary'
                : 'border-transparent text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface'
            }`}
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              verified
            </span>
            <span>Neutral Summary</span>
          </button>

          <button
            type="button"
            role="tab"
            id="tab-facts"
            aria-selected={activeTab === 'facts'}
            aria-controls="panel-facts"
            onClick={() => onTabChange('facts')}
            className={`inline-flex items-center gap-gutter-xs pb-gutter-sm border-b-2 font-label text-label-lg uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
              activeTab === 'facts'
                ? 'border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary'
                : 'border-transparent text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface'
            }`}
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              fact_check
            </span>
            <span>Fact Comparison ({article.factMatrix.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            id="tab-conflicts"
            aria-selected={activeTab === 'conflicts'}
            aria-controls="panel-conflicts"
            onClick={() => onTabChange('conflicts')}
            className={`inline-flex items-center gap-gutter-xs pb-gutter-sm border-b-2 font-label text-label-lg uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
              activeTab === 'conflicts'
                ? 'border-light-primary dark:border-dark-primary text-light-primary dark:text-dark-primary'
                : 'border-transparent text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface'
            }`}
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              compare_arrows
            </span>
            <span>Conflicting Reports ({article.conflicts.length})</span>
          </button>
        </div>

        {/* Panel 1: Neutral Summary */}
        {activeTab === 'summary' && (
          <div
            role="tabpanel"
            id="panel-summary"
            aria-labelledby="tab-summary"
            className="pt-gutter-lg grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl"
          >
            <div className="lg:col-span-8 flex flex-col gap-gutter-md max-w-prose">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                  Verified Indian Press Synthesis
                </h2>
                <div className="inline-flex border border-light-outline-variant dark:border-dark-outline-variant rounded-sm overflow-hidden">
                  {(
                    [
                      { id: 'quick', label: '30s Brief' },
                      { id: 'standard', label: 'Standard' },
                      { id: 'deep', label: 'Deep Dive' },
                    ] as { id: SummaryDepth; label: string }[]
                  ).map((item) => {
                    const active = depth === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setDepth(item.id)}
                        className={`px-gutter-sm py-gutter-xs font-label text-label-md uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                            : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <p className="font-body text-body-lg text-light-on-surface dark:text-dark-on-surface text-pretty">
                {summaryText}
              </p>

              {depth !== 'quick' && article.summaries.standardSecondary && (
                <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
                  {article.summaries.standardSecondary}
                </p>
              )}

              {/* Interactive Verification Desk */}
              <div className="mt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
                <label
                  htmlFor="verify-claim-input"
                  className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary"
                >
                  Examine a Claim or Ask for Neutral Context
                </label>
                <form onSubmit={handleVerifyClaim} className="flex flex-col sm:flex-row gap-gutter-sm">
                  <input
                    id="verify-claim-input"
                    type="text"
                    value={claimQuestion}
                    onChange={(e) => setClaimQuestion(e.target.value)}
                    placeholder="e.g., What facts are confirmed across newspapers?"
                    className="flex-1 border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low rounded-sm px-gutter-md py-gutter-xs font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:border-light-primary dark:focus:border-dark-primary focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={claimLoading || !claimQuestion.trim()}
                    className="px-gutter-lg py-gutter-xs bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary rounded-sm font-label text-label-md uppercase tracking-wider disabled:opacity-50 transition-colors duration-state-change hover:bg-light-primary-container dark:hover:bg-dark-primary-container cursor-pointer whitespace-nowrap"
                  >
                    {claimLoading ? 'Checking...' : 'Verify Claim'}
                  </button>
                </form>

                {claimError && (
                  <p className="font-body text-body-sm text-light-secondary dark:text-dark-secondary">
                    {claimError}
                  </p>
                )}

                {claimAnswer && (
                  <div className="border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low rounded-sm p-gutter-md flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm uppercase text-light-primary dark:text-dark-primary">
                      Verification Desk Assessment
                    </span>
                    <p className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface text-pretty">
                      {claimAnswer}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <aside className="lg:col-span-4 bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col gap-gutter-sm self-start">
              <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                Record Metadata
              </span>
              <dl className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {article.verifiedFigures.map((fig) => (
                  <div key={fig.label} className="py-gutter-xs flex items-baseline justify-between gap-gutter-sm">
                    <dt className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {fig.label}
                    </dt>
                    <dd className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface tabular-nums text-right">
                      {fig.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </aside>
          </div>
        )}

        {/* Panel 2: Fact Comparison Matrix */}
        {activeTab === 'facts' && (
          <div role="tabpanel" id="panel-facts" aria-labelledby="tab-facts" className="pt-gutter-lg">
            {article.factMatrix.length === 0 ? (
              <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Single-newspaper record — use the Neutral Summary claim checker or return to Synthesized Indian Dispatches for multi-paper matrices.
              </p>
            ) : (
              <div className="overflow-x-auto border border-light-outline-variant dark:border-dark-outline-variant rounded-sm">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant">
                    <tr>
                      <th className="p-gutter-md font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        Claim / Headline Point
                      </th>
                      <th className="p-gutter-md font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        Reported By
                      </th>
                      <th className="p-gutter-md font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        Verification Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant font-body text-body-md">
                    {article.factMatrix.map((row, idx) => (
                      <tr key={idx}>
                        <td className="p-gutter-md text-light-on-surface dark:text-dark-on-surface">
                          {row.claim}
                        </td>
                        <td className="p-gutter-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
                          {row.reportedBy}
                        </td>
                        <td
                          className={`p-gutter-md font-label text-label-md uppercase tabular-nums ${
                            row.isContested
                              ? 'text-light-secondary dark:text-dark-secondary'
                              : 'text-light-primary dark:text-dark-primary'
                          }`}
                        >
                          {row.status}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Panel 3: Conflicting Reports */}
        {activeTab === 'conflicts' && (
          <div
            role="tabpanel"
            id="panel-conflicts"
            aria-labelledby="tab-conflicts"
            className="pt-gutter-lg grid grid-cols-1 md:grid-cols-2 gap-gutter-lg"
          >
            {article.conflicts.length === 0 ? (
              <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No diverging angles recorded for this single-source newspaper entry.
              </p>
            ) : (
              article.conflicts.map((conflict, idx) => (
                <article
                  key={idx}
                  className="bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col gap-gutter-sm"
                >
                  <span
                    className={`font-label text-label-md uppercase ${
                      conflict.tone === 'secondary'
                        ? 'text-light-secondary dark:text-dark-secondary'
                        : 'text-light-primary dark:text-dark-primary'
                    }`}
                  >
                    {conflict.label}
                  </span>
                  <h3 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                    {conflict.headline}
                  </h3>
                  <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
                    {conflict.summary}
                  </p>
                </article>
              ))
            )}
          </div>
        )}
      </section>

      {/* Source Attribution & Original Newspaper Links */}
      <section
        id="source-attribution"
        className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-lg flex flex-col gap-gutter-md"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-gutter-sm">
          <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
            Primary Indian Newspaper Attribution
          </h2>
          <span className="font-label text-label-md uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            Showing {article.attributions.length} verified{' '}
            {article.attributions.length === 1 ? 'source' : 'sources'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg items-stretch">
          {article.attributions.map((source, idx) => (
            <article
              key={idx}
              className="bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-md h-full"
            >
              <header className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary">
                  {source.desk}
                </span>
                <h3 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                  {source.publisher}
                </h3>
              </header>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                {source.quote}
              </p>
              <footer className="pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between gap-gutter-sm">
                <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                  {source.timeAgo}
                </span>
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-label text-label-md uppercase text-light-primary dark:text-dark-primary hover:underline whitespace-nowrap"
                >
                  Open Original
                </a>
              </footer>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
};
