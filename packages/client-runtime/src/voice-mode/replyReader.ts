import { speechSegments } from "./speechSegments.ts";

export interface VoiceModeMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly streaming: boolean;
  /** Server time, only ever compared with other messages of the same thread. */
  readonly createdAt: number;
}

/** Turns a thread's messages into what has not been read aloud yet. */
export class ReplyReader {
  private readonly read = new Map<string, number>();
  private baseline: number | null;

  /** A thread that does not exist yet has nothing to skip. */
  constructor(newThread: boolean) {
    this.baseline = newThread ? -Infinity : null;
  }

  next(messages: ReadonlyArray<VoiceModeMessage>): string[] {
    if (this.baseline === null) {
      this.baseline = messages.reduce(
        (latest, each) => Math.max(latest, each.createdAt),
        -Infinity,
      );
      this.skip(messages);
      // Keep reading a reply that was still being written when voice mode started.
      for (const message of messages) {
        if (message.role === "assistant" && message.streaming)
          this.read.set(message.id, Math.max(0, speechSegments(message.text).length - 1));
      }
      return [];
    }
    const fresh: string[] = [];
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      const read = this.read.get(message.id);
      // Scrolling back loads older replies; those were never part of this conversation.
      if (read === Infinity || (read === undefined && message.createdAt <= this.baseline)) continue;
      const segments = speechSegments(message.text);
      const ready = message.streaming ? segments.slice(0, -1) : segments;
      fresh.push(...ready.slice(read ?? 0));
      this.read.set(message.id, message.streaming ? Math.max(read ?? 0, ready.length) : Infinity);
    }
    return fresh;
  }

  /** Marks everything so far as read, including the rest of a reply still being written. */
  skip(messages: ReadonlyArray<VoiceModeMessage>) {
    for (const message of messages) {
      if (message.role === "assistant") this.read.set(message.id, Infinity);
    }
  }
}
