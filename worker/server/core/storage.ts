import { eq, sql } from "drizzle-orm";
import { db, photoData } from "../../db/index.ts";

/*
 * Photos live in Postgres (table `photo_data`, base64 text), so no separate object storage is needed. Browsers never
 * read the table: they load photos through short-lived HMAC-signed API links (`/api/photos/:key`), served with a long
 * browser cache. Photos are shrunk on the phone first, so they stay small.
 */

/** Largest photo accepted (well inside Vercel's 4.5 MB request body limit, after base64). */
export const MAX_PHOTO_BYTES = 1_200_000;

type Base64Native = {
  fromBase64?: (s: string) => Uint8Array;
};
type Base64Proto = { toBase64?: () => string };

export function toBase64(bytes: Uint8Array): string {
  const native = (bytes as unknown as Base64Proto).toBase64;
  if (typeof native === "function") return native.call(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(text: string): Uint8Array {
  const native = (Uint8Array as unknown as Base64Native).fromBase64;
  if (typeof native === "function") return native.call(Uint8Array, text);
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function putPhoto(
  key: string,
  bytes: ArrayBuffer,
  _meta: Record<string, string> = {},
): Promise<void> {
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new Error("photo too large");
  const data = toBase64(new Uint8Array(bytes));
  await db
    .insert(photoData)
    .values({ key, data, size: bytes.byteLength, createdAt: new Date() })
    .onConflictDoUpdate({
      target: photoData.key,
      set: {
        data,
        size: bytes.byteLength,
        createdAt: sql`excluded.created_at`,
      },
    });
}

export async function getPhoto(key: string): Promise<ArrayBuffer | null> {
  const [row] = await db
    .select({ data: photoData.data })
    .from(photoData)
    .where(eq(photoData.key, key));
  if (!row) return null;
  const bytes = fromBase64(row.data);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}
