import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { provideHttpClient } from "@angular/common/http";
import { provideHttpClientTesting } from "@angular/common/http/testing";
import { modelSuggestionsFor } from "@orca/protocol";
import { TeamEditor } from "./team-editor";
import { buildTeamInput, firstInvalidAlias, firstInvalidCommand, parseAliasList, parseCommandLines, PERMISSION_MODE_OPTIONS, type AgentFormSource, type TeamFormRaw, type TeamFormSource } from "./team-form";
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
};

function raw(overrides: Partial<TeamFormRaw> = {}): TeamFormRaw {
  return { name: "Entwicklung", handle: "entwicklung", task: "", goal: "", description: "", workingMode: "", agents: [AGENT_ROW], ...overrides };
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
};

const VALID_SOURCE: TeamFormSource = {
  name: "Entwicklung",
  handle: "entwicklung",
  task: "",
  goal: "",
  description: "",
  workingMode: "",
  agents: [CODER],
};

describe("Team-Formular: Prüfung wie der Server", () => {
  it("übernimmt gültige Werte und trennt Aliasse", () => {
    const result = buildTeamInput(raw());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents[0]?.repositoryAliases).toEqual(["game-client", "docs"]);
      expect(result.value.agents[0]).not.toHaveProperty("id");
    }
  });

  it("lehnt ungültige Agent-Handles ab", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, handle: "Code Reviewer" }] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.messages.join(" ")).toContain("Nur Kleinbuchstaben");
    }
  });

  it("lehnt doppelte Handles im Team ab, auch gegen das Team-Handle", () => {
    const duplicate = buildTeamInput(raw({ agents: [AGENT_ROW, { ...AGENT_ROW, name: "Zweiter" }] }));
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.messages).toContain("Der Handle «coder» wird mehrfach verwendet.");
    }
    const sameAsTeam = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, handle: "entwicklung" }] }));
    expect(sameAsTeam.ok).toBe(false);
  });

  it("erkennt ungültige Repository-Aliasse", () => {
    expect(parseAliasList(" game-client,  docs\nassets ,, ")).toEqual(["game-client", "docs", "assets"]);
    expect(firstInvalidAlias("game-client, Game Client")).toBe("Game");
    expect(firstInvalidAlias("game-client")).toBeUndefined();
    expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, repositoryAliases: "ok, Bad_Alias" }] })).ok).toBe(false);
  });

  it("verlangt eine Capability im erlaubten Format", () => {
    expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "GPU!" }] })).ok).toBe(false);
    expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "codex" }] })).ok).toBe(true);
  });
});

describe("Berechtigungen je Agent (Schritt 7a)", () => {
  it("nennt die Modi mit den Bezeichnungen aus dem Lastenheft", () => {
    expect(PERMISSION_MODE_OPTIONS.map((option) => [option.value, option.label])).toEqual([
      ["read_only", "Nur lesen"],
      ["edit", "Dateien ändern"],
      ["edit_and_run", "Dateien ändern und freigegebene Befehle ausführen"],
      ["full", "Alles erlaubt (nur in isolierten Runnern empfohlen)"],
    ]);
  });

  it("übernimmt Modus und freigegebene Befehle, je Zeile getrennt und ohne Leerzeilen", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, permissionMode: "edit_and_run", allowedCommands: " pnpm test \n\nnpm run build\n" }] }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents[0]?.permissions).toEqual({ mode: "edit_and_run", allowedCommands: ["pnpm test", "npm run build"] });
    }
    expect(parseCommandLines("a\n\n b ")).toEqual(["a", "b"]);
  });

  it("lehnt Befehle mit Shell-Operatoren ab und nennt den Befehl", () => {
    expect(firstInvalidCommand("pnpm test\nls; rm")).toBe("ls; rm");
    expect(firstInvalidCommand("pnpm test")).toBeUndefined();
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, permissionMode: "edit_and_run", allowedCommands: "pnpm test && ls" }] }));
    expect(result.ok).toBe(false);
  });

  it("lehnt edit_and_run für Codex-Agents ab", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "codex", permissionMode: "edit_and_run", allowedCommands: "pnpm test" }] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.messages.join(" ")).toContain("für Codex-Agents noch nicht verfügbar");
    }
  });

  it("zeigt das Befehlsfeld nur im Modus «Dateien ändern und freigegebene Befehle ausführen»", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(TeamEditor);
    fixture.componentRef.setInput("initial", { ...VALID_SOURCE, agents: [CODER] });
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("#agent-0-commands")).toBeNull();
    const mode = hostElement(fixture).querySelector<HTMLSelectElement>("#agent-0-mode");
    if (mode === null) {
      throw new Error("Auswahl der Berechtigung fehlt");
    }
    mode.value = "edit_and_run";
    mode.dispatchEvent(new Event("change"));
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("#agent-0-commands")).not.toBeNull();
  });
});

describe("Modell je Agent", () => {
  it("leer heisst Standard der CLI (null)", () => {
    const result = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, model: "  " }] }));
    expect(result.ok && result.value.agents[0]?.model).toBeNull();
  });

  it("übernimmt einen Alias oder vollen Modellnamen", () => {
    const alias = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, model: " sonnet " }] }));
    expect(alias.ok && alias.value.agents[0]?.model).toBe("sonnet");
    const full = buildTeamInput(raw({ agents: [{ ...AGENT_ROW, capability: "codex", model: "gpt-6.2-sol" }] }));
    expect(full.ok && full.value.agents[0]?.model).toBe("gpt-6.2-sol");
  });

  it("lehnt Leerzeichen, Shell-Zeichen und einen Bindestrich am Anfang ab", () => {
    for (const model of ["claude sonnet", "sonnet;rm", "--dangerously-skip-permissions"]) {
      expect(buildTeamInput(raw({ agents: [{ ...AGENT_ROW, model }] })).ok).toBe(false);
    }
  });

  it("schlägt je Capability passende Modelle vor", () => {
    expect(modelSuggestionsFor("claude")).toContain("sonnet");
    expect(modelSuggestionsFor("codex").length).toBeGreaterThan(0);
    expect(modelSuggestionsFor("gpu")).toEqual([]);
  });
});

describe("TeamEditor (Agents-Editor und Validierung)", () => {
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

  /** Ein Element, das es geben muss; sonst bricht der Test mit einer klaren Meldung ab. */
  function required<T extends HTMLElement>(selector: string, kind: new () => T): T {
    const element = query(selector);
    if (!(element instanceof kind)) {
      throw new Error(`Element fehlt: ${selector}`);
    }
    return element;
  }

  function submit(): void {
    required("[data-testid=team-editor] button[type=submit]", HTMLButtonElement).click();
    fixture.detectChanges();
  }

  it("zeigt Agents aus dem Startwert und fügt neue hinzu oder entfernt sie", () => {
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

  it("zeigt Fehler am Agent mit ungültigem Handle und sendet nichts", () => {
    setup({ ...VALID_SOURCE, agents: [{ ...CODER, handle: "co der" }] });
    const saved: unknown[] = [];
    fixture.componentInstance.saved.subscribe((value) => saved.push(value));
    submit();
    expect(required("[data-testid=agent-0] [role=alert]", HTMLElement).textContent).toContain("Nur Kleinbuchstaben, Ziffern und Bindestriche");
    expect(saved).toEqual([]);
  });

  it("zeigt ungültige Aliasse direkt am Agent", () => {
    setup({ ...VALID_SOURCE, agents: [{ ...CODER, repositoryAliases: ["Game Client"] }] });
    const field = required("#agent-0-repos", HTMLInputElement);
    field.value = "game-client, Docs";
    field.dispatchEvent(new Event("input"));
    field.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    expect(query("[data-testid=agent-0]")?.textContent).toContain("Ungültiger Alias «Docs»");
  });

  it("speichert gültige Werte als TeamInput", () => {
    setup(VALID_SOURCE);
    const saved: unknown[] = [];
    fixture.componentInstance.saved.subscribe((value) => saved.push(value));
    submit();
    expect(saved).toEqual([
      {
        name: "Entwicklung",
        handle: "entwicklung",
        task: "",
        goal: "",
        description: "",
        workingMode: "",
        agents: [{ name: "Coder", handle: "coder", rolePrompt: "", capability: "claude", repositoryAliases: ["game-client"], permissions: { mode: "edit", allowedCommands: [] }, model: null }],
      },
    ]);
  });
});
