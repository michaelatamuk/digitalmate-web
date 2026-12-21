# Offline speech on Android (team setup)

The Android app's mic normally uses the phone's own speech service (Google's on most phones).
Phones without one, such as Huawei phones without Google services, can use an offline
recognizer instead: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) running on the phone,
with a small Chinese + English model (about 50 MB). Recognition then happens on the phone; the
voice is not sent anywhere.

## Why the model is team-only

The model's licence has not been confirmed by its authors yet (its release archive has no
licence file). Until it is:

- Do **not** commit the model files, attach them to a public GitHub release, or put them in any
  public download location.
- Do **not** publish an APK that was built with a model address (see below).
- Keep the files and the team builds inside the team.

This repository is public, so the model is never in it. Builds have **no** model address by
default: a public build cannot download the model, and its mic simply reports that the phone has
no speech service.

## The model files

All four files come from the `sherpa-onnx-streaming-zipformer-small-bilingual-zh-en-2023-02-16`
archive in the sherpa-onnx `asr-models` release. Use the top-level files, not the `64/` or `96/`
folders. The app checks every file's size and SHA-256 and refuses anything that does not match.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `encoder-epoch-99-avg-1.int8.onnx` | 42980793 | `db6f51551762e40e549166fe041ea3e45464370b595e9ad23f06478ec3794fbb` |
| `decoder-epoch-99-avg-1.int8.onnx` | 3486740 | `4b618d383af304cfae281dbf0a53e8bf442c2f0502256cd5694bd6567ebdd834` |
| `joiner-epoch-99-avg-1.int8.onnx` | 3228485 | `bdda356d6f9b8c2d7cee9ee0e26075fa537490f7fd06520be408d287073667b9` |
| `tokens.txt` | 56317 | `a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3` |

Keep one copy of these four files on a team-only share.

## Option A: copy the model to a test phone (debug builds, no hosting)

Debug builds adopt a copy pushed with `adb` the first time the mic is used.

```bash
adb push encoder-epoch-99-avg-1.int8.onnx decoder-epoch-99-avg-1.int8.onnx \
  joiner-epoch-99-avg-1.int8.onnx tokens.txt \
  /sdcard/Android/data/com.michaelatamuk.digitalmate/files/speech-model/
```

Install the debug app first, so the folder belongs to it. Open the app and tap the mic. After
the checksum check, the model is copied into the app's private storage, and the pushed copy can
be deleted. Release builds ignore this folder.

## Option B: team builds that download the model

1. Put the four files on a server only the team can reach (an internal web server, or one
   behind the team VPN), all in one folder, served over HTTPS.
   Do not use a private GitHub repository: the app would need a GitHub token inside the APK.
2. Build with that folder's address:

   ```bash
   cd android
   ./gradlew assembleRelease -PspeechModelBaseUrl=https://speech.internal.example/model/
   ```

   The address must start with `https://` (debug builds also accept `http://`) and should end
   with `/`.
3. Share the resulting APK inside the team only.

On a phone without a speech service, the first tap on the mic asks before downloading the
model (about 50 MB, once) and shows progress. The model is kept for later sessions.

## What to expect

- Text appears while speaking; listening stops at the first pause, as with Google's recognizer.
  Tap the mic again for the next sentence.
- It understands Chinese and English, including both in one sentence. English comes out in
  sentence case.
- The first use after starting the app takes a few seconds to load the model. After that,
  recognition keeps up with speech.
- Offline recognition is only in 64-bit builds: phones (arm64) and the emulator (x86_64, debug
  builds). A 32-bit phone has no offline recognizer.

## Checking it on an emulator

The emulator usually has Google's speech service, so the app uses that and not the offline
engine. To test the offline engine itself, push the model (Option A) and some 16 kHz mono
`.wav` clips, then run the instrumentation test:

```bash
adb push clip1.wav clip2.wav /sdcard/Android/data/com.michaelatamuk.digitalmate/files/speech-test/
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -e class com.michaelatamuk.digitalmate.OfflineSpeechTest \
  com.michaelatamuk.digitalmate.test/androidx.test.runner.AndroidJUnitRunner
adb logcat -d -s OfflineSpeechTest:I
```

The log shows the recognized text for each clip. Use `adb` directly as shown: Gradle's
`connectedAndroidTest` uninstalls the app afterwards, which deletes the pushed model.

## When the licence is confirmed

If the authors confirm a licence that allows redistribution, update `NOTICE`, and the model can
then be hosted publicly and a public default address set in `android/app/build.gradle`.
