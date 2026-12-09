export type IndianLanguageId =
  | 'en'
  | 'hi'
  | 'te'
  | 'ta'
  | 'kn'
  | 'ml'
  | 'mr'
  | 'bn'
  | 'gu';

export type CategoryId = 'all' | 'national' | 'economy' | 'climate' | 'tech';
export type VerificationFilter = 'all' | 'consensus' | 'diverging';
export type SummaryDepth = 'quick' | 'standard' | 'deep';
export type AppView = 'feed' | 'article' | 'briefing' | 'saved';

export interface IndianNewsRecord {
  id: string;
  language?: IndianLanguageId;
  newspaper: string;
  desk: string;
  lean: 'left' | 'center' | 'right';
  category: Exclude<CategoryId, 'all'>;
  categoryLabel: string;
  title: string;
  snippet: string;
  link: string;
  imageUrl?: string;
  pubDate: string;
  publishedAtMs: number;
  timeAgo: string;
}

export interface EditionStats {
  language: IndianLanguageId;
  languageName: string;
  languageNativeName: string;
  fetchedAt: number;
  lastUpdatedAt: string;
  nextAutoUpdateAt: string;
  editionDateIst: string;
  editionDateLabel: string;
  succeededFeeds: number;
  totalFeeds: number;
  totalRecords: number;
  newspapers: string[];
  newspaperCounts: Record<string, number>;
  aiSynthesized: boolean;
}

export interface VerifiedFigure {
  label: string;
  value: string;
}

export interface FactComparisonRow {
  claim: string;
  reportedBy: string;
  status: string;
  isContested?: boolean;
}

export interface ConflictingViewpoint {
  label: string;
  headline: string;
  summary: string;
  tone: 'primary' | 'secondary';
}

export interface SourceAttribution {
  desk: string;
  publisher: string;
  quote: string;
  timeAgo: string;
  url: string;
}

export interface ArticleDispatch {
  id: string;
  category: Exclude<CategoryId, 'all'>;
  categoryLabel: string;
  consensusType: Exclude<VerificationFilter, 'all'>;
  consensusPercent: number;
  divergencePercent?: number;
  sourceCount: number;
  spectrum: {
    left: number;
    center: number;
    right: number;
  };
  updatedAgo: string;
  title: string;
  shortTitle?: string;
  deck: string;
  image?: string;
  imageAlt?: string;
  isLead?: boolean;
  isBreaking?: boolean;
  trendingOrder?: number;
  divergingOrder?: number;
  inMainFeed?: boolean;
  staggerOffset?: boolean;
  keywords: string;
  publishers: string[];
  quickTakeaways: string[];
  summaries: {
    quick: string;
    standard: string;
    standardSecondary: string;
    deep: string;
  };
  verifiedFigures: VerifiedFigure[];
  factMatrix: FactComparisonRow[];
  conflicts: ConflictingViewpoint[];
  attributions: SourceAttribution[];
}
