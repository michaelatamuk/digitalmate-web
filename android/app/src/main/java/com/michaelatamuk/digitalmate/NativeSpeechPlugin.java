package com.michaelatamuk.digitalmate;

import android.Manifest;
import android.content.Intent;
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
 * Speech-to-text through Android's own SpeechRecognizer, because the WebView has no
 * Web Speech recognition. Every event carries the session number returned by start(),
 * so the web layer can drop late events from an earlier session.
 *
 * Events ("speech"): {session, type: "result", text, final} | {session, type: "error", error}
 * | {session, type: "end"}. Error codes reuse the Web Speech names where one exists.
 */
@CapacitorPlugin(
    name = "NativeSpeech",
    permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class NativeSpeechPlugin extends Plugin {
    private static final String EVENT = "speech";

    private SpeechRecognizer recognizer;
    private int session = 0;

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()));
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

    @Override
    protected void handleOnPause() {
        // An app in the background may not keep the microphone open.
        getActivity().runOnUiThread(() -> endSession(true));
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        endSession(false);
        super.handleOnDestroy();
    }

    private void begin(PluginCall call) {
        String lang = call.getString("lang", "en-US");
        getActivity().runOnUiThread(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                call.reject("No speech recognition service on this device", "unavailable");
                return;
            }
            endSession(true);
            final int id = ++session;
            recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            recognizer.setRecognitionListener(new Listener(id));
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            JSObject result = new JSObject();
            result.put("session", id);
            call.resolve(result);
            recognizer.startListening(intent);
        });
    }

    /** Tears down the current recognizer; with notify, tells the page that the session ended. */
    private void endSession(boolean notify) {
        if (recognizer == null) return;
        int ended = session;
        session++;
        recognizer.cancel();
        recognizer.destroy();
        recognizer = null;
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

    private class Listener implements RecognitionListener {
        private final int id;
        private boolean done = false;

        Listener(int id) {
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
