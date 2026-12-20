import { describe, expect, it } from 'vitest';
import type { PluginListenerHandle } from '@capacitor/core';
import { startNativeVoice } from '../src/lib/nativeVoice';
import type { NativeSpeechEvent, NativeSpeechPlugin } from '../src/lib/nativeVoice';

class FakeSpeech implements NativeSpeechPlugin {
  listener: ((event: NativeSpeechEvent) => void) | null = null;
  calls: string[] = [];
  isAvailable = true;
  startError: { code: string } | null = null;
  nextSession = 7;
  removed = 0;
  emitDuringStart: NativeSpeechEvent[] = [];

  async available() {
    return { available: this.isAvailable };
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

  async addListener(_event: 'speech', listener: (event: NativeSpeechEvent) => void): Promise<PluginListenerHandle> {
    this.listener = listener;
    return { remove: async () => { this.removed += 1; this.listener = null; } };
  }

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

  it('reports a device without a speech service', async () => {
    const plugin = new FakeSpeech();
    plugin.isAvailable = false;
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
