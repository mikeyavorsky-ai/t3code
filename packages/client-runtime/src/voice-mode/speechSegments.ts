const MAX_SEGMENT_CHARS = 240;

function speakableLine(line: string): string {
  if (/^\s*\|/.test(line) || /^\s*([-*_]\s*){3,}$/.test(line)) return "";
  return line
    .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/`+/g, "")
    .replace(/~~/g, "")
    .replace(/(^|[^\w*])[*_]{1,3}(?=\S)/g, "$1")
    .replace(/(\S)[*_]{1,3}(?=[^\w*]|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Splits an assistant message into short pieces to read aloud, leaving out code and tables.
 * Appending to `markdown` only ever changes the last piece, so a reply can be read while it streams.
 */
export function speechSegments(markdown: string): string[] {
  const segments: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (marker?.startsWith(fence)) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    for (const sentence of speakableLine(line).split(/(?<=[.!?])\s+/)) {
      let current = "";
      for (const word of sentence.split(" ")) {
        if (current && current.length + word.length + 1 > MAX_SEGMENT_CHARS) {
          segments.push(current);
          current = "";
        }
        current = current ? `${current} ${word}` : word.slice(0, 2000);
      }
      if (/[\p{L}\p{N}]/u.test(current)) segments.push(current);
    }
  }
  return segments;
}
