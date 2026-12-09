import { type JobOutputChunk, type JobOutputKind, type JobOutputMessage, JOB_OUTPUT_MAX_BYTES } from "@orca/protocol";

/** Maximale Zahl Chunks je `jobOutput` (Protokollgrenze). */
const MAX_CHUNKS_PER_MESSAGE = 256;

export interface OutputBatcherOptions {
  readonly jobId: string;
  readonly send: (message: JobOutputMessage) => void;
  readonly intervalMs: number;
  readonly maxBytes: number;
  /** Schwärzt Geheimnisse im Text, bevor er den Host verlässt (Plugin «Umgebung und Geheimnisse»). */
  readonly mask?: ((text: string) => string) | undefined;
}

/** UTF-8-Länge eines Textes in Bytes. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Zerlegt einen Text in Stücke von höchstens `maxBytes` UTF-8-Bytes, ohne Zeichen zu trennen. Leere Texte liefern keine
 * Stücke.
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
 * Sammelt die Ausgabe eines Jobs und sendet sie gebündelt als `jobOutput` (FR-JOB-06): spätestens nach `intervalMs`,
 * vorher, sobald eine Nachricht voll wäre. `seq` zählt ab 1 und steigt ohne Lücke; der Server dedupliziert damit nach
 * einem Reconnect.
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

  /** Sendet, was gesammelt ist; leer ist kein Fehler und erzeugt keine Nachricht. */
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
