import type { Language } from '../types';
import { hasNativeSpeech, NativeSpeech } from './native';
import { downloadNativeSpeechModel, startNativeVoice } from './nativeVoice';
import type { SpeechModelProgress } from './nativeVoice';

interface SpeechResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}

interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

type RecognitionConstructor = new () => RecognitionLike;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

export function isVoiceRecognitionSupported(): boolean {
  return hasNativeSpeech() || recognitionConstructor() !== null;
}

/** Android only: fetch the offline speech model the first time a phone without a speech service needs it. */
export function downloadSpeechModel(onProgress?: (progress: SpeechModelProgress) => void): Promise<void> {
  if (!hasNativeSpeech()) return Promise.reject(new Error('Offline speech is only in the Android app'));
  return downloadNativeSpeechModel(NativeSpeech, onProgress);
}

export function speechLocale(lang: Language): string {
  return lang === 'zh' ? 'zh-CN' : 'en-US';
}

export interface VoiceSession {
  stop: () => void;
  abort: () => void;
}

export function startVoiceRecognition(options: {
  lang: Language;
  onTranscript: (text: string, final: boolean) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}): VoiceSession | null {
  // The Android WebView exposes webkitSpeechRecognition but it never works there; use the plugin.
  if (hasNativeSpeech()) return startNativeVoice(NativeSpeech, { ...options, lang: speechLocale(options.lang) });

  const Constructor = recognitionConstructor();
  if (!Constructor) return null;

  const recognition = new Constructor();
  recognition.lang = speechLocale(options.lang);
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onresult = event => {
    let transcript = '';
    let final = false;
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      transcript += result[0]?.transcript ?? '';
      if (result.isFinal) final = true;
    }
    if (transcript) options.onTranscript(transcript, final);
  };
  recognition.onerror = event => {
    options.onError?.(event.error);
  };
  recognition.onend = () => {
    options.onEnd?.();
  };

  try {
    recognition.start();
  } catch {
    return null;
  }

  let active = true;
  return {
    stop: () => {
      if (!active) return;
      active = false;
      recognition.stop();
    },
    abort: () => {
      if (!active) return;
      active = false;
      recognition.abort();
    }
  };
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speakText(text: string, lang: Language): void {
  if (!isSpeechSynthesisSupported() || !text.trim()) return;
  const clean = text.replace(/[#*_`>\[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (!clean) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(clean);
  utterance.lang = lang === 'zh' ? 'zh-CN' : 'en-US';
  utterance.rate = 1;
  window.speechSynthesis.speak(utterance);
}

export function stopSpeaking(): void {
  if (isSpeechSynthesisSupported()) window.speechSynthesis.cancel();
}
