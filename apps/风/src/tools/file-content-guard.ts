/**
 * Shared guard for tool-output markers that must never be written into files.
 * A model that copies a whole tool result into a write/edit call otherwise
 * persists read/bash/powershell continuation hints as file content.
 */

export interface TruncationMarkerHit {
  /** Human-readable marker name plus the matched text. */
  marker: string;
  /** 1-indexed line where the marker starts. */
  line: number;
  /** 1-indexed column where the marker starts. */
  column: number;
}

interface MarkerPattern {
  name: string;
  pattern: RegExp;
}

// Patterns follow the actual strings emitted in read.ts, output-accumulator.ts,
// truncate.ts and the shell output formatter in bash.ts. Kept as regex fragments
// so this guard module does not itself contain a literal continuation hint.
const MARKER_PATTERNS: MarkerPattern[] = [
  {
    name: 'read line-limit hint',
    pattern: /\[\d+ more lines in file\. Use offset=\d+ to continue\.\]/,
  },
  {
    name: 'read chunk hint',
    pattern: /\[Showing lines \d+-\d+ of \d+(?: \([^)]*limit\))?\. Use offset=\d+ to continue\.\]/,
  },
  {
    name: 'read long-line hint',
    pattern: /\[Line \d+ is [^\]]+exceeds [^\]]+limit\. Use bash:[^\]]+\]/,
  },
  {
    name: 'shell middle omission',
    pattern: /\[\.\.\. middle omitted \.\.\.\]/,
  },
  {
    name: 'shell byte omission',
    pattern: /\[\.\.\. \d+ bytes omitted \.\.\.\]/,
  },
  {
    name: 'truncated line suffix',
    pattern: /\.\.\. \[truncated\]/,
  },
  {
    name: 'shell head-and-tail hint',
    pattern: /\[Showing head and tail[^\]]*Full output:[^\]]+\]/,
  },
];

/** Return the earliest tool-output marker found in content, or null. */
export function findTruncationMarker(content: string): TruncationMarkerHit | null {
  let first: { hit: RegExpExecArray; name: string } | null = null;
  for (const { name, pattern } of MARKER_PATTERNS) {
    const match = pattern.exec(content);
    if (!match) continue;
    if (!first || match.index < first.hit.index) {
      first = { hit: match, name };
    }
  }
  if (!first) return null;

  const before = content.slice(0, first.hit.index);
  return {
    marker: `${first.name}: ${first.hit[0]}`,
    line: before.split('\n').length,
    column: first.hit.index - before.lastIndexOf('\n'),
  };
}
