export function formatFriendlyError(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (!err) return fallback;

  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : fallback;

  const trimmed = rawMsg.trim();
  if (!trimmed) return fallback;

  // Handle Firebase Auth popup & domain errors cleanly
  if (trimmed.includes('auth/popup-closed-by-user') || trimmed.includes('auth/cancelled-popup-request')) {
    return 'Google sign-in was closed before finishing. Click Continue with Google whenever you are ready.';
  }
  if (trimmed.includes('auth/popup-blocked')) {
    return 'Pop-up window was blocked by your browser. Please allow pop-ups for this site and click Continue with Google again.';
  }
  if (trimmed.includes('auth/unauthorized-domain')) {
    return 'This site domain is not authorized for Google sign-in yet. Check Firebase Authentication authorized domains.';
  }
  if (trimmed.includes('auth/network-request-failed')) {
    return 'Network error while connecting to Google sign-in. Please check your internet connection.';
  }

  // Never show raw JSON blobs or JSON SyntaxError strings to readers
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      const inner = typeof parsed.error === 'string' ? parsed.error : typeof parsed.message === 'string' ? parsed.message : '';
      if (inner) {
        if (inner.toLowerCase().includes('permission')) {
          return 'Cloud sync permission is restricted for this action. Your reading list remains saved in this browser.';
        }
        if (inner.toLowerCase().includes('offline')) {
          return 'Cloud sync is offline right now. Your reading list remains saved locally.';
        }
        return inner;
      }
    } catch {
      return fallback;
    }
    return fallback;
  }

  if (
    trimmed.includes('Unexpected token') ||
    trimmed.includes('JSON.parse') ||
    trimmed.includes('is not valid JSON') ||
    trimmed.includes('Unexpected end of JSON')
  ) {
    return fallback;
  }

  return trimmed;
}

export async function safeFetchJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit & { timeoutMs?: number }
): Promise<T> {
  const { timeoutMs = 10000, ...fetchInit } = init || {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  let rawText = '';
  try {
    res = await fetch(input, { ...fetchInit, signal: fetchInit.signal || controller.signal });
    rawText = await res.text();
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Request took too long. Showing saved or cached headlines instead.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  let parsed: Record<string, unknown> | null = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error(
        res.ok
          ? 'Received a non-JSON response from the news server. Please try again in a moment.'
          : `News server is temporarily unavailable (HTTP ${res.status}). Please retry in a few seconds.`
      );
    }
  }

  if (!res.ok) {
    const serverMsg =
      parsed && typeof parsed.error === 'string'
        ? parsed.error
        : `Request failed (HTTP ${res.status}). Please try again.`;
    throw new Error(serverMsg);
  }

  if (!parsed) {
    throw new Error('Empty response received from the news server. Please try again.');
  }

  return parsed as T;
}
