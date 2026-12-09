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
  return msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('high demand');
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

  for (const model of TEXT_MODEL_CANDIDATES) {
    const blockedUntil = modelCooldownUntil.get(model) ?? 0;
    if (blockedUntil > now) {
      continue;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await withRequestTimeout(
          ai.models.generateContent(buildParams(model)),
          timeoutMs,
          model
        );
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);

        if (isQuotaOrRateError(msg)) {
          // Put daily-exhausted model on a 30-min cooldown, short rate limit on 60s cooldown,
          // and immediately fall over to the next available model without noisy stack dumps.
          const cooldownMs = isDailyQuotaError(msg) ? 30 * 60 * 1000 : 60 * 1000;
          modelCooldownUntil.set(model, Date.now() + cooldownMs);
          break;
        }

        if (isTransientBusyError(msg) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }

        throw err;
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
