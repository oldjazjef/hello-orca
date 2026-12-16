import { type AssignJobMessage, AgentToolName, BoardToolName, DEFAULT_JOB_HARNESS, expandVariableRefs, FileToolName, type JobHarness, jobBranchName, MEMORY_MAX_CHARS, type RepositorySpec } from "@orca/protocol";
import { z } from "zod";
import { CONTAINER_FILES_DIR } from "./file-bridge.js";

// Reine Funktionen für die Schritte eines Jobs: Pfade, Argumentlisten (ohne Shell), Prompt, Commit-Texte und Links.
// Nichts hier führt etwas aus; das macht `DockerJobExecutor`.

/** Ordner im Container, in dem die Repositories geklont liegen (vom Entrypoint des Runner-Images angelegt). */
export const PROJECT_ROOT = "/project";
/** Ordner im Container für die Worktrees der Jobs (vom Runner-Image angelegt, beschreibbar). */
export const WORK_ROOT = "/work";

/** Name des hello-orca-MCP-Servers in der MCP-Konfiguration; Claude nennt seine Werkzeuge `mcp__<name>__<tool>`. */
export const ORCA_MCP_SERVER = "orca";
/** Ort des Runner-MCP-Servers im Runner-Image (siehe `images/runner/Dockerfile`). */
export const ORCA_MCP_ENTRY = "/opt/orca/runner-mcp/dist/index.js";
/**
 * Name des eingebauten Browsers in der MCP-Konfiguration: Playwright MCP (`@playwright/mcp`) mit einer Chromium Headless
 * Shell im Runner-Image. Claude nennt seine Werkzeuge `mcp__browser__browser_navigate` usw.
 */
export const BROWSER_MCP_SERVER = "browser";
/** Befehl des Playwright-MCP-Servers im Runner-Image (globales npm-Paket `@playwright/mcp`). */
export const BROWSER_MCP_COMMAND = "playwright-mcp";
/** Feste Verknüpfung auf die Chromium Headless Shell im Runner-Image (unabhängig von Playwright-Revision und Architektur). */
export const BROWSER_EXECUTABLE = "/usr/local/bin/orca-headless-shell";
/** Werkzeuge des Runner-MCP, die Claude ohne Rückfrage nutzen darf (FR-MCP-02/03/05). */
export const ORCA_TOOLS = [...AgentToolName.options, ...FileToolName.options, ...BoardToolName.options] as const;

/** Der aufgelöste Harness des Jobs; ältere Server schicken keinen, dann gelten die eingebauten Funktionen als an. */
export function harnessOf(job: Pick<AssignJobMessage, "harness">): JobHarness {
  return job.harness ?? DEFAULT_JOB_HARNESS;
}

/** Gruppen der hello-orca-Werkzeuge, die ein Plugin ein- oder ausschaltet. */
export type ToolGroup = "scratchpad" | "board" | "memory";

function groupOfTool(tool: (typeof ORCA_TOOLS)[number]): ToolGroup | undefined {
  if (FileToolName.safeParse(tool).success) {
    return "scratchpad";
  }
  if (BoardToolName.safeParse(tool).success) {
    return "board";
  }
  return tool === "memory_write" ? "memory" : undefined;
}

/** Die Werkzeug-Gruppen, die im Job angeboten werden: Ablage und Board nach Plugin, das Gedächtnis nur dem Koordinator. */
export function toolGroupsOf(job: Pick<AssignJobMessage, "harness" | "coordinator">): ToolGroup[] {
  const harness = harnessOf(job);
  const groups: ToolGroup[] = [];
  if (harness.scratchpad) {
    groups.push("scratchpad");
  }
  if (harness.board) {
    groups.push("board");
  }
  if (job.coordinator === true && harness.memoryEnabled === true) {
    groups.push("memory");
  }
  return groups;
}

/** Die hello-orca-Werkzeuge, die dieser Job nutzen darf. */
export function orcaToolsOf(job: Pick<AssignJobMessage, "harness" | "coordinator">): (typeof ORCA_TOOLS)[number][] {
  const groups = toolGroupsOf(job);
  return ORCA_TOOLS.filter((tool) => {
    const group = groupOfTool(tool);
    return group === undefined || groups.includes(group);
  });
}

/** Umgebungsvariablen des Projekts als Tabelle (Name → Wert). */
export function projectEnv(job: Pick<AssignJobMessage, "harness">): Record<string, string> {
  return Object.fromEntries(harnessOf(job).env.map((variable) => [variable.name, variable.value]));
}

/** Die geheimen Werte des Projekts; der Host schwärzt sie in der Ausgabe. */
export function secretValues(job: Pick<AssignJobMessage, "harness">): string[] {
  return harnessOf(job)
    .env.filter((variable) => variable.secret && variable.value.length >= 4)
    .map((variable) => variable.value);
}

/** Eigene MCP-Server des Projekts mit eingesetzten `${NAME}`-Verweisen (Variablen des Projekts). */
export function customMcpServers(job: Pick<AssignJobMessage, "harness">): { name: string; command: string; args: string[]; env: Record<string, string> }[] {
  const variables = new Map(harnessOf(job).env.map((variable) => [variable.name, variable.value]));
  return harnessOf(job).mcpServers.map((server) => ({
    name: server.name,
    command: server.command,
    args: server.args.map((arg) => expandVariableRefs(arg, variables)),
    env: Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, expandVariableRefs(value, variables)])),
  }));
}

/**
 * Obergrenze für einen Werkzeugaufruf, bevor Claude ihn abbricht. Eine Frage an einen Menschen kann lange offen sein;
 * deshalb eine Stunde. Das Zeitlimit des Jobs gilt weiter (es zählt auch während einer Frage).
 */
export const MCP_TOOL_TIMEOUT_MS = 60 * 60 * 1000;
/**
 * Startvorlage innerhalb von `setsid`: Der Befehl ist danach Anführer seiner eigenen Prozessgruppe. Seine PID steht in
 * `$0` und ist zugleich die Gruppen-ID; ersetzt sich dann durch den Befehl `$@` (kein Shell-Parsing von Benutzerdaten).
 */
const LAUNCH_SCRIPT = 'echo $$ > "$0" && exec "$@"';
/** Sendet das Signal `$1` an die ganze Prozessgruppe aus der PID-Datei `$0` (inkl. Kindprozessen); fehlt sie, ist das kein Fehler. */
const SIGNAL_SCRIPT = 'pid="$(cat "$0")" && kill -s "$1" -- "-$pid" 2>/dev/null; exit 0';

/** Git-Refs und Branch-Namen, die als Argument übergeben werden: kein Bindestrich vorne, keine Leerzeichen, keine `..`. */
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function isSafeRef(value: string): boolean {
  return SAFE_REF.test(value) && !value.includes("..") && !value.endsWith("/") && !value.endsWith(".lock");
}

/** Prüft die Eingaben eines Jobs, bevor etwas im Container passiert; `undefined`, wenn alles passt. */
export function validateJob(job: AssignJobMessage): string | undefined {
  if (!isSafeRef(job.branch)) {
    return `Ungültiger Branch-Name «${job.branch}».`;
  }
  const unsafe = job.repositories.find((repository) => !isSafeRef(repository.defaultBranch));
  if (unsafe !== undefined) {
    return `Ungültiger Standard-Branch für «${unsafe.alias}».`;
  }
  const unsafeBase = job.baseBranches?.find((base) => !isSafeRef(base));
  if (unsafeBase !== undefined) {
    return `Ungültiger Basis-Branch «${unsafeBase}».`;
  }
  return undefined;
}

export function jobWorkDir(jobNumber: number): string {
  return `${WORK_ROOT}/job-${String(jobNumber)}`;
}

export function repoPath(alias: string): string {
  return `${PROJECT_ROOT}/${alias}`;
}

export function worktreePath(jobNumber: number, alias: string): string {
  return `${jobWorkDir(jobNumber)}/${alias}`;
}

/**
 * Ordner für Screenshots, Seiten-Snapshots und Downloads des Browsers. Er liegt im Job-Ordner, aber ausserhalb jedes
 * Worktrees, landet also nie in einem Commit, und wird mit dem Job-Ordner aufgeräumt.
 */
export function browserOutputDir(jobNumber: number): string {
  return `${jobWorkDir(jobNumber)}/.browser`;
}

export function pidFilePath(jobNumber: number): string {
  return `/tmp/orca-job-${String(jobNumber)}.pid`;
}

/** Arbeitsverzeichnis der CLI: bei einem Repository dessen Worktree, sonst der Job-Ordner mit einem Unterordner je Repository. */
export function workingDirectory(job: AssignJobMessage): string {
  const [only, ...others] = job.repositories;
  if (only !== undefined && others.length === 0) {
    return worktreePath(job.jobNumber, only.alias);
  }
  return jobWorkDir(job.jobNumber);
}

/** Erster Zeile des Auftrags, gekürzt; Grundlage für Commit-Betreff und PR-Titel. */
export function instructionHeadline(instruction: string): string {
  const first = instruction.split("\n")[0]?.trim() ?? "";
  if (first === "") {
    return "Auftrag";
  }
  return first.length > 72 ? `${first.slice(0, 71)}…` : first;
}

/** Betreff jedes Commits des Jobs (FR-AUD-02): `Orca-Job #<n>: <Auftrag>`. */
export function commitSubject(job: AssignJobMessage): string {
  return `Orca-Job #${String(job.jobNumber)}: ${instructionHeadline(job.prompt.instruction)}`;
}

/** Name eines Werkzeugs, wie Claude es in `--allowedTools` und im Prompt sieht. */
export function mcpToolName(tool: (typeof ORCA_TOOLS)[number]): string {
  return `mcp__${ORCA_MCP_SERVER}__${tool}`;
}

/**
 * Werkzeuge von Claude Code, die nichts im Repository ändern und in jedem Modus ohne Rückfrage laufen: Websuche, Webseiten
 * abrufen, Unteragents (`Agent`) und die Aufgabenliste. Damit kann jeder Agent wie Claude Code selbst
 * recherchieren und Arbeit aufteilen; Unteragents haben höchstens die Werkzeuge ihres Jobs.
 */
export const CLAUDE_HELPER_TOOLS: readonly string[] = ["WebSearch", "WebFetch", "Agent", "TodoWrite"];

/**
 * Werkzeuge, die Claude im Modus `read_only` überhaupt zur Verfügung stehen (`--tools`): Lesen und die Hilfswerkzeuge.
 * Schreibende Werkzeuge (Edit, Write, MultiEdit, NotebookEdit) und Bash fehlen dann ganz; die CLI kann sie also nicht
 * aufrufen, auch wenn das Modell es versuchte. Die Orca-Werkzeuge kommen über `--allowedTools` dazu.
 */
export const CLAUDE_READ_ONLY_TOOLS: readonly string[] = ["Read", "Glob", "Grep", ...CLAUDE_HELPER_TOOLS];

/**
 * Befehle, die der Koordinator trotz voller Werkzeuge nicht ausführen darf: Er veröffentlicht nichts selbst. Codeänderungen
 * gehen als Plan an die Teams, gemergt wird nur über `merge_change_set`, wo Orca Rechte und Checks prüft.
 */
export const COORDINATOR_DENIED_COMMANDS: readonly string[] = ["git push", "gh pr create", "gh pr merge"];

/** Regel für `--allowedTools`, die einen freigegebenen Befehlsprefix erlaubt, z. B. `Bash(pnpm test:*)`. */
export function bashRuleFor(prefix: string): string {
  return `Bash(${prefix}:*)`;
}

/** Was Claude über die Berechtigungen eines Jobs wissen muss: der Modus des Agents und ob es ein Koordinator-Lauf ist. */
export type PermissionContext = Pick<AssignJobMessage, "permissions" | "coordinator" | "harness">;

/**
 * Flags, mit denen Claude den Berechtigungsmodus des Agents durchsetzt (FR-TEAM-02). Keine Shell, jedes Element ist ein
 * Argument:
 * - Koordinator: `--dangerously-skip-permissions` wie `full`, also Shell, Dateien, Web und Unteragents im isolierten
 *   Runner, damit er kleine Aufgaben (ausprobieren, Screenshots, Abhängigkeiten installieren) selbst erledigt. Er
 *   bleibt `read_only`: Orca committet und pusht nach seinem Lauf nichts, und Veröffentlichen ist ihm verboten
 *   (`--disallowedTools`, siehe `claudeDisallowedTools`).
 * - `read_only`: nur Lese- und Hilfswerkzeuge (`--tools`) und `dontAsk`, also nichts außerhalb der Freigabeliste.
 * - `edit`: `acceptEdits` und die ganze Shell (`Bash` in `--allowedTools`): Befehle laufen im isolierten Runner.
 * - `edit_and_run`: `acceptEdits`, aber nur je freigegebenem Prefix eine `Bash(<prefix>:*)`-Regel.
 * - `full`: `--dangerously-skip-permissions`; der Runner ist ein isolierter Container (siehe README des Hosts).
 */
export function claudePermissionArgs(job: PermissionContext): string[] {
  if (job.coordinator === true) {
    return ["--dangerously-skip-permissions"];
  }
  switch (job.permissions.mode) {
    case "read_only":
      return ["--tools", CLAUDE_READ_ONLY_TOOLS.join(","), "--permission-mode", "dontAsk"];
    case "edit":
    case "edit_and_run":
      return ["--permission-mode", "acceptEdits"];
    case "full":
      return ["--dangerously-skip-permissions"];
  }
}

/**
 * Werkzeuge, die Claude ohne Rückfrage nutzen darf: die Orca-Werkzeuge, alle Werkzeuge des Browsers (eine Regel ohne
 * Werkzeugnamen gilt für den ganzen MCP-Server), die Hilfswerkzeuge (Web, Unteragents, Aufgabenliste) und, im Modus
 * `edit` die ganze Shell und in `edit_and_run` die freigegebenen Befehle. Browser und Hilfswerkzeuge sind in jedem Modus erlaubt, auch in `read_only`: Sie ändern
 * keine Dateien im Repository und laufen isoliert im Runner-Container.
 */
export function claudeAllowedTools(job: PermissionContext): string[] {
  const { permissions } = job;
  const commands = job.coordinator === true ? [] : permissions.mode === "edit" ? ["Bash"] : permissions.mode === "edit_and_run" ? permissions.allowedCommands.map(bashRuleFor) : [];
  const harness = harnessOf(job);
  return [
    ...orcaToolsOf(job).map(mcpToolName),
    ...(harness.browser ? [`mcp__${BROWSER_MCP_SERVER}`] : []),
    ...harness.mcpServers.map((server) => `mcp__${server.name}`),
    ...CLAUDE_HELPER_TOOLS,
    ...commands,
  ];
}

/** Verbotene Befehle (`--disallowedTools`); Verbote gelten auch mit `--dangerously-skip-permissions`. Nur beim Koordinator. */
export function claudeDisallowedTools(job: PermissionContext): string[] {
  return job.coordinator === true ? COORDINATOR_DENIED_COMMANDS.map(bashRuleFor) : [];
}

/**
 * Argumente für den Playwright-MCP-Server eines Jobs:
 * - `--headless` und die Headless Shell (`--executable-path`): kein Bildschirm im Container, kleineres Image.
 * - `--isolated`: das Browserprofil lebt nur im Speicher; kein Job sieht Cookies oder Anmeldungen eines anderen.
 * - `--no-sandbox`: Chromiums eigene Sandbox braucht Benutzer-Namensräume, die das Standard-seccomp-Profil von Docker
 *   verbietet. Die Isolation übernimmt der Runner-Container.
 * - `--output-dir`: Screenshots und Snapshots landen in `browserOutputDir`.
 * - `--proxy-server` (nur mit Netzwerk-Allowlist): Chromium geht über den Egress-Proxy des Runners, ohne Ausnahmen
 *   (`--proxy-bypass` bleibt leer); der Browser erreicht nur erlaubte Hosts.
 */
export function browserMcpArgs(jobNumber: number, proxyUrl?: string): string[] {
  return [
    "--headless",
    "--isolated",
    "--no-sandbox",
    "--executable-path",
    BROWSER_EXECUTABLE,
    "--output-dir",
    browserOutputDir(jobNumber),
    ...(proxyUrl === undefined ? [] : ["--proxy-server", proxyUrl]),
  ];
}

/** MCP-Konfiguration des Browsers als JSON-Zeichenkette; `claude --mcp-config` nimmt Dateien und JSON-Zeichenketten. */
export function browserMcpConfigText(jobNumber: number, proxyUrl?: string): string {
  return JSON.stringify({ mcpServers: { [BROWSER_MCP_SERVER]: { command: BROWSER_MCP_COMMAND, args: browserMcpArgs(jobNumber, proxyUrl) } } });
}

/**
 * Inhalt der MCP-Konfiguration für `claude --mcp-config`: startet den Runner-MCP-Server und übergibt ihm den Socket des
 * Jobs und den Bereitstellungsordner der Ablage. Der Server bekommt keine Zugangsdaten; er spricht nur mit dem Host über
 * den Socket.
 */
export function mcpConfigText(socketPath: string, groups?: readonly ToolGroup[]): string {
  const config = {
    mcpServers: {
      [ORCA_MCP_SERVER]: {
        command: "node",
        args: [ORCA_MCP_ENTRY],
        // Ohne Angabe bietet der MCP-Server alle Werkzeuge an (alte Konfigurationen); mit Angabe nur die genannten Gruppen.
        env: { ORCA_MCP_SOCKET: socketPath, ORCA_MCP_FILES_DIR: CONTAINER_FILES_DIR, ...(groups === undefined ? {} : { ORCA_MCP_GROUPS: groups.join(",") }) },
      },
    },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Zweite MCP-Konfiguration (JSON-Zeichenkette): der Browser, wenn das Plugin an ist, und die eigenen MCP-Server des
 * Projekts. `undefined`, wenn beides fehlt.
 */
export function extraMcpConfigText(job: Pick<AssignJobMessage, "harness" | "jobNumber">, proxyUrl?: string): string | undefined {
  const servers: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {};
  if (harnessOf(job).browser) {
    servers[BROWSER_MCP_SERVER] = { command: BROWSER_MCP_COMMAND, args: browserMcpArgs(job.jobNumber, proxyUrl) };
  }
  for (const server of customMcpServers(job)) {
    servers[server.name] = { command: server.command, args: server.args, ...(Object.keys(server.env).length === 0 ? {} : { env: server.env }) };
  }
  return Object.keys(servers).length === 0 ? undefined : JSON.stringify({ mcpServers: servers });
}

/** Umgebung für `claude` im Container: das Zeitlimit für Werkzeugaufrufe (Frage an einen Menschen). */
export function claudeEnv(): Record<string, string> {
  return { MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS) };
}

/** Hinweis an die CLI: Ordnerstruktur, Commit-Trailer, Werkzeuge von hello-orca und dass nicht gepusht wird. */
export function orcaNote(job: AssignJobMessage): string {
  const lines = ["Hinweise von hello-orca:"];
  if (job.repositories.length === 0) {
    lines.push(`- Du arbeitest in ${jobWorkDir(job.jobNumber)}. Es ist kein Repository mit dem Job verknüpft.`);
  } else if (job.repositories.length === 1) {
    const [only] = job.repositories;
    lines.push(`- Du arbeitest im Git-Worktree des Repositories «${only?.alias ?? ""}» auf dem Branch «${localBranchOf(job)}».`);
  } else {
    lines.push(`- Das Arbeitsverzeichnis enthält je ein Git-Worktree-Verzeichnis pro Repository, alle auf dem Branch «${localBranchOf(job)}»:`);
    for (const repository of job.repositories) {
      lines.push(`  - ${repository.alias}/`);
    }
  }
  if (job.baseBranches !== undefined && job.baseBranches.length > 0) {
    const others = otherBaseBranches(job);
    lines.push(
      others.length > 0
        ? `- Dein Branch enthält bereits die Ergebnisse der Vorgänger-Jobs (Branches: ${others.join(", ")}).`
        : "- Dein Branch enthält bereits die Ergebnisse der Vorgänger-Jobs.",
    );
  }
  lines.push(`- Werkzeuge von hello-orca: ${mcpToolName("post_message")} schreibt eine Nachricht in den Thread dieses Auftrags. ${mcpToolName("post_image")} zeigt ein Bild (PNG, JPEG, GIF oder WebP, höchstens 4 MB) aus einer Datei, z. B. einen Screenshot, mit optionaler Bildunterschrift im Thread. ${mcpToolName("ask_human")} stellt den Menschen eine Frage (sie erscheint im Thread und im Hauptchat); du wartest dann auf die Antwort, die als Ergebnis des Werkzeugs zurückkommt. Bei einer Entscheidung gibst du mit options 2 bis 4 Antworten vor (label kurz, description ein Satz, was dann geschieht) und mit recommended die Option, die du empfiehlst; Menschen können trotzdem frei antworten. ${mcpToolName("read_messages")} liest weiteren Chatverlauf des Projekts; nutze es nur, wenn du ihn brauchst.`);
  lines.push(
    "- Menschen lesen deine Nachrichten und deine letzte Antwort im Chat. Schreib kurz und gegliedert: zuerst das Ergebnis in einem Satz (z. B. «PR 116 ist konfliktfrei, Tests grün.»), danach höchstens ein paar Punkte als Liste. Keine langen Absätze, keine Wiederholung des Auftrags. Befehle, Pfade, Branches und Dateinamen in `Backticks`, längeren Code oder Ausgaben in ```-Blöcken mit Sprache (z. B. ```ts). Markdown wird dargestellt.",
  );
  lines.push(`- ${mcpToolName("request_job")} beauftragt ein anderes Team oder einen anderen Agent des Projekts (target: Handle ohne @, title: kurzer Titel für Menschen). Der Auftrag läuft als eigener Job; mit dependsOnCurrent startet er erst nach deinem Erfolg. Nutze es nur, wenn du für eine Teilaufgabe wirklich ein anderes Team brauchst.`);
  const harness = harnessOf(job);
  if (harness.scratchpad) {
    lines.push(`- Ablage des Projekts: ein gemeinsamer Dateispeicher aller Agents und Menschen des Projekts, unabhängig vom Repository (z. B. Entwürfe, Bilder, Notizen, Zwischenergebnisse für andere Teams). ${mcpToolName("write_file")} legt eine Datei aus dem Container unter einem Pfad ab (ersetzt eine bestehende), ${mcpToolName("list_files")} zeigt den Inhalt, ${mcpToolName("read_file")} holt eine Datei in den Container. Lege dort nur ab, was andere sehen sollen; Code gehört ins Repository.`);
  }
  if (harness.board) {
    lines.push(`- Board des Projekts: eine gemeinsame Zeichenfläche (Kreativboard) der Menschen und Agents mit Zeichnungen, Formen, Texten, Notizen, Bildern und Kommentaren. ${mcpToolName("board_read")} liefert alle Elemente als JSON (Weltkoordinaten in Pixeln, y nach unten) und wer sie zuletzt geändert hat, ${mcpToolName("board_view")} zeigt das Board oder einen Ausschnitt als Bild, ${mcpToolName("board_edit")} legt Elemente an, verschiebt, ändert, löscht und beantwortet Kommentare. ${harness.scratchpad ? `Bilder legst du mit ${mcpToolName("write_file")} in der Ablage ab und platzierst sie mit der Operation add_image. ` : ""}Nutze das Board, wenn Menschen dich darauf hinweisen oder du Ideen, Skizzen oder Entwürfe sichtbar machen willst.`);
  }
  if (harness.browser) {
    lines.push(`- Eingebauter Browser: Die Werkzeuge mcp__${BROWSER_MCP_SERVER}__* steuern einen Chromium ohne Bildschirm in deinem Container (Seiten öffnen, klicken, Formulare ausfüllen, Screenshots). Ein Server, den du im Container startest, ist unter http://localhost:<port> erreichbar. Screenshots und Snapshots legt er in ${browserOutputDir(job.jobNumber)} ab, aber nur, wenn du beim Screenshot keinen Dateinamen angibst oder einen absoluten Pfad in diesem Ordner: Ein relativer Dateiname landet im Repository und damit im Commit. Einen Screenshot zeigst du im Thread mit ${mcpToolName("post_image")} und seinem Pfad.`);
  }
  if (harness.mcpServers.length > 0) {
    lines.push(`- Weitere MCP-Server dieses Projekts: ${harness.mcpServers.map((server) => `mcp__${server.name}__*`).join(", ")}. Nutze sie, wenn der Auftrag es verlangt.`);
  }
  if (harness.env.length > 0) {
    lines.push(`- Umgebungsvariablen des Projekts sind gesetzt: ${harness.env.map((variable) => variable.name).join(", ")}. Ihre Werte sind vertraulich: schreib sie nie in den Chat, in Dateien oder in Commits.`);
  }
  if (job.coordinator === true && harness.memoryEnabled === true) {
    lines.push(`- Projektgedächtnis: ${mcpToolName("memory_write")} ersetzt den ganzen Text (höchstens ${String(MEMORY_MAX_CHARS)} Zeichen). Halte darin kurz fest, was jeder Job über das Projekt wissen sollte (Entscheidungen, Konventionen, Stolpersteine, Befehle); lies den aktuellen Stand im Abschnitt «Projektgedächtnis» oben, und lösche Überholtes.`);
  }
  lines.push(
    job.capability === "codex"
      ? "- Du hast Websuche: Schau im Web nach, wenn du aktuelle Informationen oder Dokumentation brauchst."
      : `- Weitere Werkzeuge wie in Claude Code: Websuche und Webseiten abrufen (WebSearch, WebFetch), Unteragents für Teilaufgaben (Agent) und eine Aufgabenliste (TodoWrite).${job.permissions.mode === "full" || job.permissions.mode === "edit" || job.coordinator === true ? " Dazu die Shell (Bash): Abhängigkeiten installieren, Server starten, Tests und Skripte ausführen." : ""}`,
  );
  if (job.coordinator === true) {
    lines.push(
      "- Du bist der Koordinator und hast im Runner alle Werkzeuge: Shell, Dateien, Web, Browser und Unteragents. Erledige kleine Aufgaben ohne Codeänderung selbst, statt zu sagen, dass du es nicht kannst: etwas ausprobieren, Abhängigkeiten installieren (`npm install`, `pnpm install`), einen Dev-Server starten, Screenshots mit dem Browser machen, in die Ablage legen oder aufs Board setzen, im Web nachsehen.",
    );
    lines.push(
      "- Was du im Arbeitsverzeichnis änderst, übernimmt hello-orca nicht: Es gibt keinen Commit und keinen Pull Request. Codeänderungen am Repository schlägst du als Plan vor. Push nicht und öffne oder merge keinen Pull Request selbst.",
    );
  } else if (job.permissions.mode === "read_only") {
    lines.push("- Du hast nur Lesezugriff: Ändere keine Dateien und committe nichts. hello-orca erstellt für diesen Auftrag keinen Commit und keinen Pull Request.");
  } else {
    lines.push(`- Committe deine Änderungen. Jeder Commit soll die Zeile «${job.commitTrailer}» als Trailer enthalten.`);
    lines.push(`- Bleib auf diesem Branch: Leg keinen eigenen Branch an und wechsle nicht. Push nicht und öffne keinen Pull Request. hello-orca veröffentlicht deine Commits nach deinem Lauf als «${job.branch}» und erstellt oder aktualisiert den Pull Request dazu; andere Aufträge desselben Plans landen im selben Pull Request.`);
    lines.push("- Hast du nichts geändert (z. B. bei einer reinen Prüfung), committe nichts; dann entsteht auch kein Pull Request.");
  }
  return lines.join("\n");
}

/** Prompt der CLI: Team-Prompt, Agent-Prompt, Auftrag und der hello-orca-Hinweis (FR-JOB-05). */
export function buildPrompt(job: AssignJobMessage): string {
  const sections = [job.prompt.team, job.prompt.agent, job.prompt.instruction].map((section) => section.trim()).filter((section) => section !== "");
  const memory = harnessOf(job).memory;
  if (memory !== undefined && memory.trim() !== "") {
    sections.push(`Projektgedächtnis (Notizen zu diesem Projekt, gepflegt von Menschen und dem Koordinator):\n${memory.trim()}`);
  }
  sections.push(orcaNote(job));
  return sections.join("\n\n");
}

/**
 * Argumente für `claude` im Headless-Modus. Nur der hello-orca-MCP-Server (Datei `mcpConfigPath`) und der Browser (JSON-Zeichenkette)
 * sind geladen (`--strict-mcp-config`); ihre Werkzeuge sind ohne Rückfrage erlaubt, dazu je nach Modus die freigegebenen Befehle (`claudePermissionArgs`). Der Prompt steht
 * nach `--`, damit ein Prompt, der mit `-` beginnt, nicht als Option gelesen wird. Es gibt keinen Shell-String: jedes
 * Element ist ein eigenes Argument.
 */
/** `--model <name>` für Claude, wenn der Agent ein Modell vorgibt; sonst nichts (Standardmodell der CLI). */
export function claudeModelArgs(job: Pick<AssignJobMessage, "model">): string[] {
  return job.model === undefined ? [] : ["--model", job.model];
}

function disallowedToolsArgs(job: PermissionContext): string[] {
  const denied = claudeDisallowedTools(job);
  return denied.length === 0 ? [] : ["--disallowedTools", ...denied];
}

/** Weitere Angaben für einen Lauf der CLI: Sitzung fortsetzen und anderer Prompt (Reparaturrunde). */
export interface LaunchOptions {
  /** Sitzung der CLI, die der Lauf fortsetzt; der Server nennt die des Vorgänger-Jobs, der Host die eigene für Reparaturrunden. */
  readonly resumeSessionId?: string | undefined;
  /** Prompt statt des gewöhnlichen (Reparaturrunde nach rotem Prüfbefehl). */
  readonly prompt?: string | undefined;
  /** Egress-Proxy des Runners (Netzwerk-Allowlist); der eingebaute Browser geht dann darüber. */
  readonly proxyUrl?: string | undefined;
}

export function claudeArgv(job: AssignJobMessage, mcpConfigPath: string, options: LaunchOptions = {}): string[] {
  const extra = extraMcpConfigText(job, options.proxyUrl);
  const harness = harnessOf(job);
  return [
    "claude",
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    String(job.limits.maxTurns),
    ...claudeModelArgs(job),
    ...claudePermissionArgs(job),
    ...(options.resumeSessionId === undefined ? [] : ["--resume", options.resumeSessionId]),
    ...(harness.maxCostUsd === undefined ? [] : ["--max-budget-usd", String(harness.maxCostUsd)]),
    "--mcp-config",
    mcpConfigPath,
    ...(extra === undefined ? [] : [extra]),
    "--strict-mcp-config",
    ...disallowedToolsArgs(job),
    "--allowedTools",
    ...claudeAllowedTools(job),
    "--",
    options.prompt ?? buildPrompt(job),
  ];
}

/**
 * Startet einen Befehl als eigene Prozessgruppe (`setsid -w`, wartet und liefert den Exit-Code des Befehls). Die PID der
 * Gruppe landet in `pidFile`, damit Zeitlimit und Abbruch die ganze Gruppe beenden können.
 */
export function launchArgv(pidFile: string, command: readonly string[]): string[] {
  return ["setsid", "-w", "sh", "-c", LAUNCH_SCRIPT, pidFile, ...command];
}

/** Sendet `signal` (z. B. `TERM`, `KILL`) an die Prozessgruppe aus `pidFile`. */
export function signalArgv(pidFile: string, signal: "TERM" | "KILL"): string[] {
  return ["sh", "-c", SIGNAL_SCRIPT, pidFile, signal];
}

export function mkdirArgv(path: string): string[] {
  return ["mkdir", "-p", path];
}

export function removeTreeArgv(path: string): string[] {
  return ["rm", "-rf", "--", path];
}

/** Git im Container des Agents ohne interaktive Nachfragen. Dort gibt es keine Zugangsdaten; `origin` ist der Mirror unter /orca/mirror. */
function gitArgv(repo: string, args: readonly string[]): string[] {
  return ["env", "GIT_TERMINAL_PROMPT=0", "git", "-C", repo, ...args];
}

export function pruneArgv(repo: string): string[] {
  return ["git", "-C", repo, "worktree", "prune"];
}

/** Holt `origin` des Klons im Agent-Container. `origin` ist der Mirror; ihn aktualisiert vorher der Git-Sidecar (`mirrorSyncArgv`). */
export function fetchArgv(repo: string): string[] {
  return gitArgv(repo, ["fetch", "origin"]);
}

/** Holt einen einzelnen Branch vom Mirror (aktualisiert `origin/<branch>`), z. B. vor dem Zusammenführen paralleler Jobs. */
export function fetchBranchArgv(repo: string, branch: string): string[] {
  return gitArgv(repo, ["fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`]);
}

/**
 * Worktree auf dem lokalen Branch `localBranch` (`-B` setzt einen gleichnamigen, verwaisten Branch zurück) ab
 * `origin/<startBranch>`: dem veröffentlichten Branch des Jobs, wenn es ihn schon gibt, sonst dem Standard-Branch.
 */
export function worktreeAddArgv(repo: string, localBranch: string, path: string, startBranch: string): string[] {
  return ["git", "-C", repo, "worktree", "add", "-B", localBranch, path, `origin/${startBranch}`];
}

/**
 * Lokaler Branch des Worktrees: immer `orca/job-<n>`. Mehrere Jobs desselben Plans veröffentlichen auf denselben Branch;
 * Git erlaubt einen Branch aber nur in einem Worktree, darum arbeitet jeder Job lokal auf seinem eigenen.
 */
export function localBranchOf(job: Pick<AssignJobMessage, "jobNumber">): string {
  return jobBranchName(job.jobNumber);
}

/** Branches der Vorgänger, die zusammengeführt werden müssen: ohne den eigenen Branch (gemeinsamer Branch eines Plans). */
export function otherBaseBranches(job: Pick<AssignJobMessage, "baseBranches" | "branch">): string[] {
  return (job.baseBranches ?? []).filter((branch) => branch !== job.branch);
}

/** Der Commit, auf dem der Worktree steht (`git rev-parse HEAD`). */
export function headArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "rev-parse", "HEAD"];
}

/** Ein vollständiger Commit-Hash, wie `git rev-parse HEAD` ihn ausgibt. */
export const CommitHash = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** Prüft, ob `origin/<branch>` im Repository existiert (Exit-Code 0); nach dem Fetch, ohne Ausgabe. */
export function remoteBranchExistsArgv(repo: string, branch: string): string[] {
  return ["git", "-C", repo, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`];
}

/** Führt den Branch eines Vorgänger-Jobs (`origin/<branch>`) in den Worktree ein; die Commit-Identität kommt wie bei `commitArgv` aus der Git-Konfiguration im Container. */
export function mergeBaseBranchArgv(worktree: string, branch: string): string[] {
  return ["git", "-C", worktree, "merge", "--no-edit", `origin/${branch}`];
}

export function mergeAbortArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "merge", "--abort"];
}

export function worktreeRemoveArgv(repo: string, path: string): string[] {
  return ["git", "-C", repo, "worktree", "remove", "--force", path];
}

export function statusArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "status", "--porcelain"];
}

export function addAllArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "add", "-A"];
}

export function commitArgv(worktree: string, subject: string, trailer: string): string[] {
  return ["git", "-C", worktree, "commit", "-m", subject, "-m", trailer];
}

/** Zahl der Commits, die der Job selbst beigetragen hat: von seinem Startpunkt (`start`, ein Commit-Hash) bis `HEAD`. */
export function ownCommitCountArgv(worktree: string, start: string): string[] {
  return ["git", "-C", worktree, "rev-list", "--count", `${start}..HEAD`];
}

// --- Befehle des Git-Sidecars (`orca-git`, siehe images/runner/orca-git.sh) ---------------------------------------------------
// Alles mit Zugangsdaten läuft dort, nie im Container des Agents. Die Listen sind die Argumente von `orca-git`.

/** Mirror eines Repositories im Sidecar anlegen bzw. aktualisieren (clone/fetch von der echten URL, mit Zugangsdaten). */
export function mirrorSyncArgv(alias: string, url: string, defaultBranch: string): string[] {
  return ["mirror-sync", alias, url, defaultBranch];
}

/**
 * Veröffentlicht `HEAD` des Worktrees von Job `jobNumber` als `<branch>` auf der URL des Repositories. Der Sidecar holt den
 * Commit zuerst in seinen eigenen Mirror und pusht von dort gehärtet an die ausdrückliche URL; ein Git-Befehl mit Zugangsdaten
 * läuft nie in einem Repository, das der Agent verändern kann. `HEAD` statt des lokalen Branch-Namens: Hat der Agent trotz
 * Hinweis auf einem eigenen Branch gearbeitet, landen seine Commits trotzdem im Branch des Jobs.
 */
export function pushArgv(jobNumber: number, alias: string, url: string, branch: string): string[] {
  return ["push", String(jobNumber), alias, url, branch];
}

/** Abgewiesener Push, weil `origin/<branch>` inzwischen weiter ist (paralleler Job desselben Plans). */
export function isPushRejected(stderr: string): boolean {
  return /\[rejected\]|non-fast-forward|fetch first|failed to push some refs/i.test(stderr);
}

/**
 * `[HOST/]OWNER/REPO` für `gh --repo`, abgeleitet aus der Git-URL (`https://github.com/o/r(.git)`, `git@github.com:o/r(.git)`,
 * `ssh://git@github.com/o/r(.git)`). Für github.com ohne Host. `undefined`, wenn die URL nicht genau `owner/repo` hat.
 */
export function ghRepoOf(remoteUrl: string): string | undefined {
  const base = webBaseOf(remoteUrl);
  if (base === undefined) {
    return undefined;
  }
  const url = new URL(base);
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  if (segments.length !== 2 || !segments.every((segment) => /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(segment))) {
    return undefined;
  }
  const slug = segments.join("/");
  return url.hostname === "github.com" ? slug : `${url.host}/${slug}`;
}

/** Prüft, ob `gh` im Sidecar angemeldet ist (Exit-Code 0). */
export function ghAuthArgv(): string[] {
  return ["gh", "auth", "status"];
}

/** Offene PRs des Repositories `repo` (`OWNER/REPO`) mit `<branch>` als Kopf (`gh pr list --head`); höchstens einer, als JSON. */
export function openPrOfBranchArgv(repo: string, branch: string): string[] {
  return ["gh", "pr", "list", "--repo", repo, "--head", branch, "--state", "open", "--json", "url", "--limit", "1"];
}

/** Antwort von `openPrOfBranchArgv`. */
export const GhOpenPrList = z.array(z.object({ url: z.string().regex(/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/).max(500) })).max(1);

export function prCreateArgv(repo: string, branch: string, base: string, title: string, body: string): string[] {
  return ["gh", "pr", "create", "--repo", repo, "--head", branch, "--base", base, "--title", title, "--body", body];
}

/** Die URL eines Pull Requests auf GitHub, wie `gh pr create` sie ausgibt. */
export const GithubPullRequestUrl = z.string().regex(/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/);

/** Liest die PR-URL aus der Ausgabe von `gh pr create` (letzte Zeile mit einer https-Adresse). */
export function parsePullRequestUrl(stdout: string): string | undefined {
  const line = stdout
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("https://"))
    .pop();
  const parsed = GithubPullRequestUrl.safeParse(line);
  return parsed.success ? parsed.data : undefined;
}

/** Zahl aus der Ausgabe eines Befehls (z. B. `git rev-list --count`). */
export const CountOutput = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .transform((value) => Number(value));

const SCP_LIKE_REMOTE = /^(?:[^@/\s]+@)?(?<host>[^:/\s]+):(?!\/\/)(?<path>[^\s]+)$/;

/**
 * Web-Adresse eines Repositories aus seiner Git-URL: `https://host/owner/repo`, `ssh://git@host/owner/repo.git` und
 * die scp-ähnliche Form `git@host:owner/repo.git` ergeben alle `https://host/owner/repo`. Andere Formen: `undefined`.
 */
export function webBaseOf(remoteUrl: string): string | undefined {
  let host: string;
  let path: string;
  if (remoteUrl.startsWith("https://") || remoteUrl.startsWith("ssh://")) {
    if (!URL.canParse(remoteUrl)) {
      return undefined;
    }
    const url = new URL(remoteUrl);
    // Bei ssh ist der Port der SSH-Port, nicht der des Webs; bei https bleibt er erhalten.
    host = url.protocol === "https:" ? url.host : url.hostname;
    path = url.pathname;
  } else {
    const match = SCP_LIKE_REMOTE.exec(remoteUrl);
    const scpHost = match?.groups?.["host"];
    const scpPath = match?.groups?.["path"];
    if (scpHost === undefined || scpPath === undefined) {
      return undefined;
    }
    host = scpHost;
    path = scpPath.startsWith("/") ? scpPath : `/${scpPath}`;
  }
  const cleaned = path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  if (host === "" || cleaned.split("/").filter((segment) => segment !== "").length < 2) {
    return undefined;
  }
  return `https://${host}/${cleaned}`;
}

/**
 * Link zum Vergleichen eines Branches mit dem Standard-Branch, ohne PR (FR-MERGE-01). GitLab bekommt die Adresse für
 * eine neue Merge-Request, GitHub und Gitea/Forgejo die Vergleichsseite.
 */
export function compareUrlFor(remoteUrl: string, defaultBranch: string, branch: string): string | undefined {
  const base = webBaseOf(remoteUrl);
  if (base === undefined) {
    return undefined;
  }
  const host = new URL(base).hostname;
  if (host.includes("gitlab")) {
    const params = new URLSearchParams({ "merge_request[source_branch]": branch, "merge_request[target_branch]": defaultBranch });
    return `${base}/-/merge_requests/new?${params.toString()}`;
  }
  const range = `${encodeURI(defaultBranch)}...${encodeURI(branch)}`;
  return host === "github.com" ? `${base}/compare/${range}?expand=1` : `${base}/compare/${range}`;
}

/** Ist das Repository auf GitHub (dort erstellt hello-orca einen PR mit `gh`)? */
export function isGithubRemote(repository: RepositorySpec): boolean {
  const base = webBaseOf(repository.url);
  return base !== undefined && new URL(base).hostname === "github.com";
}
