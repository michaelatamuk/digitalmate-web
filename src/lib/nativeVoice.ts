// Type-only Capacitor imports: this module stays loadable in host tests. The plugin is
// registered in native.ts and handed in.
import type { PluginListenerHandle } from '@capacitor/core';

/** One event from the Android NativeSpeech plugin; `session` matches the number start() returned. */
export interface NativeSpeechEvent {
  session: number;
  type: 'result' | 'error' | 'end';
  text?: string;
  final?: boolean;
  error?: string;
}

/** Progress of the one-time offline model download. */
export interface SpeechModelProgress {
  received: number;
  total: number;
}

/**
 * `model` is the offline (sherpa-onnx) model: used only when the phone has no speech service.
 * "missing" means this build can download it; "unconfigured" means it has no address to download
 * from (public builds); "unsupported" means no offline engine for the phone (for example 32-bit).
 */
export interface NativeSpeechAvailability {
  available: boolean;
  engine?: 'system' | 'offline' | 'none';
  model?: 'installed' | 'missing' | 'unconfigured' | 'unsupported';
  modelBytes?: number;
}

export interface NativeSpeechPlugin {
  available: () => Promise<NativeSpeechAvailability>;
  start: (options: { lang: string }) => Promise<{ session: number }>;
  stop: () => Promise<void>;
  cancel: () => Promise<void>;
  downloadModel: () => Promise<void>;
  addListener: ((event: 'speech', listener: (event: NativeSpeechEvent) => void) => Promise<PluginListenerHandle>) &
    ((event: 'speechModel', listener: (event: SpeechModelProgress) => void) => Promise<PluginListenerHandle>);
}

export interface NativeVoiceOptions {
  lang: string;
  onTranscript: (text: string, final: boolean) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}

export interface NativeVoiceSession {
  stop: () => void;
  abort: () => void;
}

function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : 'error';
}

/**
 * Starts a native recognition session. The returned handle works at once even though the
 * plugin starts asynchronously: a stop or abort before it is running is honoured when it is.
 * onEnd fires exactly once, whatever ends the session.
 */
export function startNativeVoice(plugin: NativeSpeechPlugin, options: NativeVoiceOptions): NativeVoiceSession {
  let session: number | null = null;
  let handle: PluginListenerHandle | null = null;
  let ended = false;
  let wanted: 'run' | 'stop' | 'abort' = 'run';
  const early: NativeSpeechEvent[] = [];
  // Read through a function: stop/abort change it while the start-up below awaits.
  const intent = () => wanted;

  const finish = () => {
    if (ended) return;
    ended = true;
    void handle?.remove();
    handle = null;
    options.onEnd?.();
  };

  const handleEvent = (event: NativeSpeechEvent) => {
    if (ended || event.session !== session) return;
    if (event.type === 'result' && typeof event.text === 'string' && event.text) {
      options.onTranscript(event.text, event.final === true);
    } else if (event.type === 'error') {
      options.onError?.(event.error || 'error');
    } else if (event.type === 'end') {
      finish();
    }
  };

  const fail = (code: string) => {
    if (ended) return;
    if (wanted !== 'abort') options.onError?.(code);
    finish();
  };

  void (async () => {
    try {
      handle = await plugin.addListener('speech', event => {
        if (session === null) early.push(event);
        else handleEvent(event);
      });
      if (intent() !== 'run') return finish();
      const status = await plugin.available();
      // No speech service and no offline model yet: the page offers the one-time download.
      if (!status.available) return fail(status.model === 'missing' ? 'model-missing' : 'unavailable');
      if (intent() !== 'run') return finish();
      const started = await plugin.start({ lang: options.lang });
      session = started.session;
      early.splice(0).forEach(handleEvent);
      if (ended) return;
      if (intent() === 'abort') {
        await plugin.cancel();
        finish();
      } else if (intent() === 'stop') {
        await plugin.stop();
      }
    } catch (error) {
      fail(errorCodeOf(error));
    }
  })();

  return {
    stop: () => {
      if (ended || wanted !== 'run') return;
      wanted = 'stop';
      if (session !== null) void plugin.stop().catch(() => fail('error'));
    },
    abort: () => {
      if (ended || wanted === 'abort') return;
      wanted = 'abort';
      if (session !== null) {
        void plugin.cancel().catch(() => undefined);
        finish();
      }
    }
  };
}

/**
 * Downloads the offline model once (about 50 MB), reporting progress. The plugin checks every
 * file's SHA-256 and rejects with code "download-failed" if anything does not match.
 */
export async function downloadNativeSpeechModel(
  plugin: NativeSpeechPlugin,
  onProgress?: (progress: SpeechModelProgress) => void
): Promise<void> {
  const handle = await plugin.addListener('speechModel', progress => onProgress?.(progress));
  try {
    await plugin.downloadModel();
  } finally {
    void handle.remove();
  }
}
