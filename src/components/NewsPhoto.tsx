import React, { useEffect, useMemo, useState } from 'react';

interface NewsPhotoProps {
  src?: string;
  alt: string;
  sourceName?: string;
  heightClass?: string;
  fallbackQuery?: string;
  fallbackLink?: string;
}

function extractDirectNewsImageUrl(proxyUrl: string): string | null {
  if (!proxyUrl.startsWith('/api/news-image?url=')) return null;
  try {
    const raw = decodeURIComponent(proxyUrl.slice('/api/news-image?url='.length));
    const u = new URL(raw);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export const NewsPhoto: React.FC<NewsPhotoProps> = ({
  src,
  alt,
  sourceName = 'Indian Press Wire',
  heightClass = 'h-72',
  fallbackQuery,
  fallbackLink,
}) => {
  const candidates = useMemo(() => {
    const list: string[] = [];
    const paperParam =
      sourceName && sourceName !== 'Indian Press Wire'
        ? `&paper=${encodeURIComponent(sourceName.slice(0, 60))}`
        : '';

    if (src) {
      list.push(src);
      const direct = extractDirectNewsImageUrl(src);
      if (direct) {
        list.push(direct);
      }
    }

    const q = (fallbackQuery || alt || sourceName || 'India news')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);

    if (!src || !src.startsWith('/api/topic-image')) {
      if (q) {
        const linkParam =
          fallbackLink && !fallbackLink.includes('news.google.com')
            ? `&link=${encodeURIComponent(fallbackLink)}`
            : '';
        list.push(`/api/topic-image?q=${encodeURIComponent(q)}${paperParam}${linkParam}`);
      }
    } else if (q) {
      const retryUrl = `/api/topic-image?q=${encodeURIComponent(q)}${paperParam}&retry=1`;
      if (retryUrl !== src) {
        list.push(retryUrl);
      }
    }
    return list;
  }, [src, fallbackQuery, fallbackLink, alt, sourceName]);

  const [stageIdx, setStageIdx] = useState(0);

  useEffect(() => {
    setStageIdx(0);
  }, [src, fallbackQuery, fallbackLink]);

  const activeSrc = stageIdx < candidates.length ? candidates[stageIdx] : null;

  return (
    <figure className="border border-light-outline-variant dark:border-dark-outline-variant p-gutter-xs bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest">
      {!activeSrc ? (
        <div
          role="img"
          aria-label={alt}
          className={`w-full ${heightClass} flex flex-col items-center justify-center gap-gutter-xs bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50 px-gutter-md text-center`}
        >
          <span
            className="material-symbols-outlined text-headline-sm text-light-primary/60 dark:text-dark-primary/60"
            aria-hidden="true"
          >
            newspaper
          </span>
          <span className="font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {sourceName}
          </span>
        </div>
      ) : (
        <img
          src={activeSrc}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setStageIdx((prev) => prev + 1)}
          className={`w-full ${heightClass} object-cover`}
        />
      )}
    </figure>
  );
};

