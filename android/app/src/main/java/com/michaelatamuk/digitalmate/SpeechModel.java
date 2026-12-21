package com.michaelatamuk.digitalmate;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * The offline speech model: the small streaming Chinese+English zipformer from sherpa-onnx
 * (sherpa-onnx-streaming-zipformer-small-bilingual-zh-en-2023-02-16, int8). About 50 MB, so it is
 * not in the APK: it is downloaded once, on request, and every file is checked against a pinned
 * SHA-256 before it is used. A file that does not match is deleted, never loaded.
 */
final class SpeechModel {
    static final String ID = "zh-en-small-2023-02-16";

    static final class Part {
        final String name;
        final long size;
        final String sha256;

        Part(String name, long size, String sha256) {
            this.name = name;
            this.size = size;
            this.sha256 = sha256;
        }
    }

    static final Part ENCODER = new Part("encoder-epoch-99-avg-1.int8.onnx", 42980793L,
        "db6f51551762e40e549166fe041ea3e45464370b595e9ad23f06478ec3794fbb");
    static final Part DECODER = new Part("decoder-epoch-99-avg-1.int8.onnx", 3486740L,
        "4b618d383af304cfae281dbf0a53e8bf442c2f0502256cd5694bd6567ebdd834");
    static final Part JOINER = new Part("joiner-epoch-99-avg-1.int8.onnx", 3228485L,
        "bdda356d6f9b8c2d7cee9ee0e26075fa537490f7fd06520be408d287073667b9");
    static final Part TOKENS = new Part("tokens.txt", 56317L,
        "a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3");
    static final Part[] PARTS = { ENCODER, DECODER, JOINER, TOKENS };

    /** Written after every part has been verified; its presence is what "installed" means. */
    private static final String VERIFIED = ".verified";

    interface Progress {
        void onProgress(long received, long total);
    }

    private SpeechModel() {}

    static long totalBytes() {
        long total = 0;
        for (Part part : PARTS) total += part.size;
        return total;
    }

    static File dir(Context context) {
        return new File(new File(context.getFilesDir(), "speech-model"), ID);
    }

    static File file(Context context, Part part) {
        return new File(dir(context), part.name);
    }

    static boolean isInstalled(Context context) {
        File dir = dir(context);
        if (!new File(dir, VERIFIED).isFile()) return false;
        for (Part part : PARTS) {
            File file = new File(dir, part.name);
            if (!file.isFile() || file.length() != part.size) return false;
        }
        return true;
    }

    /** Downloads and verifies every missing part. Blocking: call it off the main thread. */
    static void download(Context context, String baseUrl, Progress progress) throws IOException {
        File dir = dir(context);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
        new File(dir, VERIFIED).delete();
        long total = totalBytes();
        long done = 0;
        for (Part part : PARTS) {
            File target = new File(dir, part.name);
            if (!(target.isFile() && target.length() == part.size && part.sha256.equals(sha256(target)))) {
                final long before = done;
                fetch(new URL(baseUrl + part.name), target, part, (received, ignored) ->
                    progress.onProgress(before + received, total));
            }
            done += part.size;
            progress.onProgress(done, total);
        }
        markVerified(dir);
    }

    /**
     * Debug builds only: adopts a copy pushed with
     * {@code adb push <files> /sdcard/Android/data/<package>/files/speech-model/}, after the same
     * checksum checks a download gets. Returns true when the model is installed afterwards.
     */
    static boolean importDebugCopy(Context context) {
        if ((context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return false;
        File external = context.getExternalFilesDir("speech-model");
        if (external == null || !external.isDirectory()) return false;
        File dir = dir(context);
        if (!dir.isDirectory() && !dir.mkdirs()) return false;
        try {
            for (Part part : PARTS) {
                File source = new File(external, part.name);
                if (!source.isFile() || source.length() != part.size || !part.sha256.equals(sha256(source))) {
                    return false;
                }
            }
            for (Part part : PARTS) copy(new File(external, part.name), new File(dir, part.name));
            markVerified(dir);
            return true;
        } catch (IOException error) {
            return false;
        }
    }

    private static void markVerified(File dir) throws IOException {
        File marker = new File(dir, VERIFIED);
        if (!marker.isFile() && !marker.createNewFile()) throw new IOException("Cannot write " + marker);
    }

    private static void fetch(URL url, File target, Part part, Progress progress) throws IOException {
        File partial = new File(target.getPath() + ".part");
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        connection.setInstanceFollowRedirects(true);
        try {
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + status + " for " + part.name);
            MessageDigest digest = newDigest();
            long received = 0;
            try (InputStream input = connection.getInputStream(); OutputStream output = new FileOutputStream(partial)) {
                byte[] buffer = new byte[1 << 16];
                int read;
                while ((read = input.read(buffer)) > 0) {
                    received += read;
                    if (received > part.size) throw new IOException(part.name + " is larger than expected");
                    output.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    progress.onProgress(received, part.size);
                }
            }
            String actual = hex(digest.digest());
            if (received != part.size || !part.sha256.equals(actual)) {
                throw new IOException(part.name + " failed its checksum");
            }
            target.delete();
            if (!partial.renameTo(target)) throw new IOException("Cannot move " + part.name + " into place");
        } finally {
            partial.delete();
            connection.disconnect();
        }
    }

    private static void copy(File source, File target) throws IOException {
        File partial = new File(target.getPath() + ".part");
        try (InputStream input = new FileInputStream(source); OutputStream output = new FileOutputStream(partial)) {
            byte[] buffer = new byte[1 << 16];
            int read;
            while ((read = input.read(buffer)) > 0) output.write(buffer, 0, read);
        }
        target.delete();
        if (!partial.renameTo(target)) throw new IOException("Cannot move " + target.getName() + " into place");
    }

    static String sha256(File file) throws IOException {
        MessageDigest digest = newDigest();
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[1 << 16];
            int read;
            while ((read = input.read(buffer)) > 0) digest.update(buffer, 0, read);
        }
        return hex(digest.digest());
    }

    private static MessageDigest newDigest() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException error) {
            throw new IOException(error);
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) out.append(String.format("%02x", value));
        return out.toString();
    }
}
