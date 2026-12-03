function pairs(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(1).map((word, at) => `${words[at]} ${word}`);
}

/**
 * Whether `heard` is the reply itself, picked up from the speaker: sending it would make the agent
 * answer itself. Short interruptions such as "stop" never count.
 */
export function isReplyEcho(heard: string, readAloud: ReadonlyArray<string>): boolean {
  const said = pairs(heard);
  if (said.length < 2) return false;
  const reply = new Set(pairs(readAloud.join(" ")));
  return said.filter((pair) => reply.has(pair)).length / said.length >= 0.6;
}
