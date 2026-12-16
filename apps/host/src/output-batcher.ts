import { type JobOutputChunk, type JobOutputKind, type JobOutputMessage, JOB_OUTPUT_MAX_BYTES } from "@orca/protocol";

/** Maximum number of chunks per `jobOutput` (protocol limit). */
const MAX_CHUNKS_PER_MESSAGE = 256;

export interface OutputBatcherOptions {
  readonly jobId: string;
  readonly send: (message: JobOutputMessage) => void;
  readonly intervalMs: number;
  readonly maxBytes: number;
  /** Redacts secrets in the text before it leaves the host ("Environment and secrets" plugin). */
  readonly mask?: ((text: string) => string) | undefined;
}

/** UTF-8 length of a text in bytes. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Splits a text into pieces of at most `maxBytes` UTF-8 bytes without splitting characters. Empty texts yield no
 * pieces.
 */
export function splitText(text: string, maxBytes: number): string[] {
  const pieces: string[] = [];
  let current = "";
  let bytes = 0;
  for (const character of text) {
    const size = byteLength(character);
    if (bytes + size > maxBytes && current !== "") {
      pieces.push(current);
      current = "";
      bytes = 0;
    }
    current += character;
    bytes += size;
  }
  if (current !== "") {
    pieces.push(current);
  }
  return pieces;
}

/**
 * Collects a job's output and sends it bundled as `jobOutput` (FR-JOB-06): after `intervalMs` at the latest,
 * earlier as soon as a message would be full. `seq` counts from 1 and rises without gaps; the server deduplicates with it after
 * a reconnect.
 */
export class JobOutputBatcher {
  private pending: JobOutputChunk[] = [];
  private pendingBytes = 0;
  private seq = 0;
  private timer: NodeJS.Timeout | undefined;
  private readonly maxBytes: number;

  constructor(private readonly options: OutputBatcherOptions) {
    this.maxBytes = Math.min(options.maxBytes, JOB_OUTPUT_MAX_BYTES);
  }

  add(kind: JobOutputKind, text: string): void {
    const masked = this.options.mask === undefined ? text : this.options.mask(text);
    for (const piece of splitText(masked, this.maxBytes)) {
      const bytes = byteLength(piece);
      if ((this.pendingBytes + bytes > this.maxBytes || this.pending.length >= MAX_CHUNKS_PER_MESSAGE) && this.pending.length > 0) {
        this.flush();
      }
      this.pending.push({ kind, text: piece });
      this.pendingBytes += bytes;
    }
    if (this.pending.length > 0 && this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.flush();
      }, this.options.intervalMs);
    }
  }

  /** Sends what has been collected; empty is not an error and produces no message. */
  flush(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.pending.length === 0) {
      return;
    }
    const chunks = this.pending;
    this.pending = [];
    this.pendingBytes = 0;
    this.seq += 1;
    this.options.send({ type: "jobOutput", jobId: this.options.jobId, seq: this.seq, chunks });
  }
}
