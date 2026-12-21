package com.michaelatamuk.digitalmate;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assume.assumeTrue;

import android.content.Context;
import android.util.Log;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Runs the offline engine on a device or emulator. The model and sample clips are not in git
 * (about 50 MB, licence still being confirmed), so the test skips unless they were pushed:
 *
 *   adb push <model files> /sdcard/Android/data/com.michaelatamuk.digitalmate/files/speech-model/
 *   adb push <16 kHz mono .wav clips> /sdcard/Android/data/com.michaelatamuk.digitalmate/files/speech-test/
 */
@RunWith(AndroidJUnit4.class)
public class OfflineSpeechTest {
    private static final String TAG = "OfflineSpeechTest";

    private Context context() {
        return InstrumentationRegistry.getInstrumentation().getTargetContext();
    }

    @Test
    public void tidyTurnsCapitalEnglishIntoSentenceCase() {
        assertEquals("Hello world", OfflineSpeech.tidy("HELLO  WORLD "));
        assertEquals("昨天是 monday", OfflineSpeech.tidy("昨天是 MONDAY"));
        assertEquals("Already fine", OfflineSpeech.tidy("Already fine"));
        assertEquals("", OfflineSpeech.tidy(null));
    }

    @Test
    public void recognizesTheSampleClips() throws IOException {
        Context context = context();
        assumeTrue("offline engine not in this build", OfflineSpeech.supported());
        assumeTrue("model not pushed", SpeechModel.isInstalled(context) || SpeechModel.importDebugCopy(context));
        File clips = context.getExternalFilesDir("speech-test");
        File[] wavs = clips == null ? null : clips.listFiles((dir, name) -> name.endsWith(".wav"));
        assumeTrue("no sample clips pushed", wavs != null && wavs.length > 0);
        for (File wav : wavs) {
            long started = System.currentTimeMillis();
            String text = OfflineSpeech.decode(context, readWav(wav));
            Log.i(TAG, wav.getName() + " (" + (System.currentTimeMillis() - started) + " ms): " + text);
            assertFalse(wav.getName() + " gave no text", text.isEmpty());
        }
    }

    /** Reads a 16-bit PCM mono WAV into floats in [-1, 1]. */
    private static float[] readWav(File file) throws IOException {
        byte[] bytes = new byte[(int) file.length()];
        try (InputStream input = new FileInputStream(file)) {
            int offset = 0;
            while (offset < bytes.length) {
                int read = input.read(bytes, offset, bytes.length - offset);
                if (read < 0) break;
                offset += read;
            }
        }
        ByteBuffer buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int position = 12;
        while (position + 8 <= bytes.length) {
            String id = new String(bytes, position, 4, "US-ASCII");
            int size = buffer.getInt(position + 4);
            if (id.equals("data")) {
                int count = Math.min(size, bytes.length - position - 8) / 2;
                float[] samples = new float[count];
                for (int i = 0; i < count; i++) samples[i] = buffer.getShort(position + 8 + i * 2) / 32768f;
                return samples;
            }
            position += 8 + size + (size & 1);
        }
        throw new IOException("No data chunk in " + file.getName());
    }
}
