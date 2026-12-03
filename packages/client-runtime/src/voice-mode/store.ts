import type { VoiceModeSession } from "./session.ts";

/** The app has one microphone, so at most one conversation. */
export class VoiceModeStore {
  private current: VoiceModeSession | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly get = () => this.current;

  set(session: VoiceModeSession | null) {
    const previous = this.current;
    if (previous === session) return;
    this.current = session;
    previous?.stop();
    for (const listener of this.listeners) listener();
  }

  /** Forgets `session` unless another one already took its place. */
  clear(session: VoiceModeSession) {
    if (this.current === session) this.set(null);
  }
}
