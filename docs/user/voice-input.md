# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit.

## Choose where audio goes

- **Web and desktop**: Nothing is recorded or sent until you choose a destination in **Settings → Voice → Transcribe with**:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter, ElevenLabs)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. For OpenRouter you can choose **Sign in with OpenRouter** instead of pasting a key. Dictation starts on a default OpenRouter model; each user can pick another from its live STT catalog in **Settings → Voice**, and T3 Code requests zero data retention.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep T3 Code open while dictating on Android.

## Set up a local transcription model

In **Settings → Voice → Transcription**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (disable if live preview lags).
- **Unload now** in **Advanced** frees the loaded model from memory while the engine is idle. The model stays downloaded and selected and loads again when you next transcribe.

## Dictate and shortcuts

- Press the microphone button or `mod+shift+d` to start/stop (`Esc` discards; max recording length: **5 minutes**).
- Configure tap vs. hold behavior in **Settings → Voice → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Voice mode

Voice mode is a spoken conversation with a thread on the Mac app, web and iPhone: you talk, what you said is sent as a normal message, and replies are read aloud while they are written. Everything stays in the thread's transcript.

- **Set up**: In **Settings → Voice → Voice mode**, enter the address of a speech server that offers OpenAI-style `/v1/audio/transcriptions` and `/v1/audio/speech`, such as Switchboard's Voice Gateway. The setting belongs to an environment, and the environment calls the server, so a server that only admits one caller must admit that machine. Use **Test** to check both directions.
- **Talk**: Press the waveform button between the microphone and **Send**; press it again to stop. Pause to send; **Pause before sending** sets how long (two seconds by default). Anything already in the composer, including attachments, is sent with what you say.
- **Smart listening** (off by default): Sends sooner when you sound finished and waits out the pause when you don't. It judges the sound of your voice with the open source [Smart Turn](https://github.com/pipecat-ai/smart-turn) model, which runs on the environment and is downloaded once when you turn it on.
- **Microphone sensitivity** (Medium by default): Low and Medium ignore distant voices, and anything much quieter than you have been in this conversation. Choose High if you speak softly. Voice mode does not recognize who is speaking.
- **Interrupt by talking** (on by default): Talk over a reply for about half a second to stop it; what you say is sent. A noise that turns out not to be you lets the reply carry on. This needs headphones or echo cancellation, such as a recent iPhone or the desktop app; otherwise the microphone is off while a reply is read. **Skip** also stops reading. Code blocks and tables are not read.
- **Answer on screen**: Voice mode never answers approvals or questions. It tells you one is open and waits.
- **Turning it off**: Voice mode stops listening and reading at once, but what you already said, even mid-sentence, is still transcribed into the text box, unsent, so you can finish the thought by typing.
- **It stops** when you leave the thread, when the gateway or microphone fails, and, on iPhone, when the app goes to the background or you start dictating.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** (off by default): Sends the finished transcript and surrounding draft text (never audio) to your [text generation model](./text-generation.md) (or a dedicated **Cleanup model**) to fix punctuation, numbers, and spoken self-corrections (optionally using a custom **Correction cue** like "scratch that"). Press **Skip** during cleanup to insert raw text.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices in **Settings → Voice**—T3 Code uses the first connected device in the list.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.
