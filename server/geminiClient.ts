import { GoogleGenAI, type GenerateContentParameters, type GenerateContentResponse } from '@google/genai';

const TEXT_MODEL_CANDIDATES = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

const modelCooldownUntil = new Map<string, number>();

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

export function getResolvedGeminiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY1 || '').trim();
}

export function getSharedGeminiClient(): GoogleGenAI {
  const apiKey = getResolvedGeminiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export function withRequestTimeout<T>(promise: Promise<T>, ms: number, label = 'Request'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out (503).`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isQuotaOrRateError(msg: string): boolean {
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('Quota exceeded') ||
    msg.includes('rate limit')
  );
}

function isDailyQuotaError(msg: string): boolean {
  return msg.includes('PerDay') || msg.includes('GenerateRequestsPerDay') || msg.includes('retryDelay');
}

function isTransientBusyError(msg: string): boolean {
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('INTERNAL') ||
    msg.includes('high demand') ||
    msg.includes('timed out')
  );
}

function isAuthOrKeyError(msg: string): boolean {
  return (
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('GEMINI_API_KEY')
  );
}

export class AiQuotaUnavailableError extends Error {
  constructor(message = 'API quota reached. Please check Settings > Secrets or try again shortly.') {
    super(message);
    this.name = 'AiQuotaUnavailableError';
  }
}

export async function generateWithModelFallback(
  buildParams: (model: string) => GenerateContentParameters,
  timeoutMs = 10000
): Promise<GenerateContentResponse> {
  const ai = getSharedGeminiClient();
  const now = Date.now();
  let lastErr: unknown = null;
  const perAttemptTimeout = Math.min(timeoutMs, 6500);

  for (const model of TEXT_MODEL_CANDIDATES) {
    const blockedUntil = modelCooldownUntil.get(model ?? '') ?? 0;
    if (blockedUntil > now) {
      continue;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await withRequestTimeout(
          ai.models.generateContent(buildParams(model)),
          perAttemptTimeout,
          model
        );
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);

        if (isAuthOrKeyError(msg)) {
          throw err;
        }

        if (isQuotaOrRateError(msg)) {
          const cooldownMs = isDailyQuotaError(msg) ? 30 * 60 * 1000 : 60 * 1000;
          modelCooldownUntil.set(model, Date.now() + cooldownMs);
          break;
        }

        if (isTransientBusyError(msg)) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 350));
            continue;
          }
          // After retry on busy/timed-out model, cool it down briefly and fail over to the next model
          modelCooldownUntil.set(model, Date.now() + 30 * 1000);
          break;
        }

        // Non-auth error (e.g., 404 or model-specific argument rejection): try next candidate model
        break;
      }
    }
  }

  if (lastErr instanceof Error) {
    const msg = lastErr.message || '';
    if (isQuotaOrRateError(msg)) {
      throw new AiQuotaUnavailableError();
    }
    throw lastErr;
  }
  throw new AiQuotaUnavailableError();
}

const TTS_MODEL_CANDIDATES = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'] as const;

let cachedTtsClient: GoogleGenAI | null = null;
let cachedTtsApiKey = '';

export function getSharedTtsClient(): GoogleGenAI {
  const apiKey = getResolvedGeminiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  if (!cachedTtsClient || cachedTtsApiKey !== apiKey) {
    cachedTtsApiKey = apiKey;
    cachedTtsClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsClient;
}

export async function generateTtsWithFallback(
  spokenText: string,
  langName: string,
  timeoutMs = 10000
): Promise<{ audioBase64: string; mimeType: string }> {
  const ttsAi = getSharedTtsClient();
  const now = Date.now();
  let lastErr: unknown = null;

  for (const model of TTS_MODEL_CANDIDATES) {
    const blockedUntil = modelCooldownUntil.get(model) ?? 0;
    if (blockedUntil > now) {
      continue;
    }

    try {
      const response = await withRequestTimeout(
        ttsAi.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: spokenText,
                  speechMetadata: {
                    style: `Warm, articulate, poised ${langName} broadcast news anchor reading with natural Indian intonation, clear pauses, and steady studio pacing`,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Zephyr' },
              },
            },
          },
        }),
        timeoutMs,
        model
      );

      const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = inline?.data;
      if (!base64Audio) {
        throw new Error('Empty audio payload from Gemini TTS.');
      }
      return {
        audioBase64: base64Audio,
        mimeType: inline?.mimeType || 'audio/wav',
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (isQuotaOrRateError(msg)) {
        const cooldownMs = isDailyQuotaError(msg) ? 30 * 60 * 1000 : 60 * 1000;
        modelCooldownUntil.set(model, Date.now() + cooldownMs);
        continue;
      }
      if (isTransientBusyError(msg)) {
        continue;
      }
      throw err;
    }
  }

  if (lastErr instanceof Error) {
    if (isQuotaOrRateError(lastErr.message || '')) {
      throw new AiQuotaUnavailableError();
    }
    throw lastErr;
  }
  throw new AiQuotaUnavailableError();
}

