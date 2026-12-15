import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ThinkingLevel, Type } from '@google/genai';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import {
  generateTtsWithFallback,
  generateWithModelFallback,
  getResolvedGeminiKey,
} from './server/geminiClient.ts';
import {
  ALLOWED_ARTICLE_HOSTS,
  ALLOWED_IMAGE_HOSTS,
  getLiveEdition,
  INDIAN_LANGUAGES,
  normalizeLanguage,
  startDailyScheduler,
} from './server/rssAggregator.ts';
import type { IndianLanguageId } from './server/rssAggregator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string }>();
const newsImageCache = new Map<string, { buffer: Buffer; mimeType: string; expiresAt: number }>();
const topicImageCache = new Map<string, { buffer: Buffer; mimeType: string; expiresAt: number }>();

const IMAGE_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
};

function detectSafeImageMime(buf: Buffer, headerType: string): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
    return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(4, 8).toString('ascii') === 'ftyp' &&
    ['avif', 'avis', 'mif1', 'msf1'].includes(buf.subarray(8, 12).toString('ascii'))
  ) {
    return 'image/avif';
  }
  const lower = headerType.toLowerCase();
  if (lower.startsWith('image/') && !lower.includes('svg')) {
    return lower.split(';')[0].trim();
  }
  return null;
}

function parseGeminiJson<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new Error('Empty response received from editor model. Please try again.');
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        throw new Error('Editor returned an incomplete structured response. Please retry.');
      }
    }
    throw new Error('Editor returned an incomplete structured response. Please retry.');
  }
}

function getErrorStatusAndMessage(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : 'Unexpected server error.';
  if (msg.includes('GEMINI_API_KEY')) {
    return { status: 400, message: msg };
  }
  if (msg.includes('not configured')) {
    return { status: 503, message: msg };
  }
  if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('high demand')) {
    return { status: 503, message: 'AI news editor is temporarily busy (high demand). Please retry in a few seconds.' };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return { status: 429, message: 'API quota reached. Please check Settings > Secrets or try again shortly.' };
  }
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    return { status: 403, message: 'Please verify your Gemini API key in Settings > Secrets.' };
  }
  if (msg.includes('JSON')) {
    return { status: 502, message: 'Could not format the news summary cleanly. Please try again.' };
  }
  return { status: 500, message: msg };
}

function splitSpeechChunks(text: string, maxChunkChars = 185, maxChunks = 4): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < normalized.length && chunks.length < maxChunks) {
    const remaining = normalized.slice(cursor);
    if (remaining.length <= maxChunkChars) {
      chunks.push(remaining.trim());
      break;
    }

    const window = remaining.slice(0, maxChunkChars);
    let splitAt = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('। '),
      window.lastIndexOf('? '),
      window.lastIndexOf('! '),
      window.lastIndexOf('; '),
      window.lastIndexOf(', ')
    );
    if (splitAt < 40) {
      splitAt = window.lastIndexOf(' ');
    }
    if (splitAt < 20) {
      splitAt = maxChunkChars;
    } else {
      splitAt += 1;
    }

    const piece = remaining.slice(0, splitAt).trim();
    if (piece) chunks.push(piece);
    cursor += splitAt;
  }

  return chunks;
}

const INDIAN_NEURAL_VOICES: Record<IndianLanguageId, string> = {
  en: 'en-US-AvaMultilingualNeural',
  hi: 'hi-IN-SwaraNeural',
  te: 'te-IN-ShrutiNeural',
  ta: 'ta-IN-PallaviNeural',
  kn: 'kn-IN-SapnaNeural',
  ml: 'ml-IN-SobhanaNeural',
  mr: 'mr-IN-AarohiNeural',
  bn: 'bn-IN-TanishaaNeural',
  gu: 'gu-IN-DhwaniNeural',
};

function formatBroadcastSpeechText(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[<>{}[\]|~`^*_]/g, ' ')
    .replace(/\.{2,}/g, '. ')
    .replace(/।{2,}/g, '। ')
    .replace(/\s+([,.;:?!।])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

function escapeSsmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function synthesizeIndianNeuralVoiceMp3(
  text: string,
  lang: IndianLanguageId,
  timeoutMs = 8500
): Promise<{ audioBase64: string; mimeType: string }> {
  const voiceName = INDIAN_NEURAL_VOICES[lang] || INDIAN_NEURAL_VOICES.en;
  const ssmlSafeText = escapeSsmlText(text);
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: Math.min(timeoutMs, 6500),
    synthesisTimeoutMs: timeoutMs,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const synthesisPromise = (async () => {
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(ssmlSafeText, { rate: '+14%' });
      const chunks: Buffer[] = [];
      for await (const chunk of audioStream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const audioBuffer = Buffer.concat(chunks);
      if (audioBuffer.byteLength < 200) {
        throw new Error('Neural voice service returned empty audio.');
      }
      return {
        audioBase64: audioBuffer.toString('base64'),
        mimeType: 'audio/mpeg',
      };
    })();

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          tts.close();
        } catch {}
        reject(new Error('Indian neural voice synthesis timed out.'));
      }, timeoutMs);
    });

    return await Promise.race([synthesisPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    try {
      tts.close();
    } catch {}
  }
}

async function synthesizeRegionalVoiceMp3(
  text: string,
  lang: IndianLanguageId
): Promise<{ audioBase64: string; mimeType: string }> {
  const chunks = splitSpeechChunks(text, 185, 4);
  if (chunks.length === 0) {
    throw new Error('No text available to read aloud.');
  }

  const buffers = await Promise.all(
    chunks.map(async (chunk) => {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(chunk)}`;
      const resp = await fetch(ttsUrl, {
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
      });
      if (!resp.ok) {
        throw new Error(`Regional voice service returned HTTP ${resp.status}`);
      }
      const arr = Buffer.from(await resp.arrayBuffer());
      if (arr.byteLength < 100) {
        throw new Error('Regional voice service returned empty audio.');
      }
      return arr;
    })
  );

  return {
    audioBase64: Buffer.concat(buffers).toString('base64'),
    mimeType: 'audio/mpeg',
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (req, res) => {
    const geminiConfigured = Boolean(getResolvedGeminiKey());
    let geminiLiveOk: boolean | null = null;
    let geminiError: string | null = null;

    if (req.query.check === 'live') {
      if (!geminiConfigured) {
        geminiLiveOk = false;
        geminiError = 'GEMINI_API_KEY (or GEMINI_API_KEY1) is not present in runtime environment.';
      } else {
        try {
          await generateWithModelFallback(
            (model) => ({
              model,
              contents: 'Reply with OK',
            }),
            8000
          );
          geminiLiveOk = true;
        } catch (err) {
          geminiLiveOk = false;
          geminiError = getErrorStatusAndMessage(err).message;
        }
      }
    }

    res.json({
      geminiConfigured,
      geminiLiveOk,
      geminiError,
    });
  });

  app.get('/api/live-edition', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === 'true';
      const lang = normalizeLanguage(req.query.lang);
      const edition = await getLiveEdition(forceRefresh, lang);
      res.json(edition);
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.get('/api/news-image', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || rawUrl.length > 2000) {
      res.status(400).send('Invalid image URL.');
      return;
    }

    let target: URL;
    try {
      target = new URL(rawUrl);
    } catch {
      res.status(400).send('Malformed image URL.');
      return;
    }

    if (target.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.has(target.hostname.toLowerCase())) {
      res.status(403).send('Image host not in Indian press allowlist.');
      return;
    }

    const cachedImg = newsImageCache.get(rawUrl);
    if (cachedImg && cachedImg.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cachedImg.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(cachedImg.buffer);
      return;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const upstream = await fetch(target.toString(), {
        signal: controller.signal,
        redirect: 'manual',
        headers: IMAGE_FETCH_HEADERS,
      });
      clearTimeout(timer);

      let finalResponse = upstream;
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get('location');
        if (!loc) {
          res.status(502).send('Empty image redirect.');
          return;
        }
        const redirectUrl = new URL(loc, target);
        if (
          redirectUrl.protocol !== 'https:' ||
          !ALLOWED_IMAGE_HOSTS.has(redirectUrl.hostname.toLowerCase())
        ) {
          res.status(403).send('Blocked redirect outside Indian press allowlist.');
          return;
        }
        const controller2 = new AbortController();
        const timer2 = setTimeout(() => controller2.abort(), 4500);
        finalResponse = await fetch(redirectUrl.toString(), {
          signal: controller2.signal,
          redirect: 'error',
          headers: IMAGE_FETCH_HEADERS,
        });
        clearTimeout(timer2);
      }

      if (!finalResponse.ok) {
        res.status(502).send('Upstream image unavailable.');
        return;
      }

      const contentLen = Number(finalResponse.headers.get('content-length') || '0');
      if (contentLen > 8 * 1024 * 1024) {
        res.status(413).send('Image too large.');
        return;
      }

      const buffer = Buffer.from(await finalResponse.arrayBuffer());
      if (buffer.byteLength === 0 || buffer.byteLength > 8 * 1024 * 1024) {
        res.status(413).send('Invalid image payload.');
        return;
      }

      const contentType = finalResponse.headers.get('content-type') || '';
      const resolvedMime = detectSafeImageMime(buffer, contentType);
      if (!resolvedMime) {
        res.status(415).send('Upstream resource is not a supported image.');
        return;
      }

      if (newsImageCache.size >= 120) {
        const oldest = newsImageCache.keys().next().value;
        if (oldest) newsImageCache.delete(oldest);
      }
      newsImageCache.set(rawUrl, {
        buffer,
        mimeType: resolvedMime,
        expiresAt: Date.now() + 30 * 60 * 1000,
      });

      res.setHeader('Content-Type', resolvedMime);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    } catch {
      res.status(502).send('Failed to retrieve news photograph.');
    }
  });

  app.get('/api/topic-image', async (req, res) => {
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 180) : '';
    const rawLink = typeof req.query.link === 'string' ? req.query.link.trim() : '';
    const q = rawQ || 'India news headline';
    const cacheKey = `${rawLink}|${q}`;

    const cached = topicImageCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(cached.buffer);
      return;
    }

    const fetchVerifiedImage = async (imgUrl: string, timeoutMs = 4200): Promise<{ buffer: Buffer; mimeType: string } | null> => {
      try {
        const resp = await fetch(imgUrl, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: IMAGE_FETCH_HEADERS,
        });
        if (!resp.ok) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength < 1200 || buf.byteLength > 8 * 1024 * 1024) return null;
        const mimeType = detectSafeImageMime(buf, resp.headers.get('content-type') || '');
        if (!mimeType) return null;
        return { buffer: buf, mimeType };
      } catch {
        return null;
      }
    };

    let result: { buffer: Buffer; mimeType: string } | null = null;

    // 1. If an allowlisted direct Indian publisher article URL is provided, try resolving its real og:image
    if (rawLink) {
      try {
        const pageUrl = new URL(rawLink);
        if (
          (pageUrl.protocol === 'https:' || pageUrl.protocol === 'http:') &&
          ALLOWED_ARTICLE_HOSTS.has(pageUrl.hostname.toLowerCase())
        ) {
          const pageResp = await fetch(pageUrl.toString(), {
            signal: AbortSignal.timeout(2800),
            headers: {
              'User-Agent': IMAGE_FETCH_HEADERS['User-Agent'],
              Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
            },
          });
          if (pageResp.ok) {
            const html = (await pageResp.text()).slice(0, 260000);
            const ogMatch =
              html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
              html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/i)?.[1];
            if (ogMatch) {
              const resolvedOg = new URL(ogMatch.replace(/&amp;/g, '&'), pageUrl);
              if (resolvedOg.protocol === 'http:') resolvedOg.protocol = 'https:';
              if (resolvedOg.protocol === 'https:') {
                result = await fetchVerifiedImage(resolvedOg.toString(), 3200);
              }
            }
          }
        }
      } catch {
        // Fall through to headline image lookup
      }
    }

    // 2. Fetch relevant real news thumbnail matched strictly to the headline
    if (!result) {
      const cleanHeadline = q.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
      const shortQuery = cleanHeadline.split(' ').slice(0, 8).join(' ') || q;
      const thumbCandidates = [
        `https://tse2.mm.bing.net/th?q=${encodeURIComponent(shortQuery)}&w=800&h=450&c=7&rs=1&p=0`,
        `https://tse1.mm.bing.net/th?q=${encodeURIComponent(`${cleanHeadline.split(' ').slice(0, 4).join(' ')} news`)}&w=800&h=450&c=7&rs=1&p=0`,
      ];
      for (const candidateUrl of thumbCandidates) {
        result = await fetchVerifiedImage(candidateUrl, 4200);
        if (result) break;
      }
    }

    if (!result) {
      res.status(502).send('Relevant article image temporarily unavailable.');
      return;
    }

    if (topicImageCache.size >= 240) {
      const oldest = topicImageCache.keys().next().value;
      if (oldest) topicImageCache.delete(oldest);
    }
    topicImageCache.set(cacheKey, {
      buffer: result.buffer,
      mimeType: result.mimeType,
      expiresAt: Date.now() + 60 * 60 * 1000,
    });

    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(result.buffer);
  });

  app.post('/api/synthesize', async (req, res) => {
    try {
      const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
      const lang = normalizeLanguage(req.body?.lang);
      const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];

      if (!topic || topic.length < 2) {
        res.status(400).json({ error: 'Please provide a topic or headline to synthesize.' });
        return;
      }

      const edition = await getLiveEdition(false, lang);
      const qWords = topic
        .toLowerCase()
        .split(/\s+/)
        .filter((w: string) => w.length >= 2);

      let matchedRecords = edition.records
        .filter((r) => {
          const hay = `${r.title} ${r.snippet} ${r.newspaper} ${r.categoryLabel}`.toLowerCase();
          return hay.includes(topic.toLowerCase()) || qWords.some((w: string) => hay.includes(w));
        })
        .slice(0, 8);

      if (matchedRecords.length === 0 && lang !== 'en') {
        const enEdition = await getLiveEdition(false, 'en');
        matchedRecords = enEdition.records
          .filter((r) => {
            const hay = `${r.title} ${r.snippet} ${r.newspaper} ${r.categoryLabel}`.toLowerCase();
            return hay.includes(topic.toLowerCase()) || qWords.some((w: string) => hay.includes(w));
          })
          .slice(0, 8);
      }

      if (matchedRecords.length === 0) {
        res.status(404).json({
          error: `No verified records matching "${topic}" were found in today's Indian newspaper feeds. Try a keyword from current Indian headlines.`,
        });
        return;
      }

      const groundedContext = matchedRecords
        .map(
          (r, i) =>
            `[${i}] (${r.newspaper} | ${r.categoryLabel} | ${r.timeAgo}) "${r.title}" — ${r.snippet} | URL: ${r.link}`
        )
        .join('\n');

      const langNote =
        lang === 'en'
          ? 'Write in clear, natural, everyday Indian English.'
          : `Write all summary fields naturally in ${langMeta.name} (${langMeta.nativeName}).`;

      let raw = '';
      try {
        const response = await generateWithModelFallback(
          (model) => ({
            model,
            contents: `Synthesize an unbiased, genuine Indian newspaper dispatch strictly from ONLY these real fetched Indian press records matching "${topic}":
${groundedContext}

${langNote}
Keep the explanation clear, helpful, and direct. NEVER invent statistics, numbers, quotes, or URLs not directly present in the records above.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction:
                'You are SimpleView India, a factual multi-source news synthesis desk. Only cite the exact real URLs and facts provided.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  category: { type: Type.STRING, description: 'One of: national, economy, climate, tech' },
                  consensusType: { type: Type.STRING, description: 'Either consensus or diverging' },
                  consensusPercent: { type: Type.INTEGER },
                  title: { type: Type.STRING },
                  deck: { type: Type.STRING },
                  quickTakeaways: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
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
          }),
          12000
        );
        raw = (response.text ?? '').trim();
      } catch (aiErr) {
        const { status, message } = getErrorStatusAndMessage(aiErr);
        if (status === 400 || status === 403) {
          res.status(status).json({ error: message });
          return;
        }
        const lead = matchedRecords[0];
        const pubs = Array.from(new Set(matchedRecords.map((r) => r.newspaper)));
        raw = JSON.stringify({
          category: lead.category,
          consensusType: pubs.length > 1 ? 'consensus' : 'diverging',
          consensusPercent: pubs.length > 1 ? 82 : 68,
          title: lead.title,
          deck: matchedRecords
            .slice(0, 2)
            .map((r) => `${r.newspaper}: ${r.snippet || r.title}`)
            .join(' · '),
          quickTakeaways: matchedRecords.slice(0, 3).map((r) => `${r.newspaper}: ${r.title}`),
          summaryQuick: matchedRecords.map((r) => `${r.newspaper}: ${r.title}`).join(' '),
          summaryStandard: matchedRecords.map((r) => `${r.newspaper} reports: ${r.snippet || r.title}`).join(' '),
          summaryStandardSecondary: `Compiled directly from ${pubs.join(', ')}.`,
          summaryDeep: matchedRecords
            .map((r) => `${r.newspaper} (${r.timeAgo}): ${r.title}. ${r.snippet}`)
            .join('\n\n'),
          verifiedFigures: [],
          factMatrix: matchedRecords.slice(0, 4).map((r) => ({
            claim: r.title,
            reportedBy: r.newspaper,
            status: 'Reported in feed',
            isContested: false,
          })),
          conflicts: [],
        });
      }

      if (!raw) {
        res.status(502).json({ error: 'Empty response received from synthesis model. Please try again.' });
        return;
      }
      const parsed = parseGeminiJson<Record<string, unknown>>(raw);

      const catLabelMap: Record<'national' | 'economy' | 'climate' | 'tech', string> = {
        national: 'National & Policy',
        economy: 'Economy & Markets',
        climate: 'Environment & Energy',
        tech: 'Tech & Science',
      };
      const rawCat = String(parsed.category || matchedRecords[0].category).toLowerCase();
      const cat = (
        ['national', 'economy', 'climate', 'tech'].includes(rawCat)
          ? rawCat
          : matchedRecords[0].category
      ) as 'national' | 'economy' | 'climate' | 'tech';

      const primaryWithPhoto = matchedRecords.find((r) => Boolean(r.imageUrl)) || matchedRecords[0];
      const newspapers = Array.from(new Set(matchedRecords.map((r) => r.newspaper)));

      const dispatch = {
        id: `custom-${Date.now()}`,
        category: cat,
        categoryLabel: catLabelMap[cat],
        consensusType: parsed.consensusType === 'diverging' ? 'diverging' : 'consensus',
        consensusPercent: Math.min(98, Math.max(45, Number(parsed.consensusPercent) || 82)),
        divergencePercent:
          parsed.consensusType === 'diverging'
            ? Math.max(18, 100 - (Number(parsed.consensusPercent) || 58))
            : undefined,
        sourceCount: matchedRecords.length,
        spectrum: {
          left: matchedRecords.filter((r) => r.lean === 'left').length,
          center: matchedRecords.filter((r) => r.lean === 'center').length,
          right: matchedRecords.filter((r) => r.lean === 'right').length,
        },
        updatedAgo: primaryWithPhoto.timeAgo,
        title: parsed.title || primaryWithPhoto.title,
        shortTitle: parsed.title || primaryWithPhoto.title,
        deck: parsed.deck || primaryWithPhoto.snippet,
        image: primaryWithPhoto.imageUrl,
        imageAlt: `${primaryWithPhoto.newspaper}: ${primaryWithPhoto.title}`,
        inMainFeed: true,
        keywords: `${topic} ${parsed.title || ''} ${newspapers.join(' ')}`.toLowerCase(),
        publishers: newspapers,
        quickTakeaways: Array.isArray(parsed.quickTakeaways) ? parsed.quickTakeaways.slice(0, 3) : [],
        summaries: {
          quick: parsed.summaryQuick || parsed.deck || primaryWithPhoto.snippet,
          standard: parsed.summaryStandard || primaryWithPhoto.snippet,
          standardSecondary: parsed.summaryStandardSecondary || '',
          deep: parsed.summaryDeep || primaryWithPhoto.snippet,
        },
        verifiedFigures: Array.isArray(parsed.verifiedFigures) ? parsed.verifiedFigures.slice(0, 3) : [],
        factMatrix: Array.isArray(parsed.factMatrix) ? parsed.factMatrix.slice(0, 4) : [],
        conflicts: Array.isArray(parsed.conflicts)
          ? parsed.conflicts.slice(0, 2).map((c: { label?: string; headline?: string; summary?: string }, idx: number) => ({
              label: c.label || `${matchedRecords[idx]?.newspaper || 'Desk'} Perspective`,
              headline: c.headline || '',
              summary: c.summary || '',
              tone: idx === 0 ? 'secondary' : 'primary',
            }))
          : [],
        attributions: matchedRecords.slice(0, 4).map((r) => ({
          desk: r.desk,
          publisher: r.newspaper,
          quote: `"${r.title}"`,
          timeAgo: r.timeAgo,
          url: r.link,
        })),
      };

      res.json({ dispatch });
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/ask-news', async (req, res) => {
    try {
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      const lang = normalizeLanguage(req.body?.lang);
      const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];

      if (!question || question.length < 2) {
        res.status(400).json({ error: 'Please ask a question about today’s Indian news.' });
        return;
      }

      const edition = await getLiveEdition(false, lang);
      const qWords = question
        .toLowerCase()
        .split(/\s+/)
        .filter((w: string) => w.length >= 2);

      let matched = edition.records.filter((r) => {
        const hay = `${r.title} ${r.snippet} ${r.newspaper} ${r.categoryLabel}`.toLowerCase();
        return hay.includes(question.toLowerCase()) || qWords.some((w: string) => hay.includes(w));
      });

      if (matched.length < 3 && lang !== 'en') {
        const enEdition = await getLiveEdition(false, 'en');
        const enMatched = enEdition.records.filter((r) => {
          const hay = `${r.title} ${r.snippet} ${r.newspaper} ${r.categoryLabel}`.toLowerCase();
          return hay.includes(question.toLowerCase()) || qWords.some((w: string) => hay.includes(w));
        });
        matched = [...matched, ...enMatched];
      }

      // Prioritize matched records in the user's selected language; if asking a broad question, gather newest stories across active newspapers in that language
      let contextPool = matched;
      if (contextPool.length < 4) {
        const balanced: typeof edition.records = [];
        const seen = new Set(contextPool.map((r) => r.id));
        const byPaper = new Map<string, typeof edition.records>();
        for (const r of edition.records) {
          if (!byPaper.has(r.newspaper)) byPaper.set(r.newspaper, []);
          byPaper.get(r.newspaper)!.push(r);
        }
        for (let round = 0; round < 4; round++) {
          for (const list of byPaper.values()) {
            const candidate = list[round];
            if (candidate && !seen.has(candidate.id)) {
              seen.add(candidate.id);
              balanced.push(candidate);
            }
          }
        }
        contextPool = [...contextPool, ...balanced];
      }
      contextPool = contextPool.slice(0, 10);

      const contextText = contextPool
        .map(
          (r, i) =>
            `[${i + 1}] (${r.newspaper} · ${r.categoryLabel} · ${r.timeAgo}) "${r.title}" — ${r.snippet}`
        )
        .join('\n');

      const langInstruction =
        lang === 'en'
          ? 'Answer naturally in clear, plain, helpful Indian English.'
          : `Answer naturally, warmly, and clearly in ${langMeta.name} (${langMeta.nativeName}).`;

      let answerText = '';
      try {
        const response = await generateWithModelFallback(
          (model) => ({
            model,
            contents: `Today's live Indian newspaper records (${edition.editionDateLabel}):
${contextText}

Reader Question: "${question}"

${langInstruction}
Give a clear, genuine, common-sense answer (3–5 concise sentences) directly addressing the reader's question using ONLY verified details from the Indian newspaper records above. Mention which newspapers reported the key points. If the newspapers haven't reported on a specific detail asked about, honestly say what today's papers do cover without guessing.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction:
                'You are SimpleView India’s genuine news desk assistant. Speak like a thoughtful, honest human editor explaining real Indian newspaper coverage to a reader—clear, grounded, unbiased, never robotic or fabricated.',
            },
          }),
          12000
        );
        answerText = (response.text ?? '').trim();
      } catch (aiErr) {
        const { status, message } = getErrorStatusAndMessage(aiErr);
        if (status === 400 || status === 403) {
          res.status(status).json({ error: message });
          return;
        }
        const topSummaries = contextPool
          .slice(0, 3)
          .map((r) => `${r.newspaper}: "${r.title}" (${r.timeAgo}).`)
          .join(' ');
        answerText = topSummaries
          ? `Latest updates from ${langMeta.nativeName} newspapers: ${topSummaries}`
          : message;
      }

      res.json({
        answer: answerText,
        sources: contextPool.slice(0, 5).map((r) => ({
          newspaper: r.newspaper,
          title: r.title,
          timeAgo: r.timeAgo,
          link: r.link,
        })),
      });
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/verify-claim', async (req, res) => {
    try {
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      const articleTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const articleContext = typeof req.body?.context === 'string' ? req.body.context.trim() : '';
      const lang = normalizeLanguage(req.body?.lang);
      const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];

      if (!question) {
        res.status(400).json({ error: 'Please enter a claim or question to verify.' });
        return;
      }

      const langRule =
        lang === 'en'
          ? 'Respond in clear, genuine, everyday English.'
          : `Respond clearly and naturally in ${langMeta.name} (${langMeta.nativeName}).`;

      try {
        const response = await generateWithModelFallback(
          (model) => ({
            model,
            contents: `Article Title: ${articleTitle}
Newspaper Context: ${articleContext}

Reader Question / Claim to Examine: "${question}"

${langRule}
Provide a genuine, clear, everyday 2–4 sentence answer strictly grounded in the newspaper reporting above, separating confirmed facts from anything still unverified or debated.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction:
                'You are SimpleView India’s verification desk. Give honest, natural, common-sense answers strictly based on the cited reporting without guessing or hype.',
            },
          }),
          12000
        );
        res.json({ answer: (response.text ?? '').trim() });
      } catch (aiErr) {
        const { status, message } = getErrorStatusAndMessage(aiErr);
        if (status === 400 || status === 403) {
          res.status(status).json({ error: message });
          return;
        }
        const snippetSummary = articleContext.replace(/\s+/g, ' ').trim().slice(0, 280);
        res.json({
          answer: snippetSummary
            ? `Based directly on the cited report ("${articleTitle}"): ${snippetSummary}`
            : `Based directly on the reported headline: "${articleTitle}".`,
        });
      }
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/listen', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const lang = normalizeLanguage(req.body?.lang);
      const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];

      if (!rawText || rawText.length < 3) {
        res.status(400).json({ error: 'No news text provided to read aloud.' });
        return;
      }

      const spokenText = formatBroadcastSpeechText(rawText);
      if (!spokenText || spokenText.length < 2) {
        res.status(400).json({ error: 'No news text provided to read aloud.' });
        return;
      }

      const cacheKey = `v2-14:${lang}:${spokenText}`;
      const cached = ttsAudioCache.get(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      let payload: { audioBase64: string; mimeType: string } | null = null;

      try {
        payload = await synthesizeIndianNeuralVoiceMp3(spokenText, lang, 8500);
      } catch {
        payload = null;
      }

      if (!payload && getResolvedGeminiKey()) {
        try {
          payload = await generateTtsWithFallback(spokenText, langMeta.name, 9000);
        } catch {
          payload = null;
        }
      }

      if (!payload) {
        payload = await synthesizeRegionalVoiceMp3(spokenText, lang);
      }

      if (ttsAudioCache.size >= 60) {
        const oldestKey = ttsAudioCache.keys().next().value;
        if (oldestKey) ttsAudioCache.delete(oldestKey);
      }
      ttsAudioCache.set(cacheKey, payload);

      res.json(payload);
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/briefing', async (req, res) => {
    try {
      const topics = Array.isArray(req.body?.topics) ? req.body.topics : [];
      const windowLabel = typeof req.body?.windowLabel === 'string' ? req.body.windowLabel : '07:00 Morning Brief';
      const dispatches = Array.isArray(req.body?.dispatches) ? req.body.dispatches : [];
      const lang = normalizeLanguage(req.body?.lang);
      const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];

      if (dispatches.length === 0) {
        res.status(400).json({ error: 'Select at least one active topic in your watchlist first.' });
        return;
      }

      const digestInput = dispatches
        .map((d: { categoryLabel?: string; title?: string; deck?: string; consensusPercent?: number }) =>
          `- [${d.categoryLabel}] ${d.title} (${d.consensusPercent}% consensus): ${d.deck}`
        )
        .join('\n');

      const langRule =
        lang === 'en'
          ? 'Write in plain, genuine English.'
          : `Write naturally in ${langMeta.name} (${langMeta.nativeName}).`;

      try {
        const response = await generateWithModelFallback(
          (model) => ({
            model,
            contents: `Prepare a ${windowLabel} executive synthesis covering the reader's active Indian press watchlist (${topics.join(', ')}):
${digestInput}

${langRule}
Return a JSON object with a 1-sentence editorial lede and 3 clear, genuine takeaways for everyday readers.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction:
                'You are SimpleView India’s briefing editor. Write clear, genuine, unbiased takeaways strictly from the listed dispatches.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  lede: { type: Type.STRING },
                  bullets: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
              },
            },
          }),
          12000
        );

        const parsed = parseGeminiJson<{ lede?: string; bullets?: string[] }>(response.text ?? '{}');
        res.json({
          lede: parsed.lede || '',
          bullets: Array.isArray(parsed.bullets) ? parsed.bullets.slice(0, 3) : [],
        });
      } catch (aiErr) {
        const { status, message } = getErrorStatusAndMessage(aiErr);
        if (status === 400 || status === 403) {
          res.status(status).json({ error: message });
          return;
        }
        res.json({
          lede: `${windowLabel} compiled across ${dispatches.length} verified Indian press dispatches.`,
          bullets: dispatches
            .slice(0, 3)
            .map((d: { categoryLabel?: string; title?: string }) =>
              `${d.categoryLabel ? `[${d.categoryLabel}] ` : ''}${d.title || ''}`.trim()
            )
            .filter(Boolean),
        });
      }
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  const isProduction = process.env.NODE_ENV === 'production';
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build artifacts not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SimpleView server running at http://localhost:${PORT}`);
    startDailyScheduler();
  });
}

startServer();
