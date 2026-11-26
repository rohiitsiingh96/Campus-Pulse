import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteStoredPoster, storePoster } from "./poster-storage.js";

describe("poster storage", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), "campus-pulse-posters-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("stores image data outside the database and deletes managed files", () => {
    const contents = Buffer.from("poster-image");
    const stored = storePoster(`data:image/jpeg;base64,${contents.toString("base64")}`, directory);
    const fileName = path.basename(stored.url!);
    const filePath = path.join(directory, fileName);

    expect(stored.url).toMatch(/^\/uploads\/[0-9a-f-]{36}\.jpg$/);
    expect(readFileSync(filePath)).toEqual(contents);

    deleteStoredPoster(stored.url, directory);
    expect(existsSync(filePath)).toBe(false);
  });

  it("preserves HTTPS poster URLs and rejects unsafe URL schemes", () => {
    expect(storePoster("https://cdn.example.test/poster.jpg", directory).url)
      .toBe("https://cdn.example.test/poster.jpg");
    expect(storePoster("/uploads/00000000-0000-0000-0000-000000000000.jpg", directory).url)
      .toBe("/uploads/00000000-0000-0000-0000-000000000000.jpg");
    expect(() => storePoster("javascript:alert(1)", directory)).toThrow();
    expect(() => storePoster("http://cdn.example.test/poster.jpg", directory)).toThrow();
    expect(() => storePoster("data:image/gif;base64,YQ==", directory)).toThrow();
  });
});
