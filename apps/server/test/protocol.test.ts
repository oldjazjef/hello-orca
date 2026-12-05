import {
  AddRepositoryRequest,
  CreateInvitationRequest,
  CreateProjectRequest,
  Email,
  InvitationRegistration,
  isValidGitUrl,
  LoginRequest,
  Password,
  PASSWORD_MIN_LENGTH,
  PublicUrl,
  RepositoryAlias,
  SetupRequest,
  UpdateMemberRoleRequest,
} from "@orca/protocol";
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

describe("Zod-Schemas für Workspaces, Projekte und Repositories", () => {
  it("setzt bei Einladungen die Standardwerte (Member, 7 Tage, 1 Nutzung)", () => {
    expect(CreateInvitationRequest.parse({})).toEqual({ role: "member", expiresInDays: 7, maxUses: 1 });
    expect(CreateInvitationRequest.parse({ role: "admin", maxUses: 5 })).toEqual({ role: "admin", expiresInDays: 7, maxUses: 5 });
    expect(CreateInvitationRequest.safeParse({ role: "owner" }).success).toBe(false);
    expect(CreateInvitationRequest.safeParse({ maxUses: 0 }).success).toBe(false);
    expect(CreateInvitationRequest.safeParse({ expiresInDays: 1.5 }).success).toBe(false);
  });

  it("verlangt für die Registrierung per Einladung gültige Konto-Angaben", () => {
    expect(InvitationRegistration.parse({ email: " Neu@Example.com", displayName: " Nora ", password: "ein-langes-passwort" })).toEqual({
      email: "neu@example.com",
      displayName: "Nora",
      password: "ein-langes-passwort",
    });
    expect(InvitationRegistration.safeParse({ email: "x", displayName: "", password: "kurz" }).success).toBe(false);
  });

  it("akzeptiert nur bekannte Rollen beim Rollenwechsel", () => {
    expect(UpdateMemberRoleRequest.parse({ role: "owner" })).toEqual({ role: "owner" });
    expect(UpdateMemberRoleRequest.safeParse({ role: "gast" }).success).toBe(false);
  });

  it("normalisiert Projekte: Name getrimmt, Beschreibung optional", () => {
    expect(CreateProjectRequest.parse({ name: "  Spiel " })).toEqual({ name: "Spiel", description: "" });
    expect(CreateProjectRequest.safeParse({ name: "" }).success).toBe(false);
    expect(CreateProjectRequest.safeParse({ name: "x".repeat(101) }).success).toBe(false);
  });

  it("prüft Repository-Aliasse (Ordnername)", () => {
    for (const ok of ["a", "game-client", "0abc", "a".repeat(63)]) {
      expect(RepositoryAlias.safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of ["", "-a", "A", "a_b", "a b", "a/b", "..", "ä", "a".repeat(64)]) {
      expect(RepositoryAlias.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("akzeptiert https-, ssh://- und git@-URLs ohne Zugangsdaten", () => {
    for (const ok of [
      "https://github.com/firma/repo.git",
      "https://git.example.com:8443/team/sub/repo",
      "ssh://git@github.com/firma/repo.git",
      "ssh://git@host.example:2222/team/repo.git",
      "git@github.com:firma/repo.git",
    ]) {
      expect(isValidGitUrl(ok), ok).toBe(true);
    }
  });

  it("lehnt andere Schemata, Zugangsdaten und Verdächtiges ab", () => {
    for (const bad of [
      "",
      "http://github.com/a/b.git",
      "ftp://github.com/a/b.git",
      "file:///srv/repo",
      "github.com/a/b.git",
      "https://user:pw@github.com/a/b.git",
      "https://ghp_token@github.com/a/b.git",
      "ssh://git:pw@host/a.git",
      "https://github.com",
      "https://github.com/a/b.git#x",
      "https://github.com/a/b.git?x=1",
      "git@github.com",
      "git@github.com:a b.git",
      "-oProxyCommand=a@host:p",
      `https://github.com/${"a".repeat(500)}`,
    ]) {
      expect(isValidGitUrl(bad), bad).toBe(false);
    }
  });

  it("setzt main als Default-Branch und prüft Branch-Namen", () => {
    const parsed = AddRepositoryRequest.parse({ url: " https://github.com/a/b.git ", alias: "r" });
    expect(parsed).toEqual({ url: "https://github.com/a/b.git", alias: "r", defaultBranch: "main" });
    expect(AddRepositoryRequest.parse({ url: "git@h.example:a/b.git", alias: "r", defaultBranch: "release/1.0" }).defaultBranch).toBe("release/1.0");
    for (const defaultBranch of ["", "-x", "a..b", "a b", "x.lock", "a/"]) {
      expect(AddRepositoryRequest.safeParse({ url: "https://github.com/a/b.git", alias: "r", defaultBranch }).success, defaultBranch).toBe(false);
    }
  });
});
