import { Email, LoginRequest, Password, PASSWORD_MIN_LENGTH, PublicUrl, SetupRequest } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { validSetup } from "./helpers.js";

describe("Zod-Schemas aus @orca/protocol", () => {
  it("normalisiert E-Mail-Adressen", () => {
    expect(Email.parse("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(Email.safeParse("keine-mail").success).toBe(false);
  });

  it("verlangt mindestens 10 Zeichen für Passwörter", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
    expect(Password.safeParse("123456789").success).toBe(false);
    expect(Password.safeParse("1234567890").success).toBe(true);
    expect(Password.safeParse("x".repeat(201)).success).toBe(false);
  });

  it("akzeptiert beim Login auch kurze Passwörter, aber keine leeren", () => {
    expect(LoginRequest.safeParse({ email: "a@b.ch", password: "kurz" }).success).toBe(true);
    expect(LoginRequest.safeParse({ email: "a@b.ch", password: "" }).success).toBe(false);
  });

  it("normalisiert die öffentliche URL und erlaubt nur http(s)", () => {
    expect(PublicUrl.parse("https://orca.example.com/")).toBe("https://orca.example.com");
    expect(PublicUrl.parse(" http://localhost:3000 ")).toBe("http://localhost:3000");
    expect(PublicUrl.safeParse("ftp://example.com").success).toBe(false);
    expect(PublicUrl.safeParse("orca.example.com").success).toBe(false);
  });

  it("parst eine vollständige Setup-Anfrage und meldet jedes fehlerhafte Feld", () => {
    expect(SetupRequest.parse(validSetup)).toEqual({
      instanceName: "Test-Instanz",
      adminEmail: "admin@example.com",
      adminDisplayName: "Ada Admin",
      password: "ein-langes-passwort",
      publicUrl: "http://localhost:3000",
      workspaceName: "Erster Workspace",
    });
    const result = SetupRequest.safeParse({ instanceName: " ", adminEmail: "x", adminDisplayName: "", password: "kurz", publicUrl: "x", workspaceName: "" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join(".")).sort()).toEqual([
      "adminDisplayName",
      "adminEmail",
      "instanceName",
      "password",
      "publicUrl",
      "workspaceName",
    ]);
  });
});
