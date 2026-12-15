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

const ttsAudioCache = new Map<string, { buffer: Buffer; mimeType: string }>();
const ttsInFlight = new Map<string, Promise<{ buffer: Buffer; mimeType: string }>>();
const newsImageCache = new Map<string, { buffer: Buffer; mimeType: string; expiresAt: number }>();
const newsImageInFlight = new Map<string, Promise<{ buffer: Buffer; mimeType: string } | null>>();
const topicImageCache = new Map<string, { buffer: Buffer; mimeType: string; expiresAt: number }>();
const topicImageInFlight = new Map<string, Promise<{ buffer: Buffer; mimeType: string; ephemeral?: boolean }>>();

const IMAGE_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  'Accept-Language': 'en-IN,en;q=0.9',
};

function getRefererForImageHost(hostname: string): string | undefined {
  const h = hostname.toLowerCase();
  if (h.endsWith('ndtvimg.com') || h.endsWith('ndtv.com') || h.endsWith('gadgets360cdn.com')) {
    return 'https://www.ndtv.com/';
  }
  if (h.endsWith('bhaskarassets.com')) return 'https://www.bhaskar.com/';
  if (h.endsWith('etimg.com')) return 'https://economictimes.indiatimes.com/';
  if (h.endsWith('toiimg.com') || h.endsWith('indiatimes.com')) return 'https://timesofindia.indiatimes.com/';
  if (h.endsWith('livemint.com')) return 'https://www.livemint.com/';
  if (h.endsWith('hindustantimes.com')) return 'https://www.hindustantimes.com/';
  if (h.endsWith('thgim.com') || h.endsWith('thehindu.com')) return 'https://www.thehindu.com/';
  if (h.endsWith('tosshub.com')) return 'https://www.indiatoday.in/';
  if (h.endsWith('oneindia.com')) return 'https://www.oneindia.com/';
  if (h.endsWith('abplive.com')) return 'https://www.abplive.com/';
  if (h.endsWith('asianetnews.com')) return 'https://www.asianetnews.com/';
  if (h.endsWith('tv9telugu.com')) return 'https://tv9telugu.com/';
  if (h.endsWith('tv9kannada.com')) return 'https://tv9kannada.com/';
  if (h.endsWith('tv9bangla.com')) return 'https://www.tv9bangla.com/';
  if (h.endsWith('bbci.co.uk')) return 'https://www.bbc.com/';
  if (h.endsWith('iamgujarat.com')) return 'https://www.iamgujarat.com/';
  if (h.endsWith('assettype.com')) return 'https://www.amarujala.com/';
  if (h.includes('tarunbharat')) return 'https://www.tarunbharat.com/';
  if (h.endsWith('digitaloceanspaces.com')) return 'https://scroll.in/';
  return undefined;
}

function escapeXmlText(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildBroadsheetFallbackSvg(headline: string, newspaper: string): Buffer {
  const safePaper = escapeXmlText((newspaper || 'INDIAN PRESS').toUpperCase().slice(0, 34));
  const cleanLine = headline.replace(/\s+/g, ' ').trim();
  const line1 = escapeXmlText(cleanLine.slice(0, 46));
  const line2 = escapeXmlText(cleanLine.slice(46, 92) + (cleanLine.length > 92 ? '…' : ''));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450" role="img" aria-label="${safePaper}">
  <rect width="800" height="450" fill="#F3EFE7"/>
  <rect x="24" y="24" width="752" height="402" fill="#FAF8F4" stroke="#D5CEC2" stroke-width="2"/>
  <line x1="48" y1="86" x2="752" y2="86" stroke="#16427C" stroke-width="2"/>
  <text x="48" y="68" font-family="Georgia, serif" font-size="18" font-weight="700" letter-spacing="2.4" fill="#16427C">${safePaper}</text>
  <text x="752" y="68" text-anchor="end" font-family="monospace" font-size="13" letter-spacing="1.5" fill="#5D5953">LIVE DISPATCH</text>
  <text x="48" y="195" font-family="Georgia, serif" font-size="28" font-weight="700" fill="#141413">${line1}</text>
  ${line2 ? `<text x="48" y="238" font-family="Georgia, serif" font-size="28" font-weight="700" fill="#141413">${line2}</text>` : ''}
  <line x1="48" y1="362" x2="752" y2="362" stroke="#D5CEC2" stroke-width="1"/>
  <text x="48" y="394" font-family="sans-serif" font-size="14" letter-spacing="1.8" fill="#5D5953">VERIFIED INDIAN PRESS EDITION</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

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

type VoicePresetId =
  | 'ava'
  | 'neerja'
  | 'hollie'
  | 'natasha'
  | 'prabhat'
  | 'christopher'
  | 'oliver'
  | 'guy';

const FEMALE_REGIONAL_VOICES: Record<IndianLanguageId, string> = {
  en: 'en-IN-NeerjaExpressiveNeural',
  hi: 'hi-IN-SwaraNeural',
  te: 'te-IN-ShrutiNeural',
  ta: 'ta-IN-PallaviNeural',
  kn: 'kn-IN-SapnaNeural',
  ml: 'ml-IN-SobhanaNeural',
  mr: 'mr-IN-AarohiNeural',
  bn: 'bn-IN-TanishaaNeural',
  gu: 'gu-IN-DhwaniNeural',
};

const MALE_REGIONAL_VOICES: Record<IndianLanguageId, string> = {
  en: 'en-IN-PrabhatNeural',
  hi: 'hi-IN-MadhurNeural',
  te: 'te-IN-MohanNeural',
  ta: 'ta-IN-ValluvarNeural',
  kn: 'kn-IN-GaganNeural',
  ml: 'ml-IN-MidhunNeural',
  mr: 'mr-IN-ManoharNeural',
  bn: 'bn-IN-BashkarNeural',
  gu: 'gu-IN-NiranjanNeural',
};

const DEFAULT_SSML_RATE = '+25%';

function normalizeVoicePreset(raw: unknown): VoicePresetId {
  if (
    raw === 'ava' ||
    raw === 'neerja' ||
    raw === 'hollie' ||
    raw === 'natasha' ||
    raw === 'prabhat' ||
    raw === 'christopher' ||
    raw === 'oliver' ||
    raw === 'guy'
  ) {
    return raw;
  }
  return 'ava';
}

function resolveNeuralVoiceProfile(
  lang: IndianLanguageId,
  preset: VoicePresetId
): { voiceName: string; pitch: string } {
  if (lang === 'en') {
    switch (preset) {
      case 'neerja':
        return { voiceName: 'en-IN-NeerjaExpressiveNeural', pitch: '+0Hz' };
      case 'hollie':
        return { voiceName: 'en-GB-HollieNeural', pitch: '+0Hz' };
      case 'natasha':
        return { voiceName: 'en-AU-NatashaNeural', pitch: '+0Hz' };
      case 'prabhat':
        return { voiceName: 'en-IN-PrabhatNeural', pitch: '+0Hz' };
      case 'christopher':
        return { voiceName: 'en-US-ChristopherNeural', pitch: '+0Hz' };
      case 'oliver':
        return { voiceName: 'en-GB-OliverNeural', pitch: '+0Hz' };
      case 'guy':
        return { voiceName: 'en-US-GuyNeural', pitch: '+0Hz' };
      case 'ava':
      default:
        return { voiceName: 'en-US-AvaNeural', pitch: '+0Hz' };
    }
  }

  const nativeFemale = FEMALE_REGIONAL_VOICES[lang] || FEMALE_REGIONAL_VOICES.en;
  const nativeMale = MALE_REGIONAL_VOICES[lang] || MALE_REGIONAL_VOICES.en;

  switch (preset) {
    case 'ava':
      return { voiceName: nativeFemale, pitch: '+12Hz' };
    case 'hollie':
      return { voiceName: 'en-US-EmmaMultilingualNeural', pitch: '+0Hz' };
    case 'natasha':
      return { voiceName: nativeFemale, pitch: '-8Hz' };
    case 'neerja':
      return { voiceName: nativeFemale, pitch: '+0Hz' };
    case 'christopher':
      return { voiceName: nativeMale, pitch: '-12Hz' };
    case 'oliver':
      return { voiceName: 'en-US-BrianMultilingualNeural', pitch: '+0Hz' };
    case 'guy':
      return { voiceName: nativeMale, pitch: '+10Hz' };
    case 'prabhat':
      return { voiceName: nativeMale, pitch: '+0Hz' };
    default:
      return { voiceName: nativeFemale, pitch: '+0Hz' };
  }
}

function formatBroadcastSpeechText(raw: string): string {
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[<>{}[\]|~`^*_]/g, ' ')
    .replace(/\.{2,}/g, '. ')
    .replace(/।{2,}/g, '। ')
    .replace(/\s+([,.;:?!।])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= 480) return cleaned;
  const slice = cleaned.slice(0, 480);
  const stopIdx = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('। '), slice.lastIndexOf(' '));
  return (stopIdx > 200 ? slice.slice(0, stopIdx + 1) : slice).trim();
}

function escapeSsmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

interface WarmTtsSlot {
  tts: MsEdgeTTS;
  ready: Promise<void>;
  lastUsed: number;
}

const warmEdgeTtsPool = new Map<string, WarmTtsSlot>();

function acquireWarmEdgeTtsSlot(voiceName: string): WarmTtsSlot {
  const existing = warmEdgeTtsPool.get(voiceName);
  if (existing) {
    existing.lastUsed = Date.now();
    warmEdgeTtsPool.delete(voiceName);
    warmEdgeTtsPool.set(voiceName, existing);
    return existing;
  }

  if (warmEdgeTtsPool.size >= 8) {
    const oldestVoice = warmEdgeTtsPool.keys().next().value;
    if (oldestVoice) {
      const oldSlot = warmEdgeTtsPool.get(oldestVoice);
      warmEdgeTtsPool.delete(oldestVoice);
      try {
        oldSlot?.tts.close();
      } catch {}
    }
  }

  const tts = new MsEdgeTTS({
    connectionTimeoutMs: 5000,
    synthesisTimeoutMs: 7000,
  });
  const ready = tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const slot: WarmTtsSlot = { tts, ready, lastUsed: Date.now() };
  warmEdgeTtsPool.set(voiceName, slot);
  ready.catch(() => {
    if (warmEdgeTtsPool.get(voiceName) === slot) {
      warmEdgeTtsPool.delete(voiceName);
      try {
        tts.close();
      } catch {}
    }
  });
  return slot;
}

function dropWarmEdgeTtsSlot(voiceName: string, expectedSlot?: WarmTtsSlot): void {
  const current = warmEdgeTtsPool.get(voiceName);
  if (!current || (expectedSlot && current !== expectedSlot)) return;
  warmEdgeTtsPool.delete(voiceName);
  try {
    current.tts.close();
  } catch {}
}

async function runEdgeTtsOnce(
  voiceName: string,
  ssmlSafeText: string,
  ssmlRate: string,
  ssmlPitch: string,
  timeoutMs: number
): Promise<{ buffer: Buffer; mimeType: string }> {
  const slot = acquireWarmEdgeTtsSlot(voiceName);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const synthesisPromise = (async () => {
      await slot.ready;
      await slot.tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = slot.tts.toStream(ssmlSafeText, {
        rate: ssmlRate,
        pitch: ssmlPitch,
      });
      const chunks: Buffer[] = [];
      for await (const chunk of audioStream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const audioBuffer = Buffer.concat(chunks);
      if (audioBuffer.byteLength < 200) {
        throw new Error('Neural voice service returned empty audio.');
      }
      return {
        buffer: audioBuffer,
        mimeType: 'audio/mpeg',
      };
    })();

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        dropWarmEdgeTtsSlot(voiceName, slot);
        reject(new Error('Indian neural voice synthesis timed out.'));
      }, timeoutMs);
    });

    return await Promise.race([synthesisPromise, timeoutPromise]);
  } catch (err) {
    dropWarmEdgeTtsSlot(voiceName, slot);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function synthesizeIndianNeuralVoiceMp3(
  text: string,
  lang: IndianLanguageId,
  voicePreset: VoicePresetId = 'ava',
  timeoutMs = 7500
): Promise<{ buffer: Buffer; mimeType: string }> {
  const { voiceName, pitch } = resolveNeuralVoiceProfile(lang, voicePreset);
  const ssmlSafeText = escapeSsmlText(text);

  try {
    return await runEdgeTtsOnce(voiceName, ssmlSafeText, DEFAULT_SSML_RATE, pitch, timeoutMs);
  } catch {
    return await runEdgeTtsOnce(voiceName, ssmlSafeText, DEFAULT_SSML_RATE, pitch, timeoutMs);
  }
}

async function prewarmDefaultTts(): Promise<void> {
  try {
    await synthesizeIndianNeuralVoiceMp3('SimpleView ready.', 'en', 'ava', 5000);
    const edition = await getLiveEdition(false, 'en');
    const topDispatches = Array.isArray(edition?.dispatches) ? edition.dispatches.slice(0, 3) : [];
    for (const d of topDispatches) {
      const title = typeof d.title === 'string' ? d.title.trim() : '';
      const deck = typeof d.deck === 'string' ? d.deck.trim() : '';
      const spokenText = formatBroadcastSpeechText(`${title}. ${deck}`);
      if (!spokenText || spokenText.length < 10) continue;
      const { voiceName, pitch } = resolveNeuralVoiceProfile('en', 'ava');
      const cacheKey = `${voiceName}:${DEFAULT_SSML_RATE}:${pitch}:${spokenText}`;
      if (ttsAudioCache.has(cacheKey)) continue;
      const result = await synthesizeIndianNeuralVoiceMp3(spokenText, 'en', 'ava', 6000);
      if (ttsAudioCache.size < 160) {
        ttsAudioCache.set(cacheKey, result);
      }
    }
  } catch {}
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

    const fetchWithAllowlist = async (
      startUrl: URL,
      useReferer: boolean
    ): Promise<Response | null> => {
      let currentUrl = startUrl;
      for (let hop = 0; hop < 3; hop++) {
        const referer = useReferer ? getRefererForImageHost(currentUrl.hostname) : undefined;
        const headers: Record<string, string> = { ...IMAGE_FETCH_HEADERS };
        if (referer) headers.Referer = referer;

        const resp = await fetch(currentUrl.toString(), {
          signal: AbortSignal.timeout(5200),
          redirect: 'manual',
          headers,
        });

        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get('location');
          if (!loc) return null;
          const nextUrl = new URL(loc, currentUrl);
          if (
            nextUrl.protocol !== 'https:' ||
            !ALLOWED_IMAGE_HOSTS.has(nextUrl.hostname.toLowerCase())
          ) {
            return null;
          }
          currentUrl = nextUrl;
          continue;
        }
        return resp;
      }
      return null;
    };

    try {
      let job = newsImageInFlight.get(rawUrl);
      if (!job) {
        job = (async () => {
          let finalResponse = await fetchWithAllowlist(target, true);
          if (!finalResponse || !finalResponse.ok) {
            // Some CDNs block non-empty Referer from proxy servers; retry once without Referer
            finalResponse = await fetchWithAllowlist(target, false);
          }
          if (!finalResponse || !finalResponse.ok) return null;

          const contentLen = Number(finalResponse.headers.get('content-length') || '0');
          if (contentLen > 8 * 1024 * 1024) return null;

          const buffer = Buffer.from(await finalResponse.arrayBuffer());
          if (buffer.byteLength === 0 || buffer.byteLength > 8 * 1024 * 1024) return null;

          const contentType = finalResponse.headers.get('content-type') || '';
          const resolvedMime = detectSafeImageMime(buffer, contentType);
          if (!resolvedMime) return null;

          return { buffer, mimeType: resolvedMime };
        })().finally(() => {
          newsImageInFlight.delete(rawUrl);
        });
        newsImageInFlight.set(rawUrl, job);
      }

      const resolved = await job;
      if (!resolved) {
        res.status(502).send('Upstream image unavailable.');
        return;
      }

      if (newsImageCache.size >= 160) {
        const oldest = newsImageCache.keys().next().value;
        if (oldest) newsImageCache.delete(oldest);
      }
      newsImageCache.set(rawUrl, {
        buffer: resolved.buffer,
        mimeType: resolved.mimeType,
        expiresAt: Date.now() + 30 * 60 * 1000,
      });

      res.setHeader('Content-Type', resolved.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(resolved.buffer);
    } catch {
      res.status(502).send('Failed to retrieve news photograph.');
    }
  });

  app.get('/api/topic-image', async (req, res) => {
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 180) : '';
    const rawLink = typeof req.query.link === 'string' ? req.query.link.trim() : '';
    const rawPaper = typeof req.query.paper === 'string' ? req.query.paper.trim().slice(0, 60) : '';
    const q = rawQ || 'India news headline';
    const cacheKey = `${rawLink}|${rawPaper}|${q}`;

    const cached = topicImageCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(cached.buffer);
      return;
    }

    const fetchVerifiedImage = async (
      imgUrl: string,
      timeoutMs = 4500,
      referer?: string
    ): Promise<{ buffer: Buffer; mimeType: string } | null> => {
      try {
        const headers: Record<string, string> = { ...IMAGE_FETCH_HEADERS };
        if (referer) headers.Referer = referer;
        const resp = await fetch(imgUrl, {
          signal: AbortSignal.timeout(timeoutMs),
          headers,
        });
        if (!resp.ok) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength < 800 || buf.byteLength > 8 * 1024 * 1024) return null;
        const mimeType = detectSafeImageMime(buf, resp.headers.get('content-type') || '');
        if (!mimeType) return null;
        return { buffer: buf, mimeType };
      } catch {
        return null;
      }
    };

    const resolveTopicImage = async (): Promise<{
      buffer: Buffer;
      mimeType: string;
      ephemeral?: boolean;
    }> => {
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
              signal: AbortSignal.timeout(3000),
              headers: {
                'User-Agent': IMAGE_FETCH_HEADERS['User-Agent'],
                Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-IN,en;q=0.9',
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
                  result = await fetchVerifiedImage(
                    resolvedOg.toString(),
                    3400,
                    getRefererForImageHost(resolvedOg.hostname) || pageUrl.origin + '/'
                  );
                }
              }
            }
          }
        } catch {
          // Fall through to search lookup
        }
      }

      // Preserve combining marks (\p{M}) so Telugu/Hindi/Tamil/Kannada/Malayalam/Bengali/Gujarati vowel signs stay intact
      const cleanHeadline = q
        .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const words = cleanHeadline.split(' ').filter(Boolean);
      const shortQuery = words.slice(0, 7).join(' ') || q;
      const shorterQuery = words.slice(0, 4).join(' ') || shortQuery;
      const latinTokens = cleanHeadline.match(/[a-zA-Z]{3,}/g)?.slice(0, 5).join(' ') || '';

      // 2. Fetch relevant news thumbnail from Bing thumbnail endpoints
      if (!result) {
        const thumbCandidates = [
          `https://tse2.mm.bing.net/th?q=${encodeURIComponent(shortQuery)}&w=800&h=450&c=7&rs=1&p=0`,
          `https://tse1.mm.bing.net/th?q=${encodeURIComponent(`${shorterQuery} news`)}&w=800&h=450&c=7&rs=1&p=0`,
          ...(latinTokens || rawPaper
            ? [
                `https://tse3.mm.bing.net/th?q=${encodeURIComponent(
                  `${latinTokens || shorterQuery} ${rawPaper || 'India'} news`.trim()
                )}&w=800&h=450&c=7&rs=1&p=0`,
              ]
            : []),
        ];
        for (const candidateUrl of thumbCandidates) {
          result = await fetchVerifiedImage(candidateUrl, 4500);
          if (result) break;
        }
      }

      // 3. Cloud-resilient fallback A: parse real image URLs from Bing Images HTML search
      if (!result) {
        try {
          const searchResp = await fetch(
            `https://www.bing.com/images/search?q=${encodeURIComponent(shortQuery)}&first=1&FORM=HDRSC2`,
            {
              signal: AbortSignal.timeout(4000),
              headers: {
                'User-Agent': IMAGE_FETCH_HEADERS['User-Agent'],
                Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-IN,en;q=0.9',
              },
            }
          );
          if (searchResp.ok) {
            const html = (await searchResp.text()).slice(0, 350000);
            const murlMatches = Array.from(
              html.matchAll(/"murl"\s*:\s*"(https:\/\/[^"]+)"/g),
              (m) => m[1]
            ).slice(0, 4);
            for (const murl of murlMatches) {
              const cleanUrl = murl.replace(/\\u002f/gi, '/').replace(/&amp;/g, '&');
              result = await fetchVerifiedImage(cleanUrl, 3500);
              if (result) break;
            }
          }
        } catch {
          // Fall through to Wikimedia Commons lookup
        }
      }

      // 4. Cloud-resilient fallback B: Wikimedia Commons image search (never datacenter-blocked)
      if (!result) {
        const wikiQueries = [
          latinTokens || shortQuery,
          rawPaper ? `${rawPaper} India` : '',
          'New Delhi Parliament India newspaper',
        ].filter(Boolean);

        for (const wq of wikiQueries) {
          try {
            const wikiResp = await fetch(
              `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(wq)}&gsrlimit=4&prop=imageinfo&iiprop=url|mime&iiurlwidth=800&format=json`,
              {
                signal: AbortSignal.timeout(3500),
                headers: {
                  'User-Agent': 'SimpleViewNews/1.0 (https://simpleview.news)',
                  Accept: 'application/json',
                },
              }
            );
            if (!wikiResp.ok) continue;
            const wikiData = (await wikiResp.json()) as {
              query?: {
                pages?: Record<
                  string,
                  { imageinfo?: Array<{ thumburl?: string; url?: string; mime?: string }> }
                >;
              };
            };
            const pages = Object.values(wikiData.query?.pages || {});
            for (const page of pages) {
              const info = page.imageinfo?.[0];
              const mime = (info?.mime || '').toLowerCase();
              if (mime && !mime.startsWith('image/jpeg') && !mime.startsWith('image/png') && !mime.startsWith('image/webp')) {
                continue;
              }
              const candUrl = info?.thumburl || info?.url;
              if (candUrl && candUrl.startsWith('https://')) {
                result = await fetchVerifiedImage(candUrl, 3800);
                if (result) break;
              }
            }
            if (result) break;
          } catch {
            // Try next Wikimedia query
          }
        }
      }

      // 5. Fallback C: broad real India press photograph before editorial SVG
      if (!result) {
        const cleanPaper = rawPaper.replace(/\.[a-z]{2,}$/i, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
        const fallbackThumbs = [
          cleanPaper ? `https://tse4.mm.bing.net/th?q=${encodeURIComponent(`${cleanPaper} India news`)}&w=800&h=450&c=7&rs=1&p=0` : '',
          `https://tse4.mm.bing.net/th?q=${encodeURIComponent('India newspaper press briefing news')}&w=800&h=450&c=7&rs=1&p=0`,
        ].filter(Boolean);
        for (const candidateUrl of fallbackThumbs) {
          result = await fetchVerifiedImage(candidateUrl, 3800);
          if (result) break;
        }
      }

      // 6. Last-resort editorial broadsheet SVG so the browser never suffers a 502 image error
      if (!result) {
        return {
          buffer: buildBroadsheetFallbackSvg(q, rawPaper || 'Indian Press Wire'),
          mimeType: 'image/svg+xml; charset=utf-8',
          ephemeral: true,
        };
      }

      return result;
    };

    try {
      let job = topicImageInFlight.get(cacheKey);
      if (!job) {
        job = resolveTopicImage().finally(() => {
          topicImageInFlight.delete(cacheKey);
        });
        topicImageInFlight.set(cacheKey, job);
      }
      const result = await job;

      if (!result.ephemeral) {
        if (topicImageCache.size >= 280) {
          const oldest = topicImageCache.keys().next().value;
          if (oldest) topicImageCache.delete(oldest);
        }
        topicImageCache.set(cacheKey, {
          buffer: result.buffer,
          mimeType: result.mimeType,
          expiresAt: Date.now() + 60 * 60 * 1000,
        });
      }

      res.setHeader('Content-Type', result.mimeType);
      res.setHeader(
        'Cache-Control',
        result.ephemeral ? 'no-store' : 'public, max-age=3600'
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(result.buffer);
    } catch {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buildBroadsheetFallbackSvg(q, rawPaper || 'Indian Press Wire'));
    }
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
      const voicePreset = normalizeVoicePreset(req.body?.voicePreset);
      const wantsBinary = req.query.format === 'binary';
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

      const { voiceName, pitch } = resolveNeuralVoiceProfile(lang, voicePreset);
      const cacheKey = `${voiceName}:${DEFAULT_SSML_RATE}:${pitch}:${spokenText}`;

      const respondAudio = (result: { buffer: Buffer; mimeType: string }) => {
        res.setHeader('Cache-Control', 'private, max-age=1800');
        if (wantsBinary) {
          res.setHeader('Content-Type', result.mimeType);
          res.send(result.buffer);
          return;
        }
        res.json({
          audioBase64: result.buffer.toString('base64'),
          mimeType: result.mimeType,
        });
      };

      const cached = ttsAudioCache.get(cacheKey);
      if (cached) {
        respondAudio(cached);
        return;
      }

      let job = ttsInFlight.get(cacheKey);
      if (!job) {
        job = (async (): Promise<{ buffer: Buffer; mimeType: string }> => {
          let result: { buffer: Buffer; mimeType: string } | null = null;
          try {
            result = await synthesizeIndianNeuralVoiceMp3(spokenText, lang, voicePreset, 7500);
          } catch {
            result = null;
          }

          if (!result && getResolvedGeminiKey()) {
            try {
              const g = await generateTtsWithFallback(spokenText, langMeta.name, 9000);
              result = {
                buffer: Buffer.from(g.audioBase64, 'base64'),
                mimeType: g.mimeType,
              };
            } catch {
              result = null;
            }
          }

          if (!result) {
            const r = await synthesizeRegionalVoiceMp3(spokenText, lang);
            result = {
              buffer: Buffer.from(r.audioBase64, 'base64'),
              mimeType: r.mimeType,
            };
          }

          if (ttsAudioCache.size >= 160) {
            const oldestKey = ttsAudioCache.keys().next().value;
            if (oldestKey) ttsAudioCache.delete(oldestKey);
          }
          ttsAudioCache.set(cacheKey, result);
          return result;
        })().finally(() => {
          ttsInFlight.delete(cacheKey);
        });
        ttsInFlight.set(cacheKey, job);
      }

      const finalAudio = await job;
      respondAudio(finalAudio);
    } catch (err) {
      const { status, message } = getErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/briefing', async (req, res) => {
    try {
      const topics = Array.isArray(req.body?.topics) ? req.body.topics : [];
      const windowLabel = typeof req.body?.windowLabel === 'string' ? req.body.windowLabel : '07:00 Morning Brief';
      const rawDispatches = Array.isArray(req.body?.dispatches) ? req.body.dispatches : [];
      const lang = normalizeLanguage(req.body?.lang);
      const langMeta = INDIAN_LANGUAGES.find((l) => l.id === lang) || INDIAN_LANGUAGES[0];

      // Strictly deduplicate dispatches sent to executive briefing
      const seenBriefTitles = new Set<string>();
      const dispatches = rawDispatches.filter(
        (d: { title?: string }) => {
          const title = typeof d?.title === 'string' ? d.title.trim() : '';
          if (!title) return false;
          const key = title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 64);
          if (!key || seenBriefTitles.has(key)) return false;
          seenBriefTitles.add(key);
          return true;
        }
      );

      if (dispatches.length === 0) {
        res.status(400).json({ error: 'Select at least one active topic in your watchlist first.' });
        return;
      }

      const digestInput = dispatches
        .map((d: { categoryLabel?: string; title?: string; deck?: string; publisher?: string }) =>
          `- [${d.categoryLabel || 'News'}${d.publisher ? ` · ${d.publisher}` : ''}] ${d.title}: ${d.deck || ''}`
        )
        .join('\n');

      const langRule =
        lang === 'en'
          ? 'Write in plain, genuine English.'
          : `Write naturally in ${langMeta.name} (${langMeta.nativeName}).`;

      const fallbackBullets = dispatches
        .slice(0, 3)
        .map((d: { categoryLabel?: string; publisher?: string; title?: string }) =>
          `${d.categoryLabel ? `[${d.categoryLabel}] ` : ''}${d.title || ''}${d.publisher ? ` — ${d.publisher}` : ''}`.trim()
        )
        .filter(Boolean);
      const fallbackLede = `${windowLabel} compiled across ${dispatches.length} verified Indian press ${
        dispatches.length === 1 ? 'story' : 'stories'
      }.`;

      try {
        const response = await generateWithModelFallback(
          (model) => ({
            model,
            contents: `Prepare a ${windowLabel} executive synthesis covering the reader's active Indian press watchlist (${topics.join(', ')}):
${digestInput}

${langRule}
Return JSON with:
- "lede": 1 clean, complete editorial sentence without any trailing symbols or pipes
- "bullets": an array of 3 distinct, non-repetitive 1-sentence bullet takeaways strictly summarizing facts from the stories above`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction:
                'You are SimpleView India’s briefing editor. Always return both "lede" and 3 non-duplicate items in "bullets" strictly grounded in the listed dispatches.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                required: ['lede', 'bullets'],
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
        const cleanedLede =
          typeof parsed.lede === 'string'
            ? parsed.lede.replace(/\s*[|•—-]+\s*$/g, '').replace(/\s+/g, ' ').trim()
            : '';
        const seenBulletKeys = new Set<string>();
        const uniqueBullets: string[] = [];
        for (const rawB of Array.isArray(parsed.bullets) ? parsed.bullets : []) {
          const text = String(rawB || '').replace(/\s+/g, ' ').trim();
          const key = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 64);
          if (text && key && !seenBulletKeys.has(key)) {
            seenBulletKeys.add(key);
            uniqueBullets.push(text);
          }
          if (uniqueBullets.length >= 3) break;
        }
        res.json({
          lede: cleanedLede || fallbackLede,
          bullets: uniqueBullets.length > 0 ? uniqueBullets : fallbackBullets,
        });
      } catch (aiErr) {
        const { status, message } = getErrorStatusAndMessage(aiErr);
        if (status === 400 || status === 403) {
          res.status(status).json({ error: message });
          return;
        }
        res.json({
          lede: fallbackLede,
          bullets: fallbackBullets,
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
    prewarmDefaultTts().catch(() => {});
  });
}

startServer();
