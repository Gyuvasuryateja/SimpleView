import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { safeFetchJson } from './safeFetch';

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

interface ListenContextValue {
  activeId: string | null;
  status: 'idle' | 'loading' | 'playing';
  toggleListen: (postId: string, text: string, lang: string) => void;
  stopListening: () => void;
}

const ListenContext = createContext<ListenContextValue>({
  activeId: null,
  status: 'idle',
  toggleListen: () => {},
  stopListening: () => {},
});

export const ListenLoudProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing'>('idle');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const requestSeqRef = useRef<number>(0);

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

      // Avoid pretending to speak silence when browser has loaded voices and lacks this regional language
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
      utter.rate = 1.14;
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
      setActiveId(postId);
      setStatus('loading');

      try {
        const data = await safeFetchJson<{ audioBase64: string; mimeType?: string }>('/api/listen', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleaned, lang }),
          timeoutMs: 14000,
        });

        if (requestSeqRef.current !== seq) return;

        const mime = data.mimeType || 'audio/wav';
        const binary = atob(data.audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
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
    [activeId, status, stopListening, speakWithBrowserFallback]
  );

  return (
    <ListenContext.Provider value={{ activeId, status, toggleListen, stopListening }}>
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
  const { activeId, status, toggleListen } = useListenLoud();
  const isThisActive = activeId === postId;
  const isLoading = isThisActive && status === 'loading';
  const isPlaying = isThisActive && status === 'playing';

  return (
    <button
      type="button"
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
