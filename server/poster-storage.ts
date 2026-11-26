import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const DATA_URL_PATTERN = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;
const UPLOAD_URL_PATTERN = /^\/uploads\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/i;
const MAX_POSTER_BYTES = 10 * 1024 * 1024;
const MAX_POSTER_URL_LENGTH = 2048;
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export class InvalidPosterError extends Error {}

export interface StoredPoster {
  url: string | null;
}

export function storePoster(poster: string | null | undefined, directory: string): StoredPoster {
  if (!poster) {
    return { url: null };
  }
  if (typeof poster !== "string") {
    throw new InvalidPosterError("Poster must be an image URL or base64 image.");
  }

  if (!poster.toLowerCase().startsWith("data:")) {
    if (poster.length > MAX_POSTER_URL_LENGTH || poster !== poster.trim()) {
      throw new InvalidPosterError("Poster URL is invalid or too long.");
    }
    if (UPLOAD_URL_PATTERN.test(poster)) {
      return { url: poster };
    }

    let url: URL;
    try {
      url = new URL(poster);
    } catch {
      throw new InvalidPosterError("Poster must be a local upload or an HTTPS URL.");
    }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
      throw new InvalidPosterError("Poster must be a local upload or an HTTPS URL without embedded credentials.");
    }
    return { url: poster };
  }

  const match = DATA_URL_PATTERN.exec(poster);
  if (!match) {
    throw new InvalidPosterError("Poster must be a base64 JPEG, PNG, or WebP image.");
  }

  const mimeType = match[1].toLowerCase();
  const base64 = match[2];
  const contents = Buffer.from(base64, "base64");
  if (!contents.length || contents.length > MAX_POSTER_BYTES || contents.toString("base64") !== base64) {
    throw new InvalidPosterError("Poster image is empty, invalid, or exceeds the 10 MB limit.");
  }

  const fileName = `${randomUUID()}.${EXTENSIONS[mimeType]}`;
  const filePath = path.join(directory, fileName);
  mkdirSync(directory, { recursive: true });
  writeFileSync(filePath, contents, { flag: "wx" });

  return {
    url: `/uploads/${fileName}`,
  };
}

export function deleteStoredPoster(poster: string | null | undefined, directory: string): void {
  if (!poster) {
    return;
  }

  const match = /^\/uploads\/([0-9a-f-]{36}\.(?:jpg|png|webp))$/i.exec(poster);
  if (match) {
    rmSync(path.join(directory, match[1]), { force: true });
  }
}
