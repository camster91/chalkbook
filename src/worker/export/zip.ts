// Zip files built as a stream with fflate, so a company with a lot of receipts never has the whole
// archive (or every receipt) in Worker memory at once. The producer waits whenever the reader
// has 1 MB queued and not yet taken.
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

const QUEUE_BYTES = 1_048_576;
const encoder = new TextEncoder();

export interface ZipWriter {
  // A text file, compressed.
  text(name: string, chunks: Iterable<string> | AsyncIterable<string>): Promise<void>;
  // A stored file (images are already compressed), read chunk by chunk.
  stream(name: string, body: ReadableStream<Uint8Array>): Promise<void>;
}

export class ZipCancelled extends Error {}

export function zipStream(produce: (zip: ZipWriter) => Promise<void>): ReadableStream<Uint8Array> {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  let wake: (() => void) | null = null;

  const room = async () => {
    while (!cancelled && (controller.desiredSize ?? 1) <= 0) await new Promise<void>((r) => (wake = r));
    if (cancelled) throw new ZipCancelled();
  };

  const zip = new Zip((err, chunk, final) => {
    if (cancelled) return;
    if (err) return controller.error(err);
    if (chunk.length) controller.enqueue(chunk);
    if (final) controller.close();
  });

  const writer: ZipWriter = {
    async text(name, chunks) {
      const f = new ZipDeflate(name, { level: 6 });
      zip.add(f);
      for await (const s of chunks) {
        await room();
        f.push(encoder.encode(s));
      }
      f.push(new Uint8Array(0), true);
    },
    async stream(name, body) {
      const f = new ZipPassThrough(name);
      zip.add(f);
      const reader = body.getReader();
      try {
        for (;;) {
          await room();
          const { done, value } = await reader.read();
          if (done) break;
          f.push(value);
        }
      } catch (e) {
        await reader.cancel().catch(() => {});
        throw e;
      }
      f.push(new Uint8Array(0), true);
    },
  };

  return new ReadableStream<Uint8Array>(
    {
      start(c) {
        controller = c;
        // Not awaited: the producer runs as the reader pulls.
        produce(writer)
          .then(() => {
            if (!cancelled) zip.end();
          })
          .catch((e) => {
            if (!cancelled) controller.error(e);
          });
      },
      pull() {
        wake?.();
        wake = null;
      },
      cancel() {
        cancelled = true;
        zip.terminate();
        wake?.();
        wake = null;
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: QUEUE_BYTES }),
  );
}

// Reads a whole stream into one array. For tests and small files only.
export async function streamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const out = await readUpTo(stream, Number.MAX_SAFE_INTEGER);
  return out.bytes!;
}

// Reads at most `limit` bytes. Past that it stops (cancelling the stream) and returns bytes null
// with `size` = the bytes seen so far, which is more than `limit`.
export async function readUpTo(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<{ bytes: Uint8Array | null; size: number }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return { bytes: null, size };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  return { bytes, size };
}
