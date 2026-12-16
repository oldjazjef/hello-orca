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

describe("Zod schemas from @orca/protocol", () => {
  it("normalizes email addresses", () => {
    expect(Email.parse("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(Email.safeParse("not-an-email").success).toBe(false);
  });

  it("requires at least 10 characters for passwords", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
    expect(Password.safeParse("123456789").success).toBe(false);
    expect(Password.safeParse("1234567890").success).toBe(true);
    expect(Password.safeParse("x".repeat(201)).success).toBe(false);
  });

  it("also accepts short passwords at login, but not empty ones", () => {
    expect(LoginRequest.safeParse({ email: "a@b.ch", password: "short" }).success).toBe(true);
    expect(LoginRequest.safeParse({ email: "a@b.ch", password: "" }).success).toBe(false);
  });

  it("normalizes the public URL and allows only http(s)", () => {
    expect(PublicUrl.parse("https://orca.example.com/")).toBe("https://orca.example.com");
    expect(PublicUrl.parse(" http://localhost:3000 ")).toBe("http://localhost:3000");
    expect(PublicUrl.safeParse("ftp://example.com").success).toBe(false);
    expect(PublicUrl.safeParse("orca.example.com").success).toBe(false);
  });

  it("parses a complete setup request and reports every faulty field", () => {
    expect(SetupRequest.parse(validSetup)).toEqual({
      instanceName: "Test instance",
      adminEmail: "admin@example.com",
      adminDisplayName: "Ada Admin",
      password: "a-long-password",
      publicUrl: "http://localhost:3000",
      workspaceName: "First workspace",
    });
    const result = SetupRequest.safeParse({ instanceName: " ", adminEmail: "x", adminDisplayName: "", password: "short", publicUrl: "x", workspaceName: "" });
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

describe("Zod schemas for workspaces, projects and repositories", () => {
  it("sets the defaults for invitations (member, 7 days, 1 use)", () => {
    expect(CreateInvitationRequest.parse({})).toEqual({ role: "member", expiresInDays: 7, maxUses: 1 });
    expect(CreateInvitationRequest.parse({ role: "admin", maxUses: 5 })).toEqual({ role: "admin", expiresInDays: 7, maxUses: 5 });
    expect(CreateInvitationRequest.safeParse({ role: "owner" }).success).toBe(false);
    expect(CreateInvitationRequest.safeParse({ maxUses: 0 }).success).toBe(false);
    expect(CreateInvitationRequest.safeParse({ expiresInDays: 1.5 }).success).toBe(false);
  });

  it("requires valid account details for registration by invitation", () => {
    expect(InvitationRegistration.parse({ email: " New@Example.com", displayName: " Nora ", password: "a-long-password" })).toEqual({
      email: "new@example.com",
      displayName: "Nora",
      password: "a-long-password",
    });
    expect(InvitationRegistration.safeParse({ email: "x", displayName: "", password: "short" }).success).toBe(false);
  });

  it("accepts only known roles when changing roles", () => {
    expect(UpdateMemberRoleRequest.parse({ role: "owner" })).toEqual({ role: "owner" });
    expect(UpdateMemberRoleRequest.safeParse({ role: "guest" }).success).toBe(false);
  });

  it("normalizes projects: name trimmed, description optional", () => {
    expect(CreateProjectRequest.parse({ name: "  Game " })).toEqual({ name: "Game", description: "" });
    expect(CreateProjectRequest.safeParse({ name: "" }).success).toBe(false);
    expect(CreateProjectRequest.safeParse({ name: "x".repeat(101) }).success).toBe(false);
  });

  it("checks repository aliases (folder name)", () => {
    for (const ok of ["a", "game-client", "0abc", "a".repeat(63)]) {
      expect(RepositoryAlias.safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of ["", "-a", "A", "a_b", "a b", "a/b", "..", "ä", "a".repeat(64)]) {
      expect(RepositoryAlias.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("accepts https, ssh:// and git@ URLs without credentials", () => {
    for (const ok of [
      "https://github.com/acme/repo.git",
      "https://git.example.com:8443/team/sub/repo",
      "ssh://git@github.com/acme/repo.git",
      "ssh://git@host.example:2222/team/repo.git",
      "git@github.com:acme/repo.git",
    ]) {
      expect(isValidGitUrl(ok), ok).toBe(true);
    }
  });

  it("rejects other schemes, credentials and suspicious input", () => {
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

  it("sets main as the default branch and checks branch names", () => {
    const parsed = AddRepositoryRequest.parse({ url: " https://github.com/a/b.git ", alias: "r" });
    expect(parsed).toEqual({ url: "https://github.com/a/b.git", alias: "r", defaultBranch: "main" });
    expect(AddRepositoryRequest.parse({ url: "git@h.example:a/b.git", alias: "r", defaultBranch: "release/1.0" }).defaultBranch).toBe("release/1.0");
    for (const defaultBranch of ["", "-x", "a..b", "a b", "x.lock", "a/"]) {
      expect(AddRepositoryRequest.safeParse({ url: "https://github.com/a/b.git", alias: "r", defaultBranch }).success, defaultBranch).toBe(false);
    }
  });
});
