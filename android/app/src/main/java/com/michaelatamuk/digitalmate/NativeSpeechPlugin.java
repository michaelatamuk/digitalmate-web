package com.michaelatamuk.digitalmate;

import android.Manifest;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * Speech-to-text for the Android app, because the WebView has no Web Speech recognition.
 *
 * It prefers the phone's own speech service (SpeechRecognizer). A phone without one (for example
 * a Huawei phone without Google services) uses the on-device sherpa-onnx engine instead, once
 * its model has been downloaded with downloadModel().
 *
 * Every event carries the session number returned by start(), so the web layer can drop late
 * events from an earlier session. Events ("speech"): {session, type: "result", text, final} |
 * {session, type: "error", error} | {session, type: "end"}. Model download progress
 * ("speechModel"): {received, total}. Error codes reuse the Web Speech names where one exists;
 * "model-missing" means the offline model must be downloaded first.
 *
 * The model can only be downloaded when the build was given an address
 * (-PspeechModelBaseUrl). Public builds have none, so they never fetch it; debug builds can
 * still use a copy pushed with adb. See docs/android-offline-speech.md.
 */
@CapacitorPlugin(
    name = "NativeSpeech",
    permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class NativeSpeechPlugin extends Plugin {
    private static final String EVENT = "speech";
    private static final String MODEL_EVENT = "speechModel";

    // Touched on the main thread only.
    private SpeechRecognizer recognizer;
    private OfflineSpeech offline;
    private int session = 0;
    private boolean downloading = false;

    @PluginMethod
    public void available(PluginCall call) {
        boolean system = SpeechRecognizer.isRecognitionAvailable(getContext());
        String model = modelState();
        JSObject result = new JSObject();
        result.put("available", system || "installed".equals(model));
        result.put("engine", system ? "system" : "installed".equals(model) ? "offline" : "none");
        result.put("model", model);
        result.put("modelBytes", SpeechModel.totalBytes());
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermission");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void microphonePermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            begin(call);
        } else {
            call.reject("Microphone permission was not granted", "not-allowed");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (recognizer != null) recognizer.stopListening();
            if (offline != null) offline.stop();
            call.resolve();
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            endSession(true);
            call.resolve();
        });
    }

    /** Downloads and verifies the offline model (about 50 MB), reporting progress as it goes. */
    @PluginMethod
    public void downloadModel(PluginCall call) {
        if (!OfflineSpeech.supported()) {
            call.reject("Offline speech is not available on this device", "unsupported");
            return;
        }
        String baseUrl = modelBaseUrl();
        if (baseUrl.isEmpty()) {
            call.reject("This build has no address for the offline speech model", "download-disabled");
            return;
        }
        synchronized (this) {
            if (downloading) {
                call.reject("The speech model is already downloading", "busy");
                return;
            }
            downloading = true;
        }
        new Thread(() -> {
            long[] lastSent = { -1 };
            try {
                SpeechModel.download(getContext(), baseUrl, (received, total) -> {
                    // About one event per megabyte is plenty for a progress line.
                    if (received == total || received - lastSent[0] >= 1 << 20) {
                        lastSent[0] = received;
                        JSObject progress = new JSObject();
                        progress.put("received", received);
                        progress.put("total", total);
                        notifyListeners(MODEL_EVENT, progress);
                    }
                });
                call.resolve();
            } catch (Exception error) {
                call.reject("The speech model could not be downloaded: " + error.getMessage(), "download-failed");
            } finally {
                synchronized (this) {
                    downloading = false;
                }
            }
        }, "speech-model-download").start();
    }

    @Override
    protected void handleOnPause() {
        // An app in the background may not keep the microphone open.
        getActivity().runOnUiThread(() -> endSession(true));
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        endSession(false);
        OfflineSpeech.releaseShared();
        super.handleOnDestroy();
    }

    /**
     * "installed": ready. "missing": downloadable from this build's address. "unconfigured": this
     * build has no address (the public default). "unsupported": no offline engine for this phone.
     */
    private String modelState() {
        if (!OfflineSpeech.supported()) return "unsupported";
        if (SpeechModel.isInstalled(getContext()) || SpeechModel.importDebugCopy(getContext())) return "installed";
        return modelBaseUrl().isEmpty() ? "unconfigured" : "missing";
    }

    /** The build's model address, or "" when it has none. Plain http only in debug builds. */
    private String modelBaseUrl() {
        String url = BuildConfig.SPEECH_MODEL_BASE_URL == null ? "" : BuildConfig.SPEECH_MODEL_BASE_URL.trim();
        if (url.isEmpty()) return "";
        boolean debug = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!url.startsWith("https://") && !(debug && url.startsWith("http://"))) return "";
        return url.endsWith("/") ? url : url + "/";
    }

    private void begin(PluginCall call) {
        String lang = call.getString("lang", "en-US");
        getActivity().runOnUiThread(() -> {
            if (SpeechRecognizer.isRecognitionAvailable(getContext())) {
                beginSystem(call, lang);
                return;
            }
            String model = modelState();
            if ("installed".equals(model)) {
                beginOffline(call);
            } else if ("missing".equals(model)) {
                call.reject("The offline speech model has not been downloaded", "model-missing");
            } else {
                call.reject("No speech recognition on this device", "unavailable");
            }
        });
    }

    private void beginSystem(PluginCall call, String lang) {
        endSession(true);
        final int id = ++session;
        recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
        recognizer.setRecognitionListener(new SystemListener(id));
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        resolveSession(call, id, "system");
        recognizer.startListening(intent);
    }

    /** The bilingual model hears Chinese and English alike, so the language is not passed on. */
    private void beginOffline(PluginCall call) {
        endSession(true);
        final int id = ++session;
        offline = new OfflineSpeech();
        resolveSession(call, id, "offline");
        offline.start(getContext(), new OfflineSpeech.Listener() {
            @Override
            public void onText(String text, boolean isFinal) {
                getActivity().runOnUiThread(() -> {
                    if (id != session) return;
                    JSObject extra = new JSObject();
                    extra.put("text", text);
                    extra.put("final", isFinal);
                    emit(id, "result", extra);
                });
            }

            @Override
            public void onError(String code) {
                getActivity().runOnUiThread(() -> {
                    if (id != session) return;
                    JSObject extra = new JSObject();
                    extra.put("error", code);
                    emit(id, "error", extra);
                });
            }

            @Override
            public void onEnd() {
                getActivity().runOnUiThread(() -> {
                    if (id != session) return;
                    offline = null;
                    session++;
                    emit(id, "end", null);
                });
            }
        });
    }

    private void resolveSession(PluginCall call, int id, String engine) {
        JSObject result = new JSObject();
        result.put("session", id);
        result.put("engine", engine);
        call.resolve(result);
    }

    /** Tears down whichever engine is running; with notify, tells the page the session ended. */
    private void endSession(boolean notify) {
        if (recognizer == null && offline == null) return;
        int ended = session;
        session++;
        if (recognizer != null) {
            recognizer.cancel();
            recognizer.destroy();
            recognizer = null;
        }
        if (offline != null) {
            offline.cancel();
            offline = null;
        }
        if (notify) emit(ended, "end", null);
    }

    private void emit(int id, String type, JSObject extra) {
        JSObject event = extra == null ? new JSObject() : extra;
        event.put("session", id);
        event.put("type", type);
        notifyListeners(EVENT, event);
    }

    private static String firstResult(Bundle bundle) {
        if (bundle == null) return "";
        ArrayList<String> texts = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return texts == null || texts.isEmpty() || texts.get(0) == null ? "" : texts.get(0);
    }

    static String errorCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "no-speech";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "not-allowed";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
                return "network";
            case SpeechRecognizer.ERROR_AUDIO:
                return "audio-capture";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "busy";
            case SpeechRecognizer.ERROR_CLIENT:
                return "aborted";
            case 12: // ERROR_LANGUAGE_NOT_SUPPORTED (API 31)
            case 13: // ERROR_LANGUAGE_UNAVAILABLE (API 31)
                return "language-not-supported";
            default:
                return "error-" + error;
        }
    }

    private class SystemListener implements RecognitionListener {
        private final int id;
        private boolean done = false;

        SystemListener(int id) {
            this.id = id;
        }

        private boolean current() {
            return !done && id == session && recognizer != null;
        }

        private void finish() {
            done = true;
            if (recognizer != null && id == session) {
                recognizer.destroy();
                recognizer = null;
                session++;
            }
            emit(id, "end", null);
        }

        @Override
        public void onPartialResults(Bundle partialResults) {
            if (!current()) return;
            String text = firstResult(partialResults);
            if (text.isEmpty()) return;
            JSObject extra = new JSObject();
            extra.put("text", text);
            extra.put("final", false);
            emit(id, "result", extra);
        }

        @Override
        public void onResults(Bundle results) {
            if (!current()) return;
            String text = firstResult(results);
            if (!text.isEmpty()) {
                JSObject extra = new JSObject();
                extra.put("text", text);
                extra.put("final", true);
                emit(id, "result", extra);
            }
            finish();
        }

        @Override
        public void onError(int error) {
            if (!current()) return;
            JSObject extra = new JSObject();
            extra.put("error", errorCode(error));
            emit(id, "error", extra);
            finish();
        }

        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int eventType, Bundle params) {}
    }
}
