import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { newId } from '../lib/ids';
import { SNIFF_BYTES } from './sniff';

export interface Received {
  /** Where the upload waits until it's checked: pass to keep() or discard(). */
  tempKey: string;
  size: number;
  /** The first bytes, for working out the type. */
  head: Buffer;
}

/**
 * Where shared files are kept. One implementation today, a folder (a Docker volume in
 * production); an S3-compatible one can sit behind the same methods if the server runs short
 * of disk. Keys are made by the API, never taken from an upload.
 */
export interface FileStore {
  receive(stream: Readable): Promise<Received>;
  keep(tempKey: string, key: string): Promise<void>;
  discard(tempKey: string): Promise<void>;
  size(key: string): Promise<number | null>;
  read(key: string, range?: { start: number; end: number }): Readable;
  remove(key: string): Promise<void>;
}

const KEY = /^(tmp|[0-9]{4}\/[0-9]{2})\/[0-9a-f-]{36}$/;

export function diskStore(root: string): FileStore {
  const base = path.resolve(root);
  const full = (key: string) => {
    if (!KEY.test(key)) throw new Error(`bad storage key: ${key}`);
    return path.join(base, key);
  };

  return {
    async receive(stream) {
      await mkdir(path.join(base, 'tmp'), { recursive: true });
      const tempKey = `tmp/${newId()}`;
      const chunks: Buffer[] = [];
      let seen = 0;
      let size = 0;
      try {
        await pipeline(
          stream,
          async function* (source: AsyncIterable<Buffer>) {
            for await (const chunk of source) {
              size += chunk.length;
              if (seen < SNIFF_BYTES) {
                const part = chunk.subarray(0, SNIFF_BYTES - seen);
                chunks.push(part);
                seen += part.length;
              }
              yield chunk;
            }
          },
          createWriteStream(full(tempKey), { flags: 'wx', mode: 0o640 }),
        );
      } catch (err) {
        await rm(full(tempKey), { force: true });
        throw err;
      }
      return { tempKey, size, head: Buffer.concat(chunks) };
    },

    async keep(tempKey, key) {
      const target = full(key);
      await mkdir(path.dirname(target), { recursive: true });
      await rename(full(tempKey), target);
    },

    async discard(tempKey) {
      await rm(full(tempKey), { force: true });
    },

    async size(key) {
      try {
        return (await stat(full(key))).size;
      } catch {
        return null;
      }
    },

    read(key, range) {
      return createReadStream(full(key), range);
    },

    async remove(key) {
      await rm(full(key), { force: true });
    },
  };
}

/** A new key for a file: grouped by month so no one folder grows too large. */
export function storageKeyFor(id: string, at = new Date()): string {
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `${at.getUTCFullYear()}/${month}/${id}`;
}
