import type { VoiceModePhase, VoiceModeSession } from "@t3tools/client-runtime/voice-mode";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useVoiceMode } from "../../voiceMode/useVoiceMode";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { VoiceInputPill, VoiceWaveform } from "./VoiceInputPill";

const PHASE_LABELS = {
  starting: msg`Starting…`,
  listening: msg({ context: "voice mode" })`Listening…`,
  hearing: msg({ context: "voice mode" })`Listening…`,
  transcribing: msg`Transcribing…`,
  ignored: msg`Too quiet, not sent`,
  working: msg({ context: "voice mode, the agent is busy" })`Working…`,
  speaking: msg({ context: "voice mode, reading a reply aloud" })`Speaking…`,
  attention: msg`Answer on screen`,
  paused: msg({ context: "voice mode" })`Paused`,
  stopped: msg({ context: "voice mode" })`Paused`,
} satisfies Record<VoiceModePhase, string | Msg>;

function VoiceModeStatus({ session, phase }: { session: VoiceModeSession; phase: VoiceModePhase }) {
  const gt = useGT();
  const m = useMessages();
  const level = useSyncExternalStore(session.subscribeLevel, session.getLevel);
  return (
    <VoiceInputPill>
      <div
        role="status"
        aria-label={gt`Voice mode: ${{ status: m(PHASE_LABELS[phase]) }}`}
        className="flex min-w-0 items-center gap-2 px-2.5"
      >
        <div className="flex w-12 shrink-0">
          <VoiceWaveform level={level} />
        </div>
        <span className="truncate text-xs text-muted-foreground @max-[480px]/composer-surface:hidden">
          {m(PHASE_LABELS[phase])}
        </span>
      </div>
      {phase === "speaking" ? (
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={(event) => event.preventDefault()}
          onClick={session.interrupt}
          className="shrink-0"
        >
          <T context="verb, stops reading a reply aloud">Skip</T>
        </Button>
      ) : null}
    </VoiceInputPill>
  );
}

/** Sits between dictation and Send, and stays in place while voice mode is on. */
export function ComposerVoiceModeControl({
  disabled,
  hidden,
  ...input
}: Parameters<typeof useVoiceMode>[0] & {
  readonly disabled: boolean;
  /** Dictation owns the row; an active conversation keeps its button. */
  readonly hidden: boolean;
}) {
  const gt = useGT();
  const { phase, session, turningOff, connected, toggle } = useVoiceMode(input);
  const active = session !== null && !turningOff;
  if (hidden && session === null) return null;
  const label = active ? gt`Turn off voice mode` : gt`Turn on voice mode`;
  return (
    <>
      {session && phase && !hidden ? <VoiceModeStatus session={session} phase={phase} /> : null}
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant={active ? "default" : "ghost"}
            aria-label={label}
            aria-pressed={active}
            disabled={
              turningOff || (!active && (disabled || !connected || input.threadId === null))
            }
            onPointerDown={(event) => event.preventDefault()}
            onClick={toggle}
            className="shrink-0"
          >
            <AudioLinesIcon />
          </Button>
        }
        label={label}
      />
    </>
  );
}
