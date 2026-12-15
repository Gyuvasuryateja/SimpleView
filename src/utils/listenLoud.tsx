import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const SPEECH_LANG_MAP: Record<string, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  te: 'te-IN',
  ta: 'ta-IN',
  kn: 'kn-IN',
  ml: 'ml-IN',
  mr: 'mr-IN',
  bn: 'bn-IN',
  gu: 'gu-IN',
};

const DEFAULT_PLAYBACK_RATE = 1.25;

export type VoicePresetId =
  | 'ava'
  | 'neerja'
  | 'hollie'
  | 'natasha'
  | 'prabhat'
  | 'christopher'
  | 'oliver'
  | 'guy';

export const VOICE_PRESET_OPTIONS: { id: VoicePresetId; label: string }[] = [
  { id: 'ava', label: 'Ava — US Warm Studio (Female)' },
  { id: 'neerja', label: 'Neerja — Indian Expressive (Female)' },
  { id: 'hollie', label: 'Hollie — British Desk (Female)' },
  { id: 'natasha', label: 'Natasha — Australian Studio (Female)' },
  { id: 'prabhat', label: 'Prabhat — Indian Desk (Male)' },
  { id: 'christopher', label: 'Christopher — US Authority (Male)' },
  { id: 'oliver', label: 'Oliver — British Studio (Male)' },
  { id: 'guy', label: 'Guy — US Conversational (Male)' },
];

const VALID_VOICE_PRESETS = new Set<string>(VOICE_PRESET_OPTIONS.map((o) => o.id));

interface ListenContextValue {
  activeId: string | null;
  status: 'idle' | 'loading' | 'playing';
  voicePreset: VoicePresetId;
  setVoicePreset: (preset: VoicePresetId) => void;
  prefetchListen: (text: string, lang: string) => void;
  toggleListen: (postId: string, text: string, lang: string) => void;
  stopListening: () => void;
}

const ListenContext = createContext<ListenContextValue>({
  activeId: null,
  status: 'idle',
  voicePreset: 'ava',
  setVoicePreset: () => {},
  prefetchListen: () => {},
  toggleListen: () => {},
  stopListening: () => {},
});

export const ListenLoudProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [voicePreset, setVoicePresetState] = useState<VoicePresetId>(() => {
    try {
      const saved = localStorage.getItem('sv-voice-preset');
      if (saved && VALID_VOICE_PRESETS.has(saved)) return saved as VoicePresetId;
    } catch {}
    return 'ava';
  });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const requestSeqRef = useRef<number>(0);
  const clientBlobCacheRef = useRef<Map<string, Blob>>(new Map());
  const clientInFlightRef = useRef<Map<string, Promise<Blob>>>(new Map());

  const revokeActiveUrl = () => {
    if (objectUrlRef.current) {
      try {
        URL.revokeObjectURL(objectUrlRef.current);
      } catch {}
      objectUrlRef.current = null;
    }
  };

  const stopListening = useCallback(() => {
    requestSeqRef.current += 1;
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {}
      audioRef.current = null;
    }
    revokeActiveUrl();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    setActiveId(null);
    setStatus('idle');
  }, []);

  const setVoicePreset = useCallback(
    (preset: VoicePresetId) => {
      setVoicePresetState(preset);
      try {
        localStorage.setItem('sv-voice-preset', preset);
      } catch {}
      stopListening();
    },
    [stopListening]
  );

  useEffect(() => {
    return () => {
      stopListening();
    };
  }, [stopListening]);

  const speakWithBrowserFallback = useCallback((postId: string, text: string, lang: string, seq: number) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      if (requestSeqRef.current === seq) {
        setActiveId(null);
        setStatus('idle');
      }
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const targetTag = SPEECH_LANG_MAP[lang] || 'en-IN';
      const voices = window.speechSynthesis.getVoices?.() || [];
      const matchingVoice = voices.find((v) =>
        v.lang.toLowerCase().startsWith(lang.toLowerCase())
      );

      if (voices.length > 0 && !matchingVoice && lang !== 'en' && lang !== 'hi') {
        if (requestSeqRef.current === seq) {
          setActiveId(null);
          setStatus('idle');
        }
        return;
      }

      const utter = new SpeechSynthesisUtterance(text.slice(0, 900));
      utter.lang = targetTag;
      if (matchingVoice) {
        utter.voice = matchingVoice;
      }
      utter.rate = DEFAULT_PLAYBACK_RATE;
      utter.onend = () => {
        if (requestSeqRef.current === seq) {
          setActiveId(null);
          setStatus('idle');
        }
      };
      utter.onerror = () => {
        if (requestSeqRef.current === seq) {
          setActiveId(null);
          setStatus('idle');
        }
      };
      if (requestSeqRef.current === seq) {
        setActiveId(postId);
        setStatus('playing');
        window.speechSynthesis.speak(utter);
      }
    } catch {
      if (requestSeqRef.current === seq) {
        setActiveId(null);
        setStatus('idle');
      }
    }
  }, []);

  const fetchAudioBlob = useCallback(
    async (text: string, lang: string): Promise<Blob> => {
      const cleaned = text.replace(/\s+/g, ' ').trim();
      const cacheKey = `${lang}:${voicePreset}:1.25:${cleaned.slice(0, 480)}`;

      const cachedBlob = clientBlobCacheRef.current.get(cacheKey);
      if (cachedBlob) {
        return cachedBlob;
      }

      const existingJob = clientInFlightRef.current.get(cacheKey);
      if (existingJob) {
        return existingJob;
      }

      const job = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 11000);
        try {
          const res = await fetch('/api/listen?format=binary', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: cleaned,
              lang,
              voicePreset,
            }),
            signal: controller.signal,
          });
          if (!res.ok) {
            throw new Error(`Audio request failed (${res.status})`);
          }
          const blob = await res.blob();
          if (blob.size < 200) {
            throw new Error('Empty audio payload');
          }
          if (clientBlobCacheRef.current.size >= 40) {
            const oldest = clientBlobCacheRef.current.keys().next().value;
            if (oldest) clientBlobCacheRef.current.delete(oldest);
          }
          clientBlobCacheRef.current.set(cacheKey, blob);
          return blob;
        } finally {
          clearTimeout(timer);
        }
      })().finally(() => {
        clientInFlightRef.current.delete(cacheKey);
      });

      clientInFlightRef.current.set(cacheKey, job);
      return job;
    },
    [voicePreset]
  );

  const prefetchListen = useCallback(
    (text: string, lang: string) => {
      const cleaned = text.replace(/\s+/g, ' ').trim();
      if (cleaned.length < 3) return;
      fetchAudioBlob(cleaned, lang).catch(() => {});
    },
    [fetchAudioBlob]
  );

  const toggleListen = useCallback(
    async (postId: string, text: string, lang: string) => {
      const cleaned = text.replace(/\s+/g, ' ').trim();
      if (!cleaned) return;

      if (activeId === postId && status !== 'idle') {
        stopListening();
        return;
      }

      stopListening();
      const seq = ++requestSeqRef.current;
      const cacheKey = `${lang}:${voicePreset}:1.25:${cleaned.slice(0, 480)}`;
      const isAlreadyCached = clientBlobCacheRef.current.has(cacheKey);
      setActiveId(postId);
      setStatus(isAlreadyCached ? 'playing' : 'loading');

      try {
        const blob = await fetchAudioBlob(cleaned, lang);
        if (requestSeqRef.current !== seq) return;

        const blobUrl = URL.createObjectURL(blob);
        revokeActiveUrl();
        objectUrlRef.current = blobUrl;

        const audio = new Audio(blobUrl);
        audioRef.current = audio;

        audio.onended = () => {
          if (requestSeqRef.current === seq) {
            audioRef.current = null;
            revokeActiveUrl();
            setActiveId(null);
            setStatus('idle');
          }
        };
        audio.onerror = () => {
          if (requestSeqRef.current === seq) {
            audioRef.current = null;
            revokeActiveUrl();
            speakWithBrowserFallback(postId, cleaned, lang, seq);
          }
        };

        await audio.play();
        if (requestSeqRef.current === seq) {
          setStatus('playing');
        }
      } catch {
        if (requestSeqRef.current === seq) {
          speakWithBrowserFallback(postId, cleaned, lang, seq);
        }
      }
    },
    [activeId, status, voicePreset, fetchAudioBlob, stopListening, speakWithBrowserFallback]
  );

  return (
    <ListenContext.Provider
      value={{
        activeId,
        status,
        voicePreset,
        setVoicePreset,
        prefetchListen,
        toggleListen,
        stopListening,
      }}
    >
      {children}
    </ListenContext.Provider>
  );
};

export function useListenLoud() {
  return useContext(ListenContext);
}

interface ListenLoudButtonProps {
  postId: string;
  text: string;
  lang: string;
  compact?: boolean;
}

export const ListenLoudButton: React.FC<ListenLoudButtonProps> = ({
  postId,
  text,
  lang,
  compact = false,
}) => {
  const { activeId, status, toggleListen, prefetchListen } = useListenLoud();
  const isThisActive = activeId === postId;
  const isLoading = isThisActive && status === 'loading';
  const isPlaying = isThisActive && status === 'playing';

  return (
    <button
      type="button"
      onMouseEnter={() => prefetchListen(text, lang)}
      onFocus={() => prefetchListen(text, lang)}
      onPointerDown={() => prefetchListen(text, lang)}
      onClick={(e) => {
        e.stopPropagation();
        toggleListen(postId, text, lang);
      }}
      aria-pressed={isThisActive}
      aria-label={isPlaying ? 'Stop listening aloud' : 'Listen loud to this post'}
      className={`inline-flex items-center gap-1 rounded-sm border font-label uppercase transition-colors duration-state-change whitespace-nowrap cursor-pointer ${
        compact ? 'px-2 py-0.5 text-label-sm' : 'px-gutter-sm py-1 text-label-sm'
      } ${
        isThisActive
          ? 'border-light-primary dark:border-dark-primary bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
          : 'border-light-outline-variant dark:border-dark-outline-variant text-light-primary dark:text-dark-primary hover:border-light-primary dark:hover:border-dark-primary hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
      }`}
    >
      <span className="material-symbols-outlined text-title-md" aria-hidden="true">
        {isLoading ? 'hourglass_top' : isPlaying ? 'stop_circle' : 'volume_up'}
      </span>
      <span>{isLoading ? 'Loading Audio...' : isPlaying ? 'Stop' : 'Listen Loud'}</span>
    </button>
  );
};
