import { describe, expect, it } from "vitest";
import { hashClubPassword, hashSessionToken, verifyAdminPassword, verifyClubPassword } from "./auth.js";

describe("authentication helpers", () => {
  it("verifies club PINs using a salted, peppered password hash", async () => {
    const credentials = await hashClubPassword("123456", "test-pepper");

    await expect(verifyClubPassword("123456", "test-pepper", credentials.salt, credentials.passwordHash))
      .resolves.toBe(true);
    await expect(verifyClubPassword("123456", "different-pepper", credentials.salt, credentials.passwordHash))
      .resolves.toBe(false);
    await expect(verifyClubPassword("654321", "test-pepper", credentials.salt, credentials.passwordHash))
      .resolves.toBe(false);
  });

  it("uses constant-time comparisons for configured admin passwords", () => {
    expect(verifyAdminPassword("a-strong-admin-password", "a-strong-admin-password")).toBe(true);
    expect(verifyAdminPassword("wrong-password", "a-strong-admin-password")).toBe(false);
  });

  it("stores only a one-way digest of session tokens", () => {
    expect(hashSessionToken("opaque-session-token")).not.toBe("opaque-session-token");
    expect(hashSessionToken("opaque-session-token")).toBe(hashSessionToken("opaque-session-token"));
  });
});
