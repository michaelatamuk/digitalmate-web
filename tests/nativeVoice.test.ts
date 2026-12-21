import { describe, expect, it } from 'vitest';
import type { PluginListenerHandle } from '@capacitor/core';
import { downloadNativeSpeechModel, startNativeVoice } from '../src/lib/nativeVoice';
import type {
  NativeSpeechAvailability,
  NativeSpeechEvent,
  NativeSpeechPlugin,
  SpeechModelProgress
} from '../src/lib/nativeVoice';

class FakeSpeech implements NativeSpeechPlugin {
  listener: ((event: NativeSpeechEvent) => void) | null = null;
  calls: string[] = [];
  isAvailable = true;
  model: NativeSpeechAvailability['model'] = 'installed';
  modelListener: ((event: SpeechModelProgress) => void) | null = null;
  downloadSteps: SpeechModelProgress[] = [];
  downloadError: { code: string } | null = null;
  startError: { code: string } | null = null;
  nextSession = 7;
  removed = 0;
  emitDuringStart: NativeSpeechEvent[] = [];

  async available(): Promise<NativeSpeechAvailability> {
    return { available: this.isAvailable, model: this.model };
  }

  async downloadModel() {
    this.calls.push('download');
    this.downloadSteps.forEach(step => this.modelListener?.(step));
    if (this.downloadError) throw this.downloadError;
  }

  async start(options: { lang: string }) {
    this.calls.push(`start:${options.lang}`);
    if (this.startError) throw this.startError;
    this.emitDuringStart.forEach(event => this.listener?.(event));
    return { session: this.nextSession };
  }

  async stop() {
    this.calls.push('stop');
  }

  async cancel() {
    this.calls.push('cancel');
  }

  addListener = ((event: 'speech' | 'speechModel', listener: (value: never) => void): Promise<PluginListenerHandle> => {
    if (event === 'speechModel') {
      this.modelListener = listener as (event: SpeechModelProgress) => void;
      return Promise.resolve({ remove: async () => { this.modelListener = null; } });
    }
    this.listener = listener as (event: NativeSpeechEvent) => void;
    return Promise.resolve({ remove: async () => { this.removed += 1; this.listener = null; } });
  }) as NativeSpeechPlugin['addListener'];

  emit(event: NativeSpeechEvent) {
    this.listener?.(event);
  }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function record() {
  const log: string[] = [];
  return {
    log,
    options: {
      lang: 'en-US',
      onTranscript: (text: string, final: boolean) => log.push(`${final ? 'final' : 'partial'}:${text}`),
      onError: (error: string) => log.push(`error:${error}`),
      onEnd: () => log.push('end')
    }
  };
}

describe('native voice session', () => {
  it('passes partial and final text through, then ends once', async () => {
    const plugin = new FakeSpeech();
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    expect(plugin.calls).toEqual(['start:en-US']);
    plugin.emit({ session: 7, type: 'result', text: 'plan a', final: false });
    plugin.emit({ session: 7, type: 'result', text: 'plan a trip', final: true });
    plugin.emit({ session: 7, type: 'end' });
    plugin.emit({ session: 7, type: 'end' });
    expect(log).toEqual(['partial:plan a', 'final:plan a trip', 'end']);
    expect(plugin.removed).toBe(1);
  });

  it('ignores events from another session', async () => {
    const plugin = new FakeSpeech();
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    plugin.emit({ session: 6, type: 'result', text: 'stale', final: true });
    plugin.emit({ session: 6, type: 'end' });
    expect(log).toEqual([]);
  });

  it('keeps events that arrive before start() has answered', async () => {
    const plugin = new FakeSpeech();
    plugin.emitDuringStart = [
      { session: 7, type: 'result', text: 'early', final: false },
      { session: 3, type: 'end' }
    ];
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    expect(log).toEqual(['partial:early']);
  });

  it('asks for the offline model when the phone has no speech service and no model yet', async () => {
    const plugin = new FakeSpeech();
    plugin.isAvailable = false;
    plugin.model = 'missing';
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    expect(log).toEqual(['error:model-missing', 'end']);
    expect(plugin.calls).toEqual([]);
  });

  it('does not offer a download when the build has no model address', async () => {
    const plugin = new FakeSpeech();
    plugin.isAvailable = false;
    plugin.model = 'unconfigured';
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    expect(log).toEqual(['error:unavailable', 'end']);
  });

  it('reports a device without a speech service', async () => {
    const plugin = new FakeSpeech();
    plugin.isAvailable = false;
    plugin.model = 'unsupported';
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    expect(log).toEqual(['error:unavailable', 'end']);
    expect(plugin.calls).toEqual([]);
  });

  it('reports a refused microphone with its code', async () => {
    const plugin = new FakeSpeech();
    plugin.startError = { code: 'not-allowed' };
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    expect(log).toEqual(['error:not-allowed', 'end']);
  });

  it('passes recognizer errors through and ends', async () => {
    const plugin = new FakeSpeech();
    const { log, options } = record();
    startNativeVoice(plugin, options);
    await settle();
    plugin.emit({ session: 7, type: 'error', error: 'network' });
    plugin.emit({ session: 7, type: 'end' });
    expect(log).toEqual(['error:network', 'end']);
  });

  it('stop asks the recognizer to finish and waits for the last result', async () => {
    const plugin = new FakeSpeech();
    const { log, options } = record();
    const session = startNativeVoice(plugin, options);
    await settle();
    session.stop();
    await settle();
    expect(plugin.calls).toEqual(['start:en-US', 'stop']);
    expect(log).toEqual([]);
    plugin.emit({ session: 7, type: 'result', text: 'done', final: true });
    plugin.emit({ session: 7, type: 'end' });
    expect(log).toEqual(['final:done', 'end']);
  });

  it('abort cancels and ends at once, dropping later events', async () => {
    const plugin = new FakeSpeech();
    const { log, options } = record();
    const session = startNativeVoice(plugin, options);
    await settle();
    session.abort();
    plugin.emit({ session: 7, type: 'result', text: 'late', final: true });
    await settle();
    expect(plugin.calls).toEqual(['start:en-US', 'cancel']);
    expect(log).toEqual(['end']);
  });

  it('a stop or abort before the plugin is ready never opens the microphone', async () => {
    for (const action of ['stop', 'abort'] as const) {
      const plugin = new FakeSpeech();
      const { log, options } = record();
      const session = startNativeVoice(plugin, options);
      session[action]();
      await settle();
      expect(plugin.calls).toEqual([]);
      expect(log).toEqual(['end']);
    }
  });
});

describe('offline speech model download', () => {
  it('reports progress and stops listening once done', async () => {
    const plugin = new FakeSpeech();
    plugin.downloadSteps = [{ received: 10, total: 100 }, { received: 100, total: 100 }];
    const seen: number[] = [];
    await downloadNativeSpeechModel(plugin, progress => seen.push(progress.received));
    expect(seen).toEqual([10, 100]);
    expect(plugin.calls).toEqual(['download']);
    await settle();
    expect(plugin.modelListener).toBeNull();
  });

  it('passes a failed download on and still stops listening', async () => {
    const plugin = new FakeSpeech();
    plugin.downloadError = { code: 'download-failed' };
    await expect(downloadNativeSpeechModel(plugin)).rejects.toEqual({ code: 'download-failed' });
    await settle();
    expect(plugin.modelListener).toBeNull();
  });
});
