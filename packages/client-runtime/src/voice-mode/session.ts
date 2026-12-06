import type { VoiceModeSensitivity } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { isReplyEcho } from "./replyEcho.ts";
import { ReplyReader, type VoiceModeMessage } from "./replyReader.ts";
import { UsualVoiceLevel, utteranceLevelDbfs, VOICE_MODE_SENSITIVITY } from "./voiceLevel.ts";

export interface VoiceModeMicrophone {
  readonly open: (signal: AbortSignal) => Promise<void>;
  /** Resolves with one utterance as 16 kHz mono samples, or null once `signal` aborts. */
  readonly listen: (input: {
    readonly signal: AbortSignal;
    /** Ends listening early, resolving with the speech heard so far, or null when there is none. */
    readonly finish?: AbortSignal | undefined;
    readonly onLevel: (level: number) => void;
    readonly onHearing: (hearing: boolean) => void;
    /** Names the input once recording starts, when the platform can tell. */
    readonly onMicrophone?: ((id: string) => void) | undefined;
    /** Silence that ends an utterance. */
    readonly pauseMs: number;
    /** Level below which nothing counts as speech. */
    readonly quietestDbfs: number;
    /** Speech this long counts as someone talking; short by default. */
    readonly startVoicedMs?: number | undefined;
    /**
     * Listens while a reply plays. `onReady` says the microphone is open and will not hear the
     * reply; without it the result is null and playback goes ahead alone.
     */
    readonly overPlayback?: { readonly onReady: () => void } | undefined;
    /** Judges whether the utterance so far, at 16 kHz, sounds finished; may reject. */
    readonly isTurnComplete?: ((samples: Float32Array) => Promise<boolean>) | undefined;
  }) => Promise<Float32Array | null>;
  readonly close: () => void | Promise<void>;
}

export interface VoiceModePlayer {
  /** Resolves when the WAV file finished or `signal` aborted. */
  readonly play: (wav: Uint8Array, signal: AbortSignal) => Promise<void>;
  readonly close: () => void | Promise<void>;
}

export interface VoiceModeGatewayClient {
  readonly transcribe: (samples: Float32Array, signal: AbortSignal) => Promise<string>;
  readonly speak: (text: string, signal: AbortSignal) => Promise<Uint8Array>;
  /** Chance, 0 to 1, that the speaker has finished. */
  readonly detectTurn: (samples: Float32Array, signal: AbortSignal) => Promise<number>;
}

/** The composer showing the conversation; what was said joins its draft. */
export interface VoiceModeHost {
  /** Sends the draft as an ordinary message unless `send` is false. */
  readonly submit: (text: string, options: { readonly send: boolean }) => void | Promise<void>;
}

export interface VoiceModeThreadState {
  /** Null until the thread's messages are known. */
  readonly messages: ReadonlyArray<VoiceModeMessage> | null;
  readonly running: boolean;
  /** An approval or question is open; only the screen can answer it. */
  readonly needsAttention: boolean;
  /** The composer is busy with something else, such as dictation or editing a queued message. */
  readonly paused?: boolean;
}

export type VoiceModePhase =
  | "starting"
  | "listening"
  | "hearing"
  | "transcribing"
  /** The last voice was much quieter than usual, so it was not sent. */
  | "ignored"
  | "working"
  | "speaking"
  | "attention"
  | "paused"
  | "stopped";

export interface VoiceModeSnapshot {
  readonly threadId: string;
  readonly phase: VoiceModePhase;
  /** Turned off, still sending what was already said. */
  readonly turningOff: boolean;
}

export interface VoiceModeSessionInput {
  readonly threadId: string;
  readonly newThread: boolean;
  readonly microphone: VoiceModeMicrophone;
  readonly player: VoiceModePlayer;
  readonly gateway: VoiceModeGatewayClient;
  readonly attentionNotice: string;
  /** Read for each utterance, so a changed setting applies to the next one. */
  readonly listening: () => {
    readonly pauseMs: number;
    readonly smartListening: boolean;
    readonly sensitivity: VoiceModeSensitivity;
    readonly interruptByTalking: boolean;
  };
  readonly onStopped: (error: unknown) => void;
}

const TURN_COMPLETE = 0.5;
/** How long a conversation outlives its composer, e.g. while a draft becomes a thread. */
const HOST_GRACE_MS = 3_000;
/** Lets the speaker's tail die down before the microphone opens again. */
const SPEAKER_TAIL_MS = 200;
/** Talking over a reply must be deliberate: a cough or an "mm-hm" does not stop it. */
const INTERRUPT_VOICED_MS = 500;
const INTERRUPT_BELOW_VOICE_DB = 12;

const delay = (ms: number, signal: AbortSignal) =>
  Effect.runPromise(Effect.sleep(ms), { signal }).catch(() => {});

/**
 * One hands-free conversation with one thread. A reply waits for someone who is already talking.
 * Talking over it stops it, unless the microphone would hear the reply; then it stays closed
 * until the reply ends.
 */
export class VoiceModeSession {
  private readonly lifetime = new AbortController();
  private readonly turnedOff = new AbortController();
  private readonly reader: ReplyReader;
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<() => void>();
  private readonly input: VoiceModeSessionInput;
  private snapshot: VoiceModeSnapshot;
  private thread: VoiceModeThreadState = { messages: null, running: false, needsAttention: false };
  private queue: string[] = [];
  private host: VoiceModeHost | null = null;
  private hostGrace: AbortController | null = null;
  private wake = Promise.withResolvers<void>();
  private listening: AbortController | null = null;
  private speaking: AbortController | null = null;
  private hearing = false;
  private opened = false;
  private released = false;
  private transcribing = 0;
  private submissions: Promise<void> = Promise.resolve();
  private level = 0;
  private ignored = false;
  private skips = 0;
  private readonly usualVoice = new UsualVoiceLevel();

  constructor(input: VoiceModeSessionInput) {
    this.input = input;
    this.reader = new ReplyReader(input.newThread);
    this.snapshot = { threadId: input.threadId, phase: "starting", turningOff: false };
  }

  readonly getSnapshot = () => this.snapshot;
  readonly getLevel = () => this.level;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly subscribeLevel = (listener: () => void) => {
    this.levelListeners.add(listener);
    return () => void this.levelListeners.delete(listener);
  };

  /** Runs until stopped. Failures end the conversation through `onStopped`. */
  async run() {
    const { signal } = this.lifetime;
    try {
      await this.input.microphone.open(signal);
      this.opened = true;
      while (!signal.aborted && !this.turnedOff.signal.aborted) await this.step(signal);
      this.release();
      await this.submissions;
      this.stop();
    } catch (error) {
      this.stop(signal.aborted ? undefined : error);
    }
  }

  private async step(signal: AbortSignal) {
    if (this.queue.length > 0) {
      await this.readAloud(signal);
      return;
    }
    if (this.blocked) {
      this.publish();
      await this.wake.promise;
      return;
    }
    const listening = new AbortController();
    this.listening = listening;
    this.publish();
    const { pauseMs, smartListening, sensitivity } = this.input.listening();
    const { quietestDbfs, belowVoiceDb } = VOICE_MODE_SENSITIVITY[sensitivity];
    const samples = await this.input.microphone.listen({
      pauseMs,
      quietestDbfs,
      finish: this.turnedOff.signal,
      isTurnComplete: smartListening
        ? async (said) => (await this.input.gateway.detectTurn(said, signal)) >= TURN_COMPLETE
        : undefined,
      signal: AbortSignal.any([listening.signal, signal]),
      onLevel: (level) => this.setLevel(level),
      onMicrophone: (id) => this.usualVoice.use(id),
      onHearing: (hearing) => {
        this.hearing = hearing;
        if (hearing) this.ignored = false;
        this.publish();
        // Replies that arrived meanwhile waited for this person to finish.
        if (!hearing) this.yieldMicrophone();
      },
    });
    this.listening = null;
    this.hearing = false;
    this.setLevel(0);
    if (samples && !signal.aborted) void this.submit(samples, belowVoiceDb, signal);
  }

  /** Resolves with whether it counted as something to send, before waiting to send it. */
  private submit(
    samples: Float32Array,
    belowVoiceDb: number,
    signal: AbortSignal,
    readAloud: ReadonlyArray<string> = [],
  ): Promise<boolean> {
    const accepted = Promise.withResolvers<boolean>();
    this.transcribing++;
    this.publish();
    // In order, and without holding up the next utterance.
    this.submissions = this.submissions
      .then(async () => {
        if (signal.aborted) return;
        const level = utteranceLevelDbfs(samples);
        if (this.usualVoice.tooQuiet(level, belowVoiceDb)) {
          this.ignored = true;
          return;
        }
        const text = (await this.input.gateway.transcribe(samples, signal)).trim();
        if (signal.aborted || !/[\p{L}\p{N}]/u.test(text)) return;
        if (isReplyEcho(text, readAloud)) return;
        this.usualVoice.heard(level);
        accepted.resolve(true);
        // Sending now would answer an open approval or land in someone's queued edit.
        while ((!this.host || this.blocked) && !signal.aborted) await this.wake.promise;
        // Once turned off, the conversation is typed: the user finishes the thought.
        if (!signal.aborted)
          await this.host?.submit(text, { send: !this.turnedOff.signal.aborted });
      })
      .catch((error: unknown) => this.stop(error))
      .finally(() => {
        this.transcribing--;
        accepted.resolve(false);
        this.publish();
      });
    return accepted.promise;
  }

  /** Opens the microphone under a reply; null when it would hear the reply, or is not wanted. */
  private async listenOver(signal: AbortSignal, onTalking: () => void) {
    const { pauseMs, smartListening, sensitivity, interruptByTalking } = this.input.listening();
    if (!interruptByTalking || this.blocked) return null;
    const { quietestDbfs, belowVoiceDb } = VOICE_MODE_SENSITIVITY[sensitivity];
    const stopped = new AbortController();
    const ready = Promise.withResolvers<boolean>();
    let talked = false;
    const samples = this.input.microphone.listen({
      pauseMs,
      quietestDbfs: Math.max(
        quietestDbfs,
        VOICE_MODE_SENSITIVITY.medium.quietestDbfs,
        (this.usualVoice.dbfs ?? -100) - INTERRUPT_BELOW_VOICE_DB,
      ),
      startVoicedMs: INTERRUPT_VOICED_MS,
      overPlayback: { onReady: () => ready.resolve(true) },
      finish: this.turnedOff.signal,
      isTurnComplete: smartListening
        ? async (said) => (await this.input.gateway.detectTurn(said, signal)) >= TURN_COMPLETE
        : undefined,
      signal: AbortSignal.any([stopped.signal, signal]),
      onLevel: (level) => this.setLevel(level),
      onMicrophone: (id) => this.usualVoice.use(id),
      onHearing: (hearing) => {
        this.hearing = hearing;
        if (hearing) {
          talked = true;
          onTalking();
        } else stopped.abort();
        this.publish();
      },
    });
    samples.then(
      () => ready.resolve(false),
      () => ready.resolve(false),
    );
    if (!(await ready.promise)) return null;
    return { samples, belowVoiceDb, hasTalked: () => talked, stop: () => stopped.abort() };
  }

  private async readAloud(signal: AbortSignal) {
    const speaking = new AbortController();
    const { skips } = this;
    this.speaking = speaking;
    this.ignored = false;
    this.publish();
    const current = AbortSignal.any([speaking.signal, signal]);
    const synthesize = (text: string) => {
      const audio = this.input.gateway.speak(text, current);
      // Awaited later, or abandoned by an interruption.
      audio.catch(() => {});
      return { text, audio };
    };
    const read: string[] = [];
    let unfinished: string | null = null;
    let prepared: ReturnType<typeof synthesize> | null = synthesize(this.queue[0]!);
    const talk = await this.listenOver(signal, () => speaking.abort());
    try {
      while (this.queue.length > 0 && !current.aborted) {
        const text = this.queue.shift()!;
        read.push(text);
        unfinished = text;
        const next = prepared?.text === text ? prepared : synthesize(text);
        const following = this.queue[0];
        prepared = following === undefined ? null : synthesize(following);
        const wav = await next.audio;
        if (!current.aborted) await this.input.player.play(wav, current);
        if (!current.aborted) unfinished = null;
      }
    } catch (error) {
      if (!current.aborted) {
        talk?.stop();
        throw error;
      }
    } finally {
      this.speaking = null;
    }
    if (!talk?.hasTalked()) talk?.stop();
    this.publish();
    const samples = talk ? await talk.samples : null;
    this.hearing = false;
    this.setLevel(0);
    if (!talk?.hasTalked()) {
      await delay(SPEAKER_TAIL_MS, signal);
      return;
    }
    if (samples && (await this.submit(samples, talk.belowVoiceDb, signal, read))) this.interrupt();
    // Nobody meant to interrupt: pick the reply up from the sentence it stopped in.
    else if (unfinished !== null && this.skips === skips) this.queue.unshift(unfinished);
  }

  /** Follows the thread; called whenever its messages or status change. */
  observe(thread: VoiceModeThreadState) {
    if (this.lifetime.signal.aborted) return;
    const asked = thread.needsAttention && !this.thread.needsAttention;
    this.thread = thread;
    if (!this.turnedOff.signal.aborted) {
      if (thread.messages) this.queue.push(...this.reader.next(thread.messages));
      if (asked) this.queue.push(this.input.attentionNotice);
    }
    this.yieldMicrophone();
    this.publish();
    this.wakeUp();
  }

  /** Stops reading aloud and listens; the rest of the reply stays in the transcript. */
  readonly interrupt = () => {
    this.skips++;
    this.queue = [];
    if (this.thread.messages) this.reader.skip(this.thread.messages);
    this.speaking?.abort();
  };

  attachHost(host: VoiceModeHost) {
    this.hostGrace?.abort();
    this.host = host;
    this.wakeUp();
    return () => {
      if (this.host !== host) return;
      this.host = null;
      const grace = new AbortController();
      this.hostGrace = grace;
      void delay(HOST_GRACE_MS, grace.signal).then(() => {
        if (!grace.signal.aborted) this.stop();
      });
    };
  }

  /**
   * Stops listening and reading aloud. Speech already heard, including an utterance in progress,
   * is still transcribed into the draft, unsent, so the conversation carries on in text.
   */
  readonly turnOff = () => {
    if (this.turnedOff.signal.aborted || this.lifetime.signal.aborted) return;
    this.turnedOff.abort();
    this.interrupt();
    this.wakeUp();
    this.publish();
  };

  /** Ends at once, dropping anything not yet sent. */
  readonly stop = (error?: unknown) => {
    if (this.lifetime.signal.aborted) return;
    this.hostGrace?.abort();
    this.lifetime.abort();
    this.queue = [];
    this.wakeUp();
    this.setLevel(0);
    this.publish();
    this.release();
    this.input.onStopped(error);
  };

  private release() {
    if (this.released) return;
    this.released = true;
    void Promise.allSettled([
      Promise.resolve().then(() => this.input.microphone.close()),
      Promise.resolve().then(() => this.input.player.close()),
    ]);
  }

  private get blocked() {
    return this.thread.needsAttention || this.thread.paused === true;
  }

  private yieldMicrophone() {
    if (!this.hearing && (this.queue.length > 0 || this.blocked)) this.listening?.abort();
  }

  private wakeUp() {
    this.wake.resolve();
    this.wake = Promise.withResolvers<void>();
  }

  private setLevel(level: number) {
    if (this.level === level) return;
    this.level = level;
    for (const listener of this.levelListeners) listener();
  }

  private currentPhase(): VoiceModePhase {
    if (this.lifetime.signal.aborted) return "stopped";
    if (this.turnedOff.signal.aborted) return "transcribing";
    if (!this.opened) return "starting";
    if (this.speaking) return "speaking";
    if (this.hearing) return "hearing";
    if (this.transcribing > 0) return "transcribing";
    if (this.blocked) return this.thread.needsAttention ? "attention" : "paused";
    if (this.ignored) return "ignored";
    return this.thread.running ? "working" : "listening";
  }

  private publish() {
    const phase = this.currentPhase();
    const turningOff = this.turnedOff.signal.aborted && !this.lifetime.signal.aborted;
    if (phase === this.snapshot.phase && turningOff === this.snapshot.turningOff) return;
    this.snapshot = { ...this.snapshot, phase, turningOff };
    for (const listener of this.listeners) listener();
  }
}
