import React, { useEffect, useState } from 'react';

interface NewsPhotoProps {
  src?: string;
  alt: string;
  sourceName?: string;
  heightClass?: string;
}

export const NewsPhoto: React.FC<NewsPhotoProps> = ({
  src,
  alt,
  sourceName = 'Indian Press Wire',
  heightClass = 'h-72',
}) => {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [src]);

  return (
    <figure className="border border-light-outline-variant dark:border-dark-outline-variant p-gutter-xs bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest">
      {!src || hasError ? (
        <div
          role="img"
          aria-label={alt}
          className={`w-full ${heightClass} flex flex-col items-center justify-center gap-gutter-xs bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50 px-gutter-md text-center`}
        >
          <span className="material-symbols-outlined text-headline-sm text-light-primary/60 dark:text-dark-primary/60" aria-hidden="true">
            newspaper
          </span>
          <span className="font-label text-label-sm uppercase text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {sourceName}
          </span>
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setHasError(true)}
          className={`w-full ${heightClass} object-cover`}
        />
      )}
    </figure>
  );
};
