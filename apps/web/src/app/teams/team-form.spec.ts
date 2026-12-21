import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { provideHttpClient } from "@angular/common/http";
import { provideHttpClientTesting } from "@angular/common/http/testing";
import { modelSuggestionsFor } from "@orca/protocol";
import { TeamEditor } from "./team-editor";
import { buildTeamInput, firstInvalidAlias, firstInvalidCommand, parseAliasList, parseCommandLines, permissionModeOptions, type AgentFormSource, type TeamFormRaw, type TeamFormSource } from "./team-form";
import { hostElement } from "../test-dom";

const AGENT_ROW = {
  id: "",
  name: "Coder",
  handle: "coder",
  rolePrompt: "",
  capability: "claude",
  repositoryAliases: "game-client, docs",
  permissionMode: "edit",
  allowedCommands: "",
  model: "",
  effort: "",
  providerId: "",
};

function raw(overrides: Partial<TeamFormRaw> = {}): TeamFormRaw {
  return { name: "Development", handle: "development", task: "", goal: "", description: "", workingMode: "", agents: [AGENT_ROW], ...overrides };
}

const CODER: AgentFormSource = {
  id: "",
  name: "Coder",
  handle: "coder",
  rolePrompt: "",
  capability: "claude",
  repositoryAliases: ["game-client"],
  permissions: { mode: "edit", allowedCommands: [] },
  model: null,
  effort: null,
  providerId: null,
};

const VALID_SOURCE: TeamFormSource = {
  name: "Development",
  handle: "development",
  task: "",
  goal: "",
  description: "",
  workingMode: "",
  agents: [CODER],
};

describe("Team form: validation like the server", () => {
  it("accepts valid values and splits aliases", () => {
    const result = buildTeamInput(raw());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents[0]?.repositoryAliases).toEqual(["game-client", "docs"]);
      expect(result.value.agents[0]).not.toHaveProperty("id");
    }
  });

  it("rejects invalid agent handles", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, handle: "Code Reviewer" }] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.messages.join(" ")).toContain("Lowercase letters");
    }
  });

  it("rejects duplicate handles in the team, also against the team handle", () => {
    const duplicate = buildTeamInput(raw({ agents: [AGENT_ROW, { ...AGENT_ROW, name: "Second" }] }));
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.messages).toContain("The handle \"coder\" is used more than once.");
    }
    const sameAsTeam = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, handle: "development" }] }));
    expect(sameAsTeam.ok).toBe(false);
  });

  it("detects invalid repository aliases", () => {
    expect(parseAliasList(" game-client,  docs\nassets ,, ")).toEqual(["game-client", "docs", "assets"]);
    expect(firstInvalidAlias("game-client, Game Client")).toBe("Game");
    expect(firstInvalidAlias("game-client")).toBeUndefined();
    expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, repositoryAliases: "ok, Bad_Alias" }] })).ok).toBe(false);
  });

  it("requires a capability in the allowed format", () => {
    expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "GPU!" }] })).ok).toBe(false);
    expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "codex" }] })).ok).toBe(true);
  });
});

describe("Permissions per agent (step 7a)", () => {
  it("names the modes with the labels from the requirements", () => {
    expect(permissionModeOptions().map((option) => [option.value, option.label])).toEqual([
      ["read_only", "Read only"],
      ["edit", "Change files"],
      ["edit_and_run", "Change files and run approved commands"],
      ["full", "Everything allowed (recommended only in isolated runners)"],
    ]);
  });

  it("takes over mode and approved commands, one per line and without empty lines", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, permissionMode: "edit_and_run", allowedCommands: " pnpm test \n\nnpm run build\n" }] }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents[0]?.permissions).toEqual({ mode: "edit_and_run", allowedCommands: ["pnpm test", "npm run build"] });
    }
    expect(parseCommandLines("a\n\n b ")).toEqual(["a", "b"]);
  });

  it("rejects commands with shell operators and names the command", () => {
    expect(firstInvalidCommand("pnpm test\nls; rm")).toBe("ls; rm");
    expect(firstInvalidCommand("pnpm test")).toBeUndefined();
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, permissionMode: "edit_and_run", allowedCommands: "pnpm test && ls" }] }));
    expect(result.ok).toBe(false);
  });

  it("rejects edit_and_run for Codex agents", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "codex", permissionMode: "edit_and_run", allowedCommands: "pnpm test" }] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.messages.join(" ")).toContain("not yet available for Codex agents");
    }
  });

  it("shows the command field only in the mode \"Change files and run approved commands\"", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(TeamEditor);
    fixture.componentRef.setInput("initial", { ...VALID_SOURCE, agents: [CODER] });
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("#agent-0-commands")).toBeNull();
    const mode = hostElement(fixture).querySelector<HTMLSelectElement>("#agent-0-mode");
    if (mode === null) {
      throw new Error("Permission select is missing");
    }
    mode.value = "edit_and_run";
    mode.dispatchEvent(new Event("change"));
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("#agent-0-commands")).not.toBeNull();
  });
});

describe("Model provider per agent", () => {
  it("empty means the CLI login on the host (null), otherwise the provider's ID", () => {
    const login = buildTeamInput(raw());
    expect(login.ok && login.value.agents[0]?.providerId).toBeNull();
    const id = "1f0e2d3c-4b5a-4968-8776-655443322110";
    const chosen = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, providerId: id, model: "qwen3-coder" }] }));
    expect(chosen.ok && chosen.value.agents[0]).toMatchObject({ providerId: id, model: "qwen3-coder" });
  });
});

describe("Model per agent", () => {
  it("empty means CLI default (null)", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, model: "  " }] }));
    expect(result.ok && result.value.agents[0]?.model).toBeNull();
  });

  it("takes over an alias or a full model name", () => {
    const alias = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, model: " sonnet " }] }));
    expect(alias.ok && alias.value.agents[0]?.model).toBe("sonnet");
    const full = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "codex", model: "gpt-6.2-sol" }] }));
    expect(full.ok && full.value.agents[0]?.model).toBe("gpt-6.2-sol");
  });

  it("rejects spaces, shell characters and a leading hyphen", () => {
    for (const model of ["claude sonnet", "sonnet;rm", "--dangerously-skip-permissions"]) {
      expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, model }] })).ok).toBe(false);
    }
  });

  it("suggests matching models per capability", () => {
    expect(modelSuggestionsFor("claude")).toContain("sonnet");
    expect(modelSuggestionsFor("codex").length).toBeGreaterThan(0);
    expect(modelSuggestionsFor("gpu")).toEqual([]);
  });
});

describe("TeamEditor (agents editor and validation)", () => {
  let fixture: ComponentFixture<TeamEditor>;

  function setup(initial: TeamFormSource): void {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    fixture = TestBed.createComponent(TeamEditor);
    fixture.componentRef.setInput("initial", initial);
    fixture.detectChanges();
  }

  function query(selector: string): HTMLElement | null {
    return hostElement(fixture).querySelector<HTMLElement>(selector);
  }

  /** An element that must exist; otherwise the test fails with a clear message. */
  function required<T extends HTMLElement>(selector: string, kind: new () => T): T {
    const element = query(selector);
    if (!(element instanceof kind)) {
      throw new Error(`Element missing: ${selector}`);
    }
    return element;
  }

  function submit(): void {
    required("[data-testid=team-editor] button[type=submit]", HTMLButtonElement).click();
    fixture.detectChanges();
  }

  it("shows agents from the initial value and adds or removes them", () => {
    setup(VALID_SOURCE);
    expect(query("[data-testid=agent-0]")).not.toBeNull();
    expect(query("[data-testid=agent-1]")).toBeNull();
    required("[data-testid=agents-editor] > button", HTMLButtonElement).click();
    fixture.detectChanges();
    expect(query("[data-testid=agent-1]")).not.toBeNull();
    required("[data-testid=agent-0] button", HTMLButtonElement).click();
    fixture.detectChanges();
    expect(query("[data-testid=agent-1]")).toBeNull();
    expect(query("[data-testid=agent-0]")).not.toBeNull();
  });

  it("shows errors on the agent with an invalid handle and sends nothing", () => {
    setup({ ...VALID_SOURCE, agents: [{ ...CODER, handle: "co der" }] });
    const saved: unknown[] = [];
    fixture.componentInstance.saved.subscribe((value) => saved.push(value));
    submit();
    expect(required("[data-testid=agent-0] [role=alert]", HTMLElement).textContent).toContain("Lowercase letters, digits and hyphens only");
    expect(saved).toEqual([]);
  });

  it("shows invalid aliases directly on the agent", () => {
    setup({ ...VALID_SOURCE, agents: [{ ...CODER, repositoryAliases: ["Game Client"] }] });
    const field = required("#agent-0-repos", HTMLInputElement);
    field.value = "game-client, Docs";
    field.dispatchEvent(new Event("input"));
    field.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    expect(query("[data-testid=agent-0]")?.textContent).toContain("Invalid alias \"Docs\"");
  });

  it("saves valid values as TeamInput", () => {
    setup(VALID_SOURCE);
    const saved: unknown[] = [];
    fixture.componentInstance.saved.subscribe((value) => saved.push(value));
    submit();
    expect(saved).toEqual([
      {
        name: "Development",
        handle: "development",
        task: "",
        goal: "",
        description: "",
        workingMode: "",
        agents: [{ name: "Coder", handle: "coder", rolePrompt: "", capability: "claude", repositoryAliases: ["game-client"], permissions: { mode: "edit", allowedCommands: [] }, model: null, effort: null, providerId: null }],
      },
    ]);
  });
});
