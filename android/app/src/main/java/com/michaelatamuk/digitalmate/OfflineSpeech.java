package com.michaelatamuk.digitalmate;

import android.annotation.SuppressLint;
import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineRecognizer;
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;
import com.k2fsa.sherpa.onnx.QnnConfig;

/**
 * On-device recognition with sherpa-onnx for phones that have no speech service. One session
 * records 16 kHz mono from the microphone and ends at the first pause, like Android's own
 * recognizer, so the page treats both the same way.
 */
final class OfflineSpeech {
    interface Listener {
        void onText(String text, boolean isFinal);
        void onError(String code);
        void onEnd();
    }

    private static final int SAMPLE_RATE = 16000;
    private static final long NO_SPEECH_MS = 8000;
    private static final long MAX_SESSION_MS = 60000;
    /** Silence fed in before finishing, so the model flushes its last word (as sherpa-onnx's examples do). */
    private static final float[] TAIL = new float[SAMPLE_RATE * 6 / 10];
    private static OnlineRecognizer recognizer;
    private static boolean libraryMissing = false;

    private volatile boolean stopping = false;
    private volatile boolean cancelled = false;
    private Thread worker;

    /** False when the native library is not in this build (for example a 32-bit phone). */
    static boolean supported() {
        if (libraryMissing) return false;
        try {
            Class.forName("com.k2fsa.sherpa.onnx.OnlineRecognizer");
            return true;
        } catch (Throwable error) {
            libraryMissing = true;
            return false;
        }
    }

    /** Loading the model takes a second or two, so it is done once and kept. */
    private static synchronized OnlineRecognizer recognizer(Context context) {
        if (recognizer != null) return recognizer;
        OnlineModelConfig defaults = new OnlineModelConfig();
        OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig(
            SpeechModel.file(context, SpeechModel.ENCODER).getPath(),
            SpeechModel.file(context, SpeechModel.DECODER).getPath(),
            SpeechModel.file(context, SpeechModel.JOINER).getPath(),
            new QnnConfig()
        );
        OnlineModelConfig model = new OnlineModelConfig(
            transducer,
            defaults.getParaformer(),
            defaults.getZipformer2Ctc(),
            defaults.getNeMoCtc(),
            defaults.getToneCtc(),
            defaults.getKaldi(),
            SpeechModel.file(context, SpeechModel.TOKENS).getPath(),
            2,
            false,
            "cpu",
            "zipformer",
            defaults.getModelingUnit(),
            defaults.getBpeVocab()
        );
        OnlineRecognizerConfig base = new OnlineRecognizerConfig();
        OnlineRecognizerConfig config = new OnlineRecognizerConfig(
            new FeatureConfig(SAMPLE_RATE, 80, base.getFeatConfig().getDither()),
            model,
            base.getLmConfig(),
            base.getCtcFstDecoderConfig(),
            base.getHr(),
            base.getEndpointConfig(),
            true,
            "greedy_search",
            base.getMaxActivePaths(),
            "",
            base.getHotwordsScore(),
            "",
            "",
            0f
        );
        recognizer = new OnlineRecognizer(null, config);
        return recognizer;
    }

    static synchronized void releaseShared() {
        if (recognizer != null) {
            recognizer.release();
            recognizer = null;
        }
    }

    /** The model writes English in capitals; show it in sentence case. */
    static String tidy(String raw) {
        String text = raw == null ? "" : raw.trim().replaceAll("\\s+", " ");
        if (text.isEmpty()) return text;
        boolean hasLower = !text.equals(text.toUpperCase());
        if (hasLower) return text;
        String lower = text.toLowerCase();
        int first = 0;
        while (first < lower.length() && !Character.isLetter(lower.charAt(first))) first++;
        if (first >= lower.length()) return lower;
        return lower.substring(0, first) + Character.toUpperCase(lower.charAt(first)) + lower.substring(first + 1);
    }

    /** Recognizes a whole 16 kHz mono clip at once. Blocking; the instrumentation test uses it. */
    static String decode(Context context, float[] samples) {
        OnlineRecognizer engine = recognizer(context.getApplicationContext());
        OnlineStream stream = engine.createStream("");
        try {
            stream.acceptWaveform(samples, SAMPLE_RATE);
            stream.acceptWaveform(TAIL, SAMPLE_RATE);
            stream.inputFinished();
            while (engine.isReady(stream)) engine.decode(stream);
            return tidy(engine.getResult(stream).getText());
        } finally {
            stream.release();
        }
    }

    @SuppressLint("MissingPermission") // The plugin asks for RECORD_AUDIO before starting a session.
    void start(Context context, Listener listener) {
        Context app = context.getApplicationContext();
        worker = new Thread(() -> run(app, listener), "offline-speech");
        worker.start();
    }

    /** Finish at once with what was heard so far. */
    void stop() {
        stopping = true;
    }

    /** Drop everything; no more events. */
    void cancel() {
        cancelled = true;
        stopping = true;
    }

    @SuppressLint("MissingPermission")
    private void run(Context context, Listener listener) {
        AudioRecord record = null;
        OnlineStream stream = null;
        try {
            OnlineRecognizer engine = recognizer(context);
            int minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
            int chunk = SAMPLE_RATE / 10; // 100 ms
            record = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(minimum, chunk * 4));
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                if (!cancelled) listener.onError("audio-capture");
                return;
            }
            stream = engine.createStream("");
            record.startRecording();
            short[] pcm = new short[chunk];
            float[] samples = new float[chunk];
            String last = "";
            boolean heardSomething = false;
            long started = System.currentTimeMillis();
            while (!stopping) {
                long elapsed = System.currentTimeMillis() - started;
                // Give up on silence like Android does, and never keep the microphone open forever.
                if ((!heardSomething && elapsed > NO_SPEECH_MS) || elapsed > MAX_SESSION_MS) break;
                int read = record.read(pcm, 0, pcm.length);
                if (read < 0) {
                    if (!cancelled) listener.onError("audio-capture");
                    return;
                }
                if (read == 0) continue;
                float[] block = read == samples.length ? samples : new float[read];
                for (int i = 0; i < read; i++) block[i] = pcm[i] / 32768f;
                stream.acceptWaveform(block, SAMPLE_RATE);
                while (engine.isReady(stream)) engine.decode(stream);
                String text = tidy(engine.getResult(stream).getText());
                if (!text.isEmpty() && !text.equals(last)) {
                    last = text;
                    heardSomething = true;
                    if (!cancelled) listener.onText(text, false);
                }
                if (engine.isEndpoint(stream)) {
                    if (heardSomething) break;
                    engine.reset(stream); // silence before speech: keep waiting, as Android does
                }
            }
            if (cancelled) return;
            stream.acceptWaveform(TAIL, SAMPLE_RATE);
            stream.inputFinished();
            while (engine.isReady(stream)) engine.decode(stream);
            String text = tidy(engine.getResult(stream).getText());
            if (!text.isEmpty()) listener.onText(text, true);
            else if (!heardSomething) listener.onError("no-speech");
        } catch (Throwable error) {
            if (!cancelled) listener.onError("offline-failed");
        } finally {
            if (record != null) {
                try {
                    record.stop();
                } catch (IllegalStateException ignored) {
                    // never started
                }
                record.release();
            }
            if (stream != null) stream.release();
            if (!cancelled) listener.onEnd();
        }
    }
}
