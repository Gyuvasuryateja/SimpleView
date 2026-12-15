import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Parser from 'rss-parser';
import { ThinkingLevel, Type } from '@google/genai';
import { generateWithModelFallback } from './geminiClient.ts';
import {
  ALLOWED_ARTICLE_HOSTS,
  ALLOWED_IMAGE_HOSTS,
  INDIAN_EDGE_RSS_FALLBACKS,
  INDIAN_LANGUAGES,
  INDIAN_RSS_SOURCES,
  VALID_LANGUAGE_IDS,
} from './indianSources.ts';
import type {
  IndianCategory,
  IndianLanguageId,
  IndianRssSource,
} from './indianSources.ts';

export { ALLOWED_ARTICLE_HOSTS, ALLOWED_IMAGE_HOSTS, INDIAN_LANGUAGES, VALID_LANGUAGE_IDS };
export type { IndianCategory, IndianLanguageId };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface IndianNewsRecord {
  id: string;
  language: IndianLanguageId;
  newspaper: string;
  desk: string;
  lean: 'left' | 'center' | 'right';
  category: IndianCategory;
  categoryLabel: string;
  title: string;
  snippet: string;
  link: string;
  imageUrl?: string;
  pubDate: string;
  publishedAtMs: number;
  timeAgo: string;
}

export interface LiveIndianEdition {
  language: IndianLanguageId;
  languageName: string;
  languageNativeName: string;
  fetchedAt: number;
  lastUpdatedAt: string;
  nextAutoUpdateAt: string;
  editionDateIst: string;
  editionDateLabel: string;
  breakingHeadline: string;
  sourceStats: {
    succeededFeeds: number;
    totalFeeds: number;
    totalRecords: number;
    newspapers: string[];
    newspaperCounts: Record<string, number>;
    aiSynthesized: boolean;
  };
  dispatches: Array<Record<string, unknown>>;
  records: IndianNewsRecord[];
}

const DAILY_EDITION_TTL_MS = 24 * 60 * 60 * 1000;
const LIVE_WIRE_REFRESH_MS = 15 * 60 * 1000;
const DATA_DIR = path.resolve(__dirname, '../data');

function parseGeminiJson<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new Error('Empty response from Gemini model');
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    }
    throw new Error('Malformed JSON returned by Gemini model');
  }
}

interface CustomRssItem {
  title?: string;
  link?: string;
  pubDate?: string;
  isoDate?: string;
  contentSnippet?: string;
  content?: string;
  summary?: string;
  description?: string;
  contentEncoded?: string;
  source?: string | { _?: string };
  enclosure?: { url?: string; type?: string };
  mediaContent?: Array<{ $?: { url?: string; medium?: string } }>;
  mediaThumbnail?: { $?: { url?: string } } | Array<{ $?: { url?: string } }>;
  mediaGroup?: {
    'media:content'?: Array<{ $?: { url?: string } }>;
    'media:thumbnail'?: Array<{ $?: { url?: string } }>;
  };
}

const RSS_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  'Accept-Language': 'en-IN,en;q=0.9',
};

const parser = new Parser<Record<string, unknown>, CustomRssItem>({
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail'],
      ['media:group', 'mediaGroup'],
      ['enclosure', 'enclosure'],
      ['content:encoded', 'contentEncoded'],
      ['source', 'source'],
    ],
  },
});

async function fetchParsedFeed(url: string, timeoutMs: number) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: RSS_FETCH_HEADERS,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const xml = await res.text();
  if (!xml || xml.length < 40) {
    throw new Error('Empty RSS XML payload');
  }
  return parser.parseString(xml);
}

export function normalizeLanguage(raw: unknown): IndianLanguageId {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : 'en';
  return (VALID_LANGUAGE_IDS.has(s) ? s : 'en') as IndianLanguageId;
}

function getCacheFile(lang: IndianLanguageId): string {
  return path.join(DATA_DIR, `indian-edition-${lang}.json`);
}

function getIstDateKey(ts = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

function getIstDateLabel(ts = Date.now()): string {
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ts));
  return `${formatted} · IST`;
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&rsquo;/gi, "'")
    .replace(/&lsquo;/gi, "'")
    .replace(/&rdquo;/gi, '"')
    .replace(/&ldquo;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeHttpUrl(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function normalizeImageCandidate(raw: string | undefined): string {
  if (!raw) return '';
  let candidate = raw.trim().replace(/&amp;/g, '&');
  if (!candidate) return '';
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  }
  try {
    const u = new URL(candidate);
    if (u.protocol === 'http:') {
      u.protocol = 'https:';
    }
    if (u.protocol !== 'https:') return '';
    const host = u.hostname.toLowerCase();
    if (!ALLOWED_IMAGE_HOSTS.has(host)) return '';
    const lowerPath = u.pathname.toLowerCase();
    if (
      lowerPath.includes('1x1') ||
      lowerPath.includes('pixel') ||
      lowerPath.includes('spacer') ||
      lowerPath.includes('favicon')
    ) {
      return '';
    }
    return u.toString();
  } catch {
    return '';
  }
}

export function toProxiedImageUrl(rawImageUrl: string | undefined): string | undefined {
  const safe = normalizeImageCandidate(rawImageUrl);
  if (!safe) return undefined;
  return `/api/news-image?url=${encodeURIComponent(safe)}`;
}

export function toTopicImageUrl(
  title: string,
  link?: string,
  newspaper?: string
): string {
  const cleanQ = title.replace(/\s+/g, ' ').trim().slice(0, 140) || 'India news';
  let linkParam = '';
  if (link) {
    try {
      const u = new URL(link);
      if (
        (u.protocol === 'https:' || u.protocol === 'http:') &&
        ALLOWED_ARTICLE_HOSTS.has(u.hostname.toLowerCase())
      ) {
        linkParam = `&link=${encodeURIComponent(u.toString())}`;
      }
    } catch {}
  }
  const paperParam =
    newspaper && newspaper !== 'Indian Press Wire'
      ? `&paper=${encodeURIComponent(newspaper.slice(0, 60))}`
      : '';
  return `/api/topic-image?q=${encodeURIComponent(cleanQ)}${paperParam}${linkParam}`;
}

function extractImageFromItem(item: CustomRssItem): string | undefined {
  const candidates: string[] = [];

  if (item.enclosure?.url) {
    candidates.push(item.enclosure.url);
  }
  if (Array.isArray(item.mediaContent)) {
    for (const mc of item.mediaContent) {
      if (mc?.$?.url) candidates.push(mc.$.url);
    }
  }
  if (Array.isArray(item.mediaThumbnail)) {
    for (const mt of item.mediaThumbnail) {
      if (mt?.$?.url) candidates.push(mt.$.url);
    }
  } else if (item.mediaThumbnail?.$?.url) {
    candidates.push(item.mediaThumbnail.$.url);
  }
  if (item.mediaGroup) {
    for (const mc of item.mediaGroup['media:content'] || []) {
      if (mc?.$?.url) candidates.push(mc.$.url);
    }
    for (const mt of item.mediaGroup['media:thumbnail'] || []) {
      if (mt?.$?.url) candidates.push(mt.$.url);
    }
  }

  const htmlBlobs = [item.contentEncoded, item.content, item.description, item.summary];
  for (const blob of htmlBlobs) {
    if (typeof blob === 'string' && blob.includes('<img')) {
      const matches = blob.matchAll(/<img[^>]+(?:src|data-src|data-lazy-src)=["']([^"']+)["']/gi);
      for (const m of matches) {
        if (m[1]) candidates.push(m[1]);
      }
    }
  }

  for (const cand of candidates) {
    const proxied = toProxiedImageUrl(cand);
    if (proxied) return proxied;
  }
  return undefined;
}

function isDealSpam(title: string, link: string): boolean {
  const text = `${title} ${link}`.toLowerCase();
  return (
    /\b(best deals?|top deals?|amazon sale|flipkart sale|big billion|prime day|promo code|coupon|under rs\.?|under ₹|discount offer|buy now)\b/i.test(
      text
    ) || link.includes('/deals/')
  );
}

function formatTimeAgo(dateStr: string | undefined): { timeAgo: string; publishedAtMs: number } {
  if (!dateStr) return { timeAgo: 'Today', publishedAtMs: Date.now() };
  const ts = Date.parse(dateStr);
  if (Number.isNaN(ts)) return { timeAgo: 'Today', publishedAtMs: Date.now() };
  const diffMin = Math.max(1, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 60) return { timeAgo: `${diffMin}m ago`, publishedAtMs: ts };
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return { timeAgo: `${diffHr}h ago`, publishedAtMs: ts };
  const diffDays = Math.floor(diffHr / 24);
  return { timeAgo: `${diffDays}d ago`, publishedAtMs: ts };
}

function hashId(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
}

const ECONOMY_SIGNAL_RE =
  /\b(rbi|rupee|sensex|nifty|stock|stocks|market|markets|bank|banks|banking|gdp|inflation|tax|taxes|gst|budget|trade|tariff|tariffs|deal|export|exports|import|imports|gold|silver|share|shares|business|economy|economic|price|prices|farmer|farmers|oil|crude|lpg)\b/;
const TECH_SIGNAL_RE =
  /\b(ai|artificial intelligence|tech|technology|isro|space|satellite|5g|telecom|cyber|digital|upi|software|apple|google|iphone|microsoft|meta|semiconductor|chip|chips|science|research|quantum|robot|startup|smartphone)\b/;
const CLIMATE_SIGNAL_RE =
  /\b(climate|weather|rain|rainfall|cyclone|monsoon|aqi|air quality|pollution|solar|wind|renewable|flood|floods|heatwave|environment|forest|tiger|wildlife|glacier|carbon|emission|emissions|clean energy|drought|water crisis|river)\b/;
const NATIONAL_STRONG_RE =
  /\b(shot|shots|fired|firing|murder|arrested|police|court|supreme court|high court|cbi|ed|nia|parliament|lok sabha|rajya sabha|election|bjp|congress|aap|tmc|dmk|pm modi|prime minister|governor|assembly|probe|summoned|actor|film|cinema|bollywood|cricket|ipl)\b/;

function classifyFallbackCategory(
  defaultCat: IndianCategory,
  defaultLabel: string,
  title: string,
  snippet: string,
  lang: IndianLanguageId = 'en'
): { category: IndianCategory; categoryLabel: string } {
  const text = `${title} ${snippet}`.toLowerCase();
  const hasLatinWords = lang === 'en' || /[a-z]{3,}/.test(text);

  if (hasLatinWords) {
    if (defaultCat === 'climate') {
      if (CLIMATE_SIGNAL_RE.test(text)) {
        return { category: 'climate', categoryLabel: 'Environment & Energy' };
      }
      if (ECONOMY_SIGNAL_RE.test(text)) {
        return { category: 'economy', categoryLabel: 'Economy & Markets' };
      }
      if (TECH_SIGNAL_RE.test(text)) {
        return { category: 'tech', categoryLabel: 'Tech & Science' };
      }
      return { category: 'national', categoryLabel: 'National & Policy' };
    }

    if (defaultCat === 'tech') {
      if (TECH_SIGNAL_RE.test(text)) {
        return { category: 'tech', categoryLabel: 'Tech & Science' };
      }
      if (ECONOMY_SIGNAL_RE.test(text)) {
        return { category: 'economy', categoryLabel: 'Economy & Markets' };
      }
      if (CLIMATE_SIGNAL_RE.test(text)) {
        return { category: 'climate', categoryLabel: 'Environment & Energy' };
      }
      if (NATIONAL_STRONG_RE.test(text)) {
        return { category: 'national', categoryLabel: 'National & Policy' };
      }
    }

    if (defaultCat === 'economy') {
      if (ECONOMY_SIGNAL_RE.test(text)) {
        return { category: 'economy', categoryLabel: 'Economy & Markets' };
      }
      if (NATIONAL_STRONG_RE.test(text)) {
        return { category: 'national', categoryLabel: 'National & Policy' };
      }
    }
  }

  if (defaultCat !== 'national') {
    return { category: defaultCat, categoryLabel: defaultLabel };
  }

  if (ECONOMY_SIGNAL_RE.test(text)) {
    return { category: 'economy', categoryLabel: 'Economy & Markets' };
  }
  if (TECH_SIGNAL_RE.test(text)) {
    return { category: 'tech', categoryLabel: 'Tech & Science' };
  }
  if (CLIMATE_SIGNAL_RE.test(text)) {
    return { category: 'climate', categoryLabel: 'Environment & Energy' };
  }
  return { category: defaultCat, categoryLabel: defaultLabel };
}

const LANGUAGE_SCRIPT_REGEX: Partial<Record<IndianLanguageId, RegExp>> = {
  hi: /[\u0900-\u097F]/,
  mr: /[\u0900-\u097F]/,
  te: /[\u0C00-\u0C7F]/,
  ta: /[\u0B80-\u0BFF]/,
  kn: /[\u0C80-\u0CFF]/,
  ml: /[\u0D00-\u0D7F]/,
  bn: /[\u0980-\u09FF]/,
  gu: /[\u0A80-\u0AFF]/,
};

function matchesEdgeLanguageScript(lang: IndianLanguageId, title: string): boolean {
  const re = LANGUAGE_SCRIPT_REGEX[lang];
  if (!re) return true;
  return re.test(title);
}

function extractEdgePublisher(item: CustomRssItem, rawTitle: string): {
  publisher: string;
  cleanTitle: string;
} {
  let publisher = '';
  if (typeof item.source === 'string') {
    publisher = item.source.trim();
  } else if (item.source && typeof item.source._ === 'string') {
    publisher = item.source._.trim();
  }

  let cleanTitle = rawTitle;
  const suffixIdx = rawTitle.lastIndexOf(' - ');
  if (suffixIdx > 8) {
    const tail = rawTitle.slice(suffixIdx + 3).trim();
    if (!publisher && tail.length > 0 && tail.length <= 45) {
      publisher = tail;
    }
    if (publisher && tail.toLowerCase() === publisher.toLowerCase()) {
      cleanTitle = rawTitle.slice(0, suffixIdx).trim();
    }
  }

  return {
    publisher: publisher || 'Indian Press Wire',
    cleanTitle,
  };
}

export async function fetchIndianNewspaperRecords(lang: IndianLanguageId): Promise<{
  records: IndianNewsRecord[];
  succeededFeeds: number;
  totalFeeds: number;
  newspapers: string[];
  newspaperCounts: Record<string, number>;
}> {
  const langSources: IndianRssSource[] = INDIAN_RSS_SOURCES.filter((s) => s.language === lang);
  const edgeUrl = INDIAN_EDGE_RSS_FALLBACKS[lang];

  const directBatches: Array<IndianNewsRecord[]> = [];
  const edgeBatches: Array<IndianNewsRecord[]> = [];
  let notifyFirstBatch: (() => void) | null = null;

  const markBatchReady = () => {
    if (notifyFirstBatch) {
      const fn = notifyFirstBatch;
      notifyFirstBatch = null;
      fn();
    }
  };

  const directTasks = langSources.map(async (src) => {
    try {
      const feed = await fetchParsedFeed(src.url, 4500);
      const top = (feed.items || []).slice(0, 15);
      const mapped: IndianNewsRecord[] = [];
      for (const item of top) {
        const title = stripHtml(item.title || '');
        const link = safeHttpUrl(item.link);
        if (!title || !link || isDealSpam(title, link)) continue;
        const snippet = stripHtml(
          item.contentSnippet || item.description || item.content || item.summary || ''
        ).slice(0, 340);
        const pubDate = item.pubDate || item.isoDate || '';
        const { timeAgo, publishedAtMs } = formatTimeAgo(pubDate);
        const imageUrl = extractImageFromItem(item) || toTopicImageUrl(title, link, src.newspaper);
        const classified = classifyFallbackCategory(src.category, src.categoryLabel, title, snippet, lang);

        mapped.push({
          id: `rec-${src.id}-${hashId(link)}`,
          language: lang,
          newspaper: src.newspaper,
          desk: src.desk,
          lean: src.lean,
          category: classified.category,
          categoryLabel: classified.categoryLabel,
          title,
          snippet: snippet || title,
          link,
          imageUrl,
          pubDate,
          publishedAtMs,
          timeAgo,
        });
      }
      if (mapped.length > 0) {
        directBatches.push(mapped);
        markBatchReady();
      }
    } catch {
      // Individual feed unreachable or slow; keep other feeds running
    }
  });

  const edgeTask = (async () => {
    if (!edgeUrl) return;
    try {
      const feed = await fetchParsedFeed(edgeUrl, 3800);
      const top = (feed.items || []).slice(0, 28);
      const mapped: IndianNewsRecord[] = [];
      for (const item of top) {
        const rawTitle = stripHtml(item.title || '');
        const link = safeHttpUrl(item.link);
        if (!rawTitle || !link || isDealSpam(rawTitle, link)) continue;
        const { publisher, cleanTitle } = extractEdgePublisher(item, rawTitle);
        if (!cleanTitle || cleanTitle.length < 6) continue;
        if (!matchesEdgeLanguageScript(lang, cleanTitle)) continue;

        const pubDate = item.pubDate || item.isoDate || '';
        const { timeAgo, publishedAtMs } = formatTimeAgo(pubDate);
        const classified = classifyFallbackCategory('national', 'National & Policy', cleanTitle, publisher, lang);

        mapped.push({
          id: `rec-edge-${lang}-${hashId(link)}`,
          language: lang,
          newspaper: publisher,
          desk: 'Indian Press · Live',
          lean: 'center',
          category: classified.category,
          categoryLabel: classified.categoryLabel,
          title: cleanTitle,
          snippet: `${cleanTitle} — reported by ${publisher}.`,
          link,
          imageUrl: toTopicImageUrl(cleanTitle, undefined, publisher),
          pubDate,
          publishedAtMs,
          timeAgo,
        });
      }
      if (mapped.length > 0) {
        edgeBatches.push(mapped);
        markBatchReady();
      }
    } catch {
      // Edge fallback optional when direct feeds respond
    }
  })();

  const allDirectDone = Promise.allSettled(directTasks);
  const allTasksDone = Promise.allSettled([...directTasks, edgeTask]);

  // Allow up to 3.6s for direct Indian newspaper feeds (with real RSS photos) before falling back to Edge RSS
  await Promise.race([
    allDirectDone,
    new Promise<void>((resolve) => setTimeout(resolve, 3600)),
  ]);

  // Cold-host rescue path: if overseas latency delayed all feeds beyond 3.6s, wait up to 5.8s for first live batch
  if (directBatches.length === 0 && edgeBatches.length === 0) {
    await Promise.race([
      allTasksDone,
      new Promise<void>((resolve) => {
        if (directBatches.length > 0 || edgeBatches.length > 0) {
          resolve();
          return;
        }
        notifyFirstBatch = resolve;
        setTimeout(() => {
          notifyFirstBatch = null;
          resolve();
        }, 3500);
      }),
    ]);
  }

  const seenLinks = new Set<string>();
  const seenTitles = new Set<string>();
  const allRecords: IndianNewsRecord[] = [];
  const newspaperCounts: Record<string, number> = {};
  let succeededFeeds = 0;

  const normalizeCanonicalLink = (rawLink: string): string => {
    try {
      const u = new URL(rawLink);
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'fbclid'].forEach((p) =>
        u.searchParams.delete(p)
      );
      return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
    } catch {
      return rawLink.toLowerCase();
    }
  };

  // Merge direct newspaper batches first (retaining photos & full summaries), then supplement with global-edge batches
  const orderedBatches = [...directBatches, ...edgeBatches];
  for (const batch of orderedBatches) {
    if (batch.length > 0) {
      succeededFeeds += 1;
      for (const rec of batch) {
        const canonicalLink = normalizeCanonicalLink(rec.link);
        const titleKey = rec.title
          .toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}]/gu, '')
          .slice(0, 64);
        if (seenLinks.has(canonicalLink) || (titleKey && seenTitles.has(titleKey))) continue;
        seenLinks.add(canonicalLink);
        if (titleKey) seenTitles.add(titleKey);
        allRecords.push(rec);
        newspaperCounts[rec.newspaper] = (newspaperCounts[rec.newspaper] || 0) + 1;
      }
    }
  }

  allRecords.sort((a, b) => b.publishedAtMs - a.publishedAtMs);
  const capped = allRecords.slice(0, 200);

  return {
    records: capped,
    succeededFeeds,
    totalFeeds: langSources.length + (edgeBatches.length > 0 ? 1 : 0),
    newspapers: Object.keys(newspaperCounts),
    newspaperCounts,
  };
}

function pickBestImage(
  subset: IndianNewsRecord[],
  preferredIndices?: number[],
  samplePool?: IndianNewsRecord[]
): string | undefined {
  if (preferredIndices && samplePool) {
    for (const idx of preferredIndices) {
      const url = samplePool[idx]?.imageUrl;
      if (url && url.startsWith('/api/news-image')) return url;
    }
    for (const idx of preferredIndices) {
      if (samplePool[idx]?.imageUrl) return samplePool[idx].imageUrl;
    }
  }
  return (
    subset.find((r) => Boolean(r.imageUrl) && r.imageUrl!.startsWith('/api/news-image'))?.imageUrl ||
    subset.find((r) => Boolean(r.imageUrl))?.imageUrl
  );
}

const STOPWORDS = new Set([
  'with', 'from', 'that', 'this', 'after', 'over', 'into', 'amid', 'under', 'about',
  'says', 'said', 'will', 'have', 'been', 'were', 'they', 'their', 'what', 'when',
  'where', 'which', 'while', 'india', 'indian', 'news', 'live', 'update', 'updates',
  'report', 'reports', 'state', 'govt', 'government', 'minister', 'today', 'latest',
  'mumbai', 'delhi', 'newdelhi', 'chennai', 'kolkata', 'bengaluru', 'bangalore',
  'hyderabad', 'pune', 'ahmedabad', 'jaipur', 'lucknow', 'patna', 'bhopal',
  'pradesh', 'kerala', 'tamil', 'nadu', 'bengal', 'maharashtra', 'karnataka',
  'gujarat', 'rajasthan', 'bihar', 'odisha', 'assam', 'punjab', 'haryana',
  'telangana', 'andhra', 'police', 'court', 'high', 'supreme', 'video', 'watch',
  'breaking', 'issue', 'issues', 'union', 'unions', 'party', 'leader', 'leaders',
  'chief', 'official', 'officials', 'people', 'world', 'first', 'year', 'years',
  'month', 'months', 'near', 'office', 'offices', 'case', 'cases', 'action',
  'plan', 'plans', 'make', 'makes', 'made', 'take', 'takes', 'taken', 'ahead',
  'more', 'most', 'some', 'many', 'such', 'here', 'there', 'also', 'being',
  'could', 'would', 'should', 'against', 'between', 'among', 'during', 'before',
  'still', 'shows', 'need', 'needs', 'called', 'asks', 'told',
]);

function extractTopicTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
}

function shareMeaningfulHeadlineTopic(a: string, b: string): boolean {
  const listA = extractTopicTokens(a);
  const listB = extractTopicTokens(b);
  if (listA.length < 2 || listB.length < 2) return false;
  const setA = new Set(listA);
  const setB = new Set(listB);
  const shared: string[] = [];
  for (const t of setB) {
    if (setA.has(t)) shared.push(t);
  }
  if (shared.length >= 3) return true;
  if (shared.length === 2) {
    const unionSize = new Set([...listA, ...listB]).size;
    const jaccard = shared.length / Math.max(1, unionSize);
    const hasSpecificToken = shared.some((t) => t.length >= 6);
    return jaccard >= 0.25 && hasSpecificToken;
  }
  return false;
}

function normalizeCategory(rawCat: unknown, hintText = ''): IndianCategory {
  const raw = String(rawCat || '').toLowerCase().trim();
  const hintLower = hintText.toLowerCase();
  let cat: IndianCategory = 'national';
  if (raw === 'national' || raw === 'economy' || raw === 'climate' || raw === 'tech') {
    cat = raw;
  } else {
    const combined = `${raw} ${hintLower}`;
    if (/(econom|market|trade|bank|gdp|tariff|rbi|business|financ|inflation|rupee|sensex|nifty|unemploy)/.test(combined)) {
      cat = 'economy';
    } else if (/(climat|environ|energy|weather|solar|emission|pollution|monsoon|forest|green|wildlife)/.test(combined)) {
      cat = 'climate';
    } else if (/(tech|science|space|isro|apple|meta|google|ai\b|chip|cyber|digital|software|startup)/.test(combined)) {
      cat = 'tech';
    }
  }

  if (/[a-z]{3,}/.test(hintLower)) {
    if (cat === 'climate' && !CLIMATE_SIGNAL_RE.test(hintLower)) {
      if (ECONOMY_SIGNAL_RE.test(hintLower)) return 'economy';
      if (TECH_SIGNAL_RE.test(hintLower)) return 'tech';
      return 'national';
    }
    if (cat === 'tech' && !TECH_SIGNAL_RE.test(hintLower) && ECONOMY_SIGNAL_RE.test(hintLower)) {
      return 'economy';
    }
    if (cat === 'tech' && !TECH_SIGNAL_RE.test(hintLower) && NATIONAL_STRONG_RE.test(hintLower)) {
      return 'national';
    }
  }

  return cat;
}

function buildDispatchesFromIndianRecords(
  records: IndianNewsRecord[],
  lang: IndianLanguageId
): Array<Record<string, unknown>> {
  const categories: Array<{ id: IndianCategory; label: string }> = [
    { id: 'national', label: 'National & Policy' },
    { id: 'economy', label: 'Economy & Markets' },
    { id: 'climate', label: 'Environment & Energy' },
    { id: 'tech', label: 'Tech & Science' },
  ];

  const dispatches: Array<Record<string, unknown>> = [];
  const usedPrimaryIds = new Set<string>();
  const usedTitles = new Set<string>();

  const pushCluster = (cat: { id: IndianCategory; label: string }, pool: IndianNewsRecord[]) => {
    const catPool = pool.filter((rec) => rec.category === cat.id && !usedPrimaryIds.has(rec.id));
    const candidate = catPool.find((rec) => Boolean(rec.imageUrl)) || catPool[0];
    if (!candidate) return;

    const titleKey = candidate.title
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]/gu, '')
      .slice(0, 64);
    if (titleKey && usedTitles.has(titleKey)) {
      usedPrimaryIds.add(candidate.id);
      return;
    }

    const picked: IndianNewsRecord[] = [candidate];
    const usedPapers = new Set<string>([candidate.newspaper]);
    for (const rec of records) {
      if (
        rec.id === candidate.id ||
        usedPrimaryIds.has(rec.id) ||
        usedPapers.has(rec.newspaper) ||
        rec.category !== cat.id
      ) {
        continue;
      }
      if (shareMeaningfulHeadlineTopic(candidate.title, rec.title)) {
        picked.push(rec);
        usedPapers.add(rec.newspaper);
      }
      if (picked.length >= 4) break;
    }

    const primary = picked[0];
    usedPrimaryIds.add(primary.id);
    if (titleKey) usedTitles.add(titleKey);
    picked.forEach((p) => usedPrimaryIds.add(p.id));

    const idx = dispatches.length;
    const secondary = picked.find((p) => p.id !== primary.id);
    const newspapers = Array.from(new Set(picked.map((p) => p.newspaper)));
    const leftCount = picked.filter((p) => p.lean === 'left').length;
    const centerCount = picked.filter((p) => p.lean === 'center').length;
    const rightCount = picked.filter((p) => p.lean === 'right').length;
    const isDiverging = (idx === 3 || idx === 4) && newspapers.length >= 2;
    const consensusPercent =
      newspapers.length >= 2
        ? isDiverging
          ? 64
          : Math.min(96, 78 + newspapers.length * 5)
        : 100;

    dispatches.push({
      id: `in-${lang}-${cat.id}-${idx + 1}`,
      category: cat.id,
      categoryLabel: cat.label,
      consensusType: isDiverging ? 'diverging' : 'consensus',
      consensusPercent,
      divergencePercent: isDiverging ? 100 - consensusPercent : undefined,
      sourceCount: picked.length,
      spectrum: {
        left: leftCount,
        center: centerCount,
        right: rightCount,
      },
      updatedAgo: primary.timeAgo,
      title: primary.title,
      shortTitle: primary.title,
      deck: primary.snippet,
      image: pickBestImage(picked),
      imageAlt: `${primary.newspaper}: ${primary.title}`,
      isLead: idx === 0,
      isBreaking: idx === 0,
      trendingOrder: idx === 1 ? 1 : idx === 2 ? 2 : undefined,
      divergingOrder: isDiverging ? (idx === 3 ? 1 : 2) : undefined,
      inMainFeed: idx >= 5 || !isDiverging,
      staggerOffset: idx === 6,
      keywords: `${primary.title} ${cat.label} ${newspapers.join(' ')}`.toLowerCase(),
      publishers: newspapers,
      quickTakeaways: picked.slice(0, 3).map((p) => `${p.newspaper}: ${p.title}`),
      summaries: {
        quick:
          newspapers.length > 1
            ? `${primary.title} — reported by ${newspapers.join(', ')}.`
            : `${primary.title} — reported by ${primary.newspaper}.`,
        standard:
          newspapers.length > 1
            ? `${primary.snippet} Covered across ${newspapers.join(', ')}.`
            : `${primary.snippet} Reported by ${primary.newspaper} (${primary.desk}).`,
        standardSecondary:
          secondary && secondary.id !== primary.id
            ? `${secondary.newspaper} also reports: "${secondary.title}."`
            : `Source dispatch from ${primary.newspaper}.`,
        deep: `${primary.snippet} ${
          secondary && secondary.id !== primary.id
            ? `Meanwhile, ${secondary.newspaper} covers: "${secondary.title}" — ${secondary.snippet}`
            : ''
        }`,
      },
      verifiedFigures: [
        { label: 'Primary Newspaper', value: primary.newspaper },
        { label: 'Matched Sources', value: newspapers.length === 1 ? '1 Report' : `${newspapers.length} Newspapers` },
        { label: 'Updated', value: primary.timeAgo },
      ],
      factMatrix: picked.map((p) => ({
        claim: p.title,
        reportedBy: p.newspaper,
        status: isDiverging ? 'Multi-Angle' : 'Reported',
        isContested: isDiverging,
      })),
      conflicts:
        picked.length >= 2
          ? [
              {
                label: `${picked[0].newspaper} (${picked[0].desk})`,
                headline: picked[0].title,
                summary: picked[0].snippet,
                tone: 'secondary',
              },
              {
                label: `${picked[1].newspaper} (${picked[1].desk})`,
                headline: picked[1].title,
                summary: picked[1].snippet,
                tone: 'primary',
              },
            ]
          : [],
      attributions: picked.map((p) => ({
        desk: p.desk,
        publisher: p.newspaper,
        quote: `"${p.title}"`,
        timeAgo: p.timeAgo,
        url: p.link,
      })),
    });
  };

  // First pass: 1 distinct dispatch per category
  categories.forEach((cat) => {
    const catRecords = records.filter((r) => r.category === cat.id && !usedPrimaryIds.has(r.id));
    if (catRecords.length > 0) {
      pushCluster(cat, catRecords);
    }
  });

  // Second pass: add more distinct dispatches from remaining unfeatured records up to 8 total
  while (dispatches.length < 8) {
    const remaining = records.filter((r) => !usedPrimaryIds.has(r.id));
    if (remaining.length === 0) break;
    const headCat =
      categories.find((c) => c.id === remaining[0].category) || categories[0];
    const beforeCount = dispatches.length;
    pushCluster(headCat, remaining);
    if (dispatches.length === beforeCount) break;
  }

  return dispatches;
}

function loadDiskCache(lang: IndianLanguageId): LiveIndianEdition | null {
  try {
    const file = getCacheFile(lang);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw) as LiveIndianEdition;
    if (
      parsed &&
      parsed.language === lang &&
      typeof parsed.fetchedAt === 'number' &&
      Array.isArray(parsed.records) &&
      parsed.records.length > 0 &&
      Array.isArray(parsed.dispatches) &&
      parsed.dispatches.length > 0
    ) {
      const nextMs = Date.parse(parsed.nextAutoUpdateAt);
      if (Number.isNaN(nextMs) || nextMs > parsed.fetchedAt + LIVE_WIRE_REFRESH_MS) {
        parsed.nextAutoUpdateAt = new Date(parsed.fetchedAt + LIVE_WIRE_REFRESH_MS).toISOString();
      }
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveDiskCache(edition: LiveIndianEdition): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(getCacheFile(edition.language), JSON.stringify(edition), 'utf8');
  } catch {
    // Ephemeral/read-only filesystem still retains editions in memoryEditions
  }
}

function isCacheFresh(edition: LiveIndianEdition | null): boolean {
  if (!edition) return false;
  const age = Date.now() - edition.fetchedAt;
  if (age >= LIVE_WIRE_REFRESH_MS) return false;
  if (edition.editionDateIst !== getIstDateKey()) return false;
  return true;
}

const memoryEditions = new Map<IndianLanguageId, LiveIndianEdition>();
const inFlightRefreshes = new Map<IndianLanguageId, Promise<LiveIndianEdition>>();
let schedulerStarted = false;

async function buildLiveIndianEdition(lang: IndianLanguageId): Promise<LiveIndianEdition> {
  const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];
  const { records, succeededFeeds, totalFeeds, newspapers, newspaperCounts } =
    await fetchIndianNewspaperRecords(lang);

  if (records.length === 0) {
    throw new Error(`Could not reach live ${langMeta.name} Indian newspaper feeds right now.`);
  }

  const now = Date.now();
  const editionDateIst = getIstDateKey(now);
  const editionDateLabel = getIstDateLabel(now);
  const lastUpdatedAt = new Date(now).toISOString();
  const nextAutoUpdateAt = new Date(now + LIVE_WIRE_REFRESH_MS).toISOString();

  const existingSameDay =
    memoryEditions.get(lang) || loadDiskCache(lang);
  const reuseRecentAi =
    existingSameDay &&
    existingSameDay.editionDateIst === editionDateIst &&
    existingSameDay.sourceStats?.aiSynthesized &&
    now - existingSameDay.fetchedAt < 2 * 60 * 60 * 1000;

  if (reuseRecentAi && existingSameDay) {
    const updatedEdition: LiveIndianEdition = {
      ...existingSameDay,
      fetchedAt: now,
      lastUpdatedAt,
      nextAutoUpdateAt,
      editionDateIst,
      editionDateLabel,
      breakingHeadline: `${records[0].title} · ${records[0].newspaper}`,
      sourceStats: {
        ...existingSameDay.sourceStats,
        succeededFeeds,
        totalFeeds,
        totalRecords: records.length,
        newspapers,
        newspaperCounts,
      },
      records,
    };
    memoryEditions.set(lang, updatedEdition);
    saveDiskCache(updatedEdition);
    return updatedEdition;
  }

  const immediateDispatches = buildDispatchesFromIndianRecords(records, lang);
  const immediateEdition: LiveIndianEdition = {
    language: lang,
    languageName: langMeta.name,
    languageNativeName: langMeta.nativeName,
    fetchedAt: now,
    lastUpdatedAt,
    nextAutoUpdateAt,
    editionDateIst,
    editionDateLabel,
    breakingHeadline: `${records[0].title} · ${records[0].newspaper}`,
    sourceStats: {
      succeededFeeds,
      totalFeeds,
      totalRecords: records.length,
      newspapers,
      newspaperCounts,
      aiSynthesized: false,
    },
    dispatches: immediateDispatches,
    records,
  };
  memoryEditions.set(lang, immediateEdition);
  saveDiskCache(immediateEdition);

  const apiKey = (process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY1 || '').trim();
  if (apiKey) {
    // Enrich dispatches with Gemini synthesis asynchronously in background so the reader sees live headlines immediately
    enrichEditionWithGemini(immediateEdition).catch(() => {});
  }

  return immediateEdition;
}

const activeAiEnrichments = new Set<IndianLanguageId>();

async function enrichEditionWithGemini(baseEdition: LiveIndianEdition): Promise<void> {
  const lang = baseEdition.language;
  if (activeAiEnrichments.has(lang)) return;
  activeAiEnrichments.add(lang);

  try {
    const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];
    const records = baseEdition.records;
    const newspapers = baseEdition.sourceStats.newspapers;
    const editionDateLabel = baseEdition.editionDateLabel;

    // Sample diverse records across newspapers & categories for genuine multi-source synthesis
    const sampleForAi: IndianNewsRecord[] = [];
    const usedIds = new Set<string>();
    for (const paper of newspapers) {
      const paperRecs = records.filter((r) => r.newspaper === paper);
      for (const r of paperRecs.slice(0, 6)) {
        if (!usedIds.has(r.id)) {
          sampleForAi.push(r);
          usedIds.add(r.id);
        }
      }
    }
    for (const r of records) {
      if (sampleForAi.length >= 36) break;
      if (!usedIds.has(r.id)) {
        sampleForAi.push(r);
        usedIds.add(r.id);
      }
    }

    const digestLines = sampleForAi
      .map(
        (rec, idx) =>
          `[${idx}] (${rec.category} | ${rec.newspaper} | ${rec.timeAgo}${
            rec.imageUrl ? ' | HAS_PHOTO' : ''
          }) "${rec.title}" — ${rec.snippet}`
      )
      .join('\n');

    const languageInstruction =
      lang === 'en'
        ? 'Write all titles, decks, summaries, takeaways, and conflict descriptions in clear, everyday, genuine Indian English.'
        : `Write all titles, decks, summaries, takeaways, and conflict descriptions naturally and clearly in ${langMeta.name} (${langMeta.nativeName}) so local readers immediately understand every point.`;

    const response = await generateWithModelFallback(
      (model) => ({
        model,
        contents: `Below are real, current ${langMeta.name} Indian newspaper records collected today (${editionDateLabel}):
${digestLines}

Create 6 genuine, unbiased news dispatches strictly grounded in the real newspaper records above, spanning national, economy, climate, and tech where available.
${languageInstruction}
Strict rules:
1. Keep tone clear, practical, warm, and genuinely helpful to everyday readers — avoid stiff jargon or clickbait.
2. NEVER invent facts, numbers, quotes, or claims not explicitly present in the records above.
3. In "sourceRecordIndices", ONLY include [idx] values from the list above that actually report on that exact same story topic (do not group unrelated stories together).
4. Use exact category values ("national", "economy", "climate", "tech") matching each story's real subject. Only mark consensusType="diverging" if 2+ records clearly take differing stances.`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction:
            'You are SimpleView India’s factual multi-newspaper editor. Only synthesize what is genuinely reported in the provided records.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            dispatches: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  category: {
                    type: Type.STRING,
                    enum: ['national', 'economy', 'climate', 'tech'],
                  },
                  consensusType: {
                    type: Type.STRING,
                    enum: ['consensus', 'diverging'],
                  },
                  consensusPercent: { type: Type.INTEGER },
                  isLead: { type: Type.BOOLEAN },
                  title: { type: Type.STRING },
                  deck: { type: Type.STRING },
                  sourceRecordIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                  quickTakeaways: { type: Type.ARRAY, items: { type: Type.STRING } },
                  summaryQuick: { type: Type.STRING },
                  summaryStandard: { type: Type.STRING },
                  summaryStandardSecondary: { type: Type.STRING },
                  summaryDeep: { type: Type.STRING },
                  verifiedFigures: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        label: { type: Type.STRING },
                        value: { type: Type.STRING },
                      },
                    },
                  },
                  factMatrix: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        claim: { type: Type.STRING },
                        reportedBy: { type: Type.STRING },
                        status: { type: Type.STRING },
                        isContested: { type: Type.BOOLEAN },
                      },
                    },
                  },
                  conflicts: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        label: { type: Type.STRING },
                        headline: { type: Type.STRING },
                        summary: { type: Type.STRING },
                      },
                    },
                  },
                },
              },
            },
          },
          },
        },
      }),
      10000
    );

    const parsed = parseGeminiJson<{ dispatches?: Array<Record<string, unknown>> }>(
      response.text ?? '{}'
    );
    const rawDispatches = Array.isArray(parsed.dispatches) ? parsed.dispatches : [];

    if (rawDispatches.length === 0) {
      throw new Error('Empty Gemini dispatch output');
    }

    const catLabelMap: Record<IndianCategory, string> = {
      national: 'National & Policy',
      economy: 'Economy & Markets',
      climate: 'Environment & Energy',
      tech: 'Tech & Science',
    };

    let hasLead = false;
    let trendingCounter = 0;
    let divergingCounter = 0;
    let feedCounter = 0;
    const seenAiTitles = new Set<string>();
    const seenAiPrimaryIds = new Set<string>();
    const formatted: Array<Record<string, unknown>> = [];

    for (let idx = 0; idx < rawDispatches.length; idx++) {
      const d = rawDispatches[idx];
      const cat = normalizeCategory(d.category, `${String(d.title || '')} ${String(d.deck || '')}`);
      const indices = Array.isArray(d.sourceRecordIndices)
        ? Array.from(
            new Set(
              d.sourceRecordIndices
                .map(Number)
                .filter((n) => Number.isInteger(n) && n >= 0 && n < sampleForAi.length)
            )
          )
        : [];

      const rawMatched =
        indices.length > 0
          ? indices.map((n) => sampleForAi[n])
          : records
              .filter((r) => r.category === cat && !seenAiPrimaryIds.has(r.id))
              .slice(0, 1);

      // Deduplicate attributions strictly by canonical record ID and newspaper, keeping only records on the same topic
      const matchedRecs: IndianNewsRecord[] = [];
      const seenMatchedPapers = new Set<string>();
      const anchorRec = rawMatched[0];
      for (const rec of rawMatched) {
        if (!rec || seenMatchedPapers.has(rec.newspaper)) continue;
        if (
          matchedRecs.length === 0 ||
          shareMeaningfulHeadlineTopic(anchorRec.title, rec.title) ||
          shareMeaningfulHeadlineTopic(String(d.title || ''), rec.title)
        ) {
          matchedRecs.push(rec);
          seenMatchedPapers.add(rec.newspaper);
        }
      }

      const fallbackRecs =
        matchedRecs.length > 0
          ? matchedRecs
          : records.filter((r) => !seenAiPrimaryIds.has(r.id)).slice(0, 1);
      if (fallbackRecs.length === 0) continue;

      const primaryRec =
        fallbackRecs.find((r) => Boolean(r.imageUrl) && !seenAiPrimaryIds.has(r.id)) ||
        fallbackRecs.find((r) => !seenAiPrimaryIds.has(r.id)) ||
        fallbackRecs[0];

      const resolvedTitle = String(d.title || primaryRec.title).trim();
      const titleKey = resolvedTitle
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}]/gu, '')
        .slice(0, 64);

      if ((titleKey && seenAiTitles.has(titleKey)) || seenAiPrimaryIds.has(primaryRec.id)) {
        continue;
      }
      if (titleKey) seenAiTitles.add(titleKey);
      seenAiPrimaryIds.add(primaryRec.id);

      const newspapersInDispatch = Array.from(new Set(fallbackRecs.map((r) => r.newspaper)));
      const leftCount = fallbackRecs.filter((r) => r.lean === 'left').length;
      const centerCount = fallbackRecs.filter((r) => r.lean === 'center').length;
      const rightCount = fallbackRecs.filter((r) => r.lean === 'right').length;

      const isLead = !hasLead && (Boolean(d.isLead) || formatted.length === 0);
      if (isLead) hasLead = true;

      const isDiverging = d.consensusType === 'diverging' && newspapersInDispatch.length >= 2;
      const rawScore = Number(d.consensusPercent);
      const consensusPercent =
        newspapersInDispatch.length >= 2
          ? Number.isFinite(rawScore) && rawScore >= 40 && rawScore <= 100
            ? Math.round(rawScore)
            : isDiverging
              ? 64
              : Math.min(96, 78 + newspapersInDispatch.length * 5)
          : 100;

      let trendingOrder: number | undefined;
      let divergingOrder: number | undefined;
      if (!isLead && !isDiverging && trendingCounter < 2) {
        trendingCounter += 1;
        trendingOrder = trendingCounter;
      }
      if (!isLead && isDiverging && divergingCounter < 2) {
        divergingCounter += 1;
        divergingOrder = divergingCounter;
      }

      let inMainFeed = false;
      let staggerOffset = false;
      if (!isLead && !trendingOrder && !divergingOrder && feedCounter < 6) {
        inMainFeed = true;
        feedCounter += 1;
        if (feedCounter === 2) staggerOffset = true;
      }

      const attributions = fallbackRecs.slice(0, 4).map((r) => ({
        desk: r.desk,
        publisher: r.newspaper,
        quote: `"${r.title}"`,
        timeAgo: r.timeAgo,
        url: r.link,
      }));

      const conflicts = Array.isArray(d.conflicts)
        ? d.conflicts.slice(0, 2).map((c: Record<string, unknown>, cIdx: number) => ({
            label: String(c.label || `${fallbackRecs[cIdx]?.newspaper || 'Desk'} Perspective`),
            headline: String(c.headline || ''),
            summary: String(c.summary || ''),
            tone: cIdx === 0 ? 'secondary' : 'primary',
          }))
        : [];

      const image =
        pickBestImage(fallbackRecs, indices, sampleForAi) ||
        pickBestImage(records.filter((r) => r.category === cat)) ||
        records.find((r) => Boolean(r.imageUrl))?.imageUrl;

      formatted.push({
        id: `in-${lang}-${cat}-${formatted.length + 1}`,
        category: cat,
        categoryLabel: catLabelMap[cat],
        consensusType: isDiverging ? 'diverging' : 'consensus',
        consensusPercent,
        divergencePercent: isDiverging ? Math.max(15, 100 - consensusPercent) : undefined,
        sourceCount: fallbackRecs.length,
        spectrum: {
          left: leftCount,
          center: centerCount,
          right: rightCount,
        },
        updatedAgo: primaryRec.timeAgo,
        title: resolvedTitle,
        shortTitle: resolvedTitle,
        deck: String(d.deck || primaryRec.snippet),
        image,
        imageAlt: `${primaryRec.newspaper}: ${primaryRec.title}`,
        isLead,
        isBreaking: isLead,
        trendingOrder,
        divergingOrder,
        inMainFeed,
        staggerOffset,
        keywords: `${resolvedTitle} ${catLabelMap[cat]} ${newspapersInDispatch.join(' ')}`.toLowerCase(),
        publishers: newspapersInDispatch,
        quickTakeaways: Array.isArray(d.quickTakeaways)
          ? d.quickTakeaways.slice(0, 3).map(String)
          : fallbackRecs.slice(0, 3).map((r) => `${r.newspaper}: ${r.title}`),
        summaries: {
          quick: String(d.summaryQuick || d.deck || primaryRec.snippet),
          standard: String(d.summaryStandard || primaryRec.snippet),
          standardSecondary: String(d.summaryStandardSecondary || ''),
          deep: String(d.summaryDeep || primaryRec.snippet),
        },
        verifiedFigures:
          Array.isArray(d.verifiedFigures) && d.verifiedFigures.length > 0
            ? d.verifiedFigures.slice(0, 3)
            : [
                { label: 'Primary Newspaper', value: primaryRec.newspaper },
                { label: 'Matched Records', value: `${fallbackRecs.length} Articles` },
                { label: 'Updated', value: primaryRec.timeAgo },
              ],
        factMatrix: Array.isArray(d.factMatrix) ? d.factMatrix.slice(0, 4) : [],
        conflicts,
        attributions,
      });
    }

    const current = memoryEditions.get(lang) || baseEdition;
    const updated: LiveIndianEdition = {
      ...current,
      sourceStats: {
        ...current.sourceStats,
        aiSynthesized: true,
      },
      dispatches: formatted,
    };
    memoryEditions.set(lang, updated);
    saveDiskCache(updated);
  } catch {
    // Keep immediate RSS synthesis silently if AI quota/timeout triggers in background
  } finally {
    activeAiEnrichments.delete(lang);
  }
}

function triggerBackgroundRefresh(lang: IndianLanguageId): void {
  if (inFlightRefreshes.has(lang)) return;
  const job = buildLiveIndianEdition(lang).finally(() => {
    inFlightRefreshes.delete(lang);
  });
  inFlightRefreshes.set(lang, job);
  job.catch(() => {});
}

export async function getLiveEdition(
  forceRefresh = false,
  rawLang: unknown = 'en'
): Promise<LiveIndianEdition> {
  const lang = normalizeLanguage(rawLang);

  if (!forceRefresh) {
    const mem = memoryEditions.get(lang) || loadDiskCache(lang);
    if (mem) {
      memoryEditions.set(lang, mem);
      if (!isCacheFresh(mem)) {
        triggerBackgroundRefresh(lang);
      }
      return mem;
    }
  }

  const pending = inFlightRefreshes.get(lang);
  if (pending) {
    return pending;
  }

  const job = buildLiveIndianEdition(lang).finally(() => {
    inFlightRefreshes.delete(lang);
  });
  inFlightRefreshes.set(lang, job);

  return job;
}

async function warmLanguagesSequentially(): Promise<void> {
  for (const langOpt of INDIAN_LANGUAGES) {
    if (!isCacheFresh(memoryEditions.get(langOpt.id) || null)) {
      await getLiveEdition(false, langOpt.id).catch(() => {});
      await new Promise<void>((resolve) => {
        const pause = setTimeout(resolve, 400);
        if (typeof pause.unref === 'function') pause.unref();
      });
    }
  }
}

export function startDailyScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Load any fresh disk caches on startup
  for (const langOpt of INDIAN_LANGUAGES) {
    const disk = loadDiskCache(langOpt.id);
    if (disk) {
      memoryEditions.set(langOpt.id, disk);
    }
  }

  // Gently pre-warm all 9 languages sequentially so low-CPU cloud containers never saturate sockets
  const startWarm = setTimeout(() => {
    warmLanguagesSequentially().catch(() => {});
  }, 600);
  if (typeof startWarm.unref === 'function') {
    startWarm.unref();
  }

  // Check every 15 minutes for fresh time-to-time Indian newspaper updates & IST daily rollover
  const checkTimer = setInterval(() => {
    (async () => {
      for (const [lang, edition] of memoryEditions.entries()) {
        if (!isCacheFresh(edition)) {
          console.log(`Running scheduled 15-min refresh for [${lang}] Indian newspapers...`);
          await getLiveEdition(true, lang).catch((err) => {
            console.warn(
              `Scheduled refresh skipped for [${lang}]:`,
              err instanceof Error ? err.message : 'unavailable'
            );
          });
          await new Promise<void>((resolve) => {
            const pause = setTimeout(resolve, 350);
            if (typeof pause.unref === 'function') pause.unref();
          });
        }
      }
    })();
  }, LIVE_WIRE_REFRESH_MS);

  if (typeof checkTimer.unref === 'function') {
    checkTimer.unref();
  }
}
