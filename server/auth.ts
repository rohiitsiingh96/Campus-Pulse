import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function deriveKey(password: string, salt: Buffer, pepper: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(`${pepper}:${password}`, salt, KEY_LENGTH, SCRYPT_OPTIONS, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

export async function hashClubPassword(
  password: string,
  pepper: string,
): Promise<{ salt: string; passwordHash: string }> {
  const salt = randomBytes(16);
  const passwordHash = await deriveKey(password, salt, pepper);
  return { salt: salt.toString("hex"), passwordHash: passwordHash.toString("hex") };
}

export async function verifyClubPassword(
  password: string,
  pepper: string,
  saltHex: string,
  passwordHashHex: string,
): Promise<boolean> {
  if (!/^[a-f0-9]{32}$/i.test(saltHex) || !/^[a-f0-9]{128}$/i.test(passwordHashHex)) {
    return false;
  }

  const expected = Buffer.from(passwordHashHex, "hex");
  const actual = await deriveKey(password, Buffer.from(saltHex, "hex"), pepper);
  return timingSafeEqual(actual, expected);
}

export function verifyAdminPassword(candidate: string, configured: string): boolean {
  const candidateHash = createHash("sha256").update(candidate).digest();
  const configuredHash = createHash("sha256").update(configured).digest();
  return timingSafeEqual(candidateHash, configuredHash);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
