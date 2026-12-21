import type { Messages } from "../en";

export const harness: Messages["harness"] = {
  editor: {
    heading: "Harness",
    intro: "Der Harness bestimmt, womit die Agents dieses Projekts arbeiten: Werkzeuge, Umgebung und Prüfungen. Jedes Plugin lässt sich ein- und ausschalten und einstellen. Änderungen gelten für alle Jobs, die danach starten.",
    claudeOnly: "nur Claude",
    on: "An",
    off: "Aus",
    toggleLabel: "{title} ein- oder ausschalten",
    loadFailed: "Der Harness konnte nicht geladen werden.",
    saveFailed: "Das Plugin konnte nicht gespeichert werden.",
  },
  categories: {
    tools: "Werkzeuge",
    run: "Ablauf",
    safety: "Sicherheit und Kosten",
  },
  plugins: {
    scratchpad: {
      title: "Ablage",
      summary: "Gemeinsamer Dateispeicher des Projekts für Menschen und Agents (Werkzeuge list_files, read_file, write_file und Reiter «Ablage»).",
    },
    board: {
      title: "Board",
      summary: "Gemeinsame Zeichenfläche mit Notizen, Bildern und Kommentaren (Werkzeuge board_read, board_view, board_edit, board_create und Reiter «Board»).",
    },
    browser: {
      title: "Browser",
      summary: "Eingebauter Chromium ohne Bildschirm: Seiten öffnen, klicken, Screenshots machen.",
    },
    mcpServers: {
      title: "Eigene MCP-Server",
      summary: "Weitere MCP-Server für die Agents des Projekts, z. B. Sentry, eine Datenbank oder Figma.",
    },
    environment: {
      title: "Umgebung und Geheimnisse",
      summary: "Umgebungsvariablen und API-Schlüssel, die jeder Job im Runner sieht, damit Tests mit Schlüsseln laufen.",
    },
    verify: {
      title: "Prüf-Schleife",
      summary: "Tests, Lint und Build laufen vor dem Pull Request (aus dem Repository erkannt oder eigener Befehl). Sind sie rot, repariert der Agent zuerst.",
    },
    session: {
      title: "Sitzung fortsetzen",
      summary: "Neue Versuche und Folgeaufträge setzen die Sitzung des Vorgängers fort, statt bei null zu starten.",
    },
    economy: {
      title: "Token-Sparmodus",
      summary: "Hält den Token-Verbrauch tief: begrenzt die Befehlsausgabe, die der Agent liest, verdichtet lange Gespräche früher und lässt Subagents auf einem günstigeren Modell laufen.",
    },
    memory: {
      title: "Projektgedächtnis",
      summary: "Notizen zum Projekt, die jeder Job im Prompt bekommt. Der Koordinator pflegt sie.",
    },
    usage: {
      title: "Kosten und Tokens",
      summary: "Zeigt Kosten und Tokens je Job und Projekt. Optional mit Obergrenze je Job.",
    },
    network: {
      title: "Netzwerk",
      summary: "Der Runner erreicht nur erlaubte Hosts (Anthropic, OpenAI, Paketquellen, GitHub lesend und die Hosts des Projekts). Ausgeschaltet ist das Netzwerk offen.",
    },
    sandbox: {
      title: "Sandbox",
      summary: "Grenzen für den Runner-Container: CPU, Arbeitsspeicher und Prozesse.",
    },
    limits: {
      title: "Endlos-Schutz",
      summary: "Obergrenzen je automatischer Kette (Jobs, Laufzeit, Kosten, Tokens), damit sich Folgeaufträge, neue Versuche und Konfliktjobs nicht endlos gegenseitig anstossen.",
    },
  },
  form: {
    save: "Speichern",
    remove: "Entfernen",
    enabled: "Eingeschaltet",
    name: "Name",
  },
  usage: {
    limitLabel: "Obergrenze je Job in US-Dollar (leer = keine)",
    limitPlaceholder: "z. B. 5",
    hint: "Gilt für Claude: Der Job endet, sobald seine Kosten die Grenze erreichen. Codex meldet keine Kosten; dort zählen nur Tokens.",
    tokens: "{input} Tokens ein, {output} aus",
    tokensCached: "{input} Tokens ein ({percent} % aus dem Cache, {written} in den Cache geschrieben), {output} aus",
  },
  session: {
    onRetry: "Neue Versuche setzen die Sitzung des fehlgeschlagenen Jobs fort",
    onFollowUp: "Folgeaufträge im Thread setzen die Sitzung des Vorgängers fort",
    maxColdTokens: "Über so vielen Tokens frisch starten, sobald der Cache abgelaufen ist (leer = immer fortsetzen)",
    hint: "Gilt für Claude und Codex, auch mit Modell-Anbieter, aber nur wenn die Folgeaufgabe denselben Agent-Typ wie der Vorgänger nutzt. Ist die Sitzung im Runner nicht mehr da (z. B. nach einem neuen Runner), startet der Job frisch.",
  },
  economy: {
    maxOutputChars: "Befehlsausgabe, die der Agent liest, in Zeichen (leer = Standard der CLI)",
    compactAtTokens: "Gespräch ab so vielen Tokens verdichten (leer = Standard der CLI)",
    subagentModel: "Modell für Subagents (leer = keine Vorgabe, nur Claude)",
    hint: "Längere Ausgaben werden im Runner in eine Datei geschrieben; der Agent bekommt eine Vorschau und den Pfad und liest bei Bedarf weiter. Das Subagent-Modell gilt für Claude mit der Anmeldung des Hosts oder der Anthropic-API, nicht für Agents auf Haiku und nicht für Subagents, die selbst ein Modell nennen.",
  },
  verify: {
    command: "Eigener Befehl (leer = aus dem Repository erkennen)",
    commandPlaceholder: "z. B. pnpm lint && pnpm test",
    autoDetect: "Ohne eigenen Befehl: Prüfungen aus dem Repository erkennen",
    rounds: "Reparaturrunden (0 bis 5)",
    timeout: "Zeitlimit in Sekunden",
    failIfRed: "Job fehlschlagen lassen, wenn die Prüfungen rot bleiben (sonst wird veröffentlicht, die Warnung im Bericht vermerkt und Auto-Merge mergt nicht)",
    hint: "Die Prüfungen laufen im Runner in jedem Repository, in dem der Job etwas geändert hat. Sind sie rot, bekommt derselbe Agent die Ausgabe und repariert, bevor der Pull Request entsteht. Rote Prüfungen halten Auto-Merge auf, auch in Repositories ohne CI.",
    detected: "Erkannt werden: package.json-Skripte (typecheck, lint, test; build nur ohne diese) mit pnpm, yarn, bun oder npm, vorher Abhängigkeiten installieren; cargo test; go vet und go test; pytest; flutter bzw. dart analyze und test; sonst make check oder make test. Nur Werkzeuge, die im Runner installiert sind.",
  },
  limits: {
    jobs: "Jobs je Kette",
    runtime: "Laufzeit je Kette in Minuten",
    cost: "Kosten je Kette in US-Dollar",
    tokens: "Tokens je Kette",
    empty: "leer = keine Grenze",
    hint: "Eine Kette beginnt mit einem Job, den ein Mensch gestartet hat, und umfasst alles, was hello-orca oder der Koordinator daraus selbst startet: Planschritte, Aufträge an andere Agents, Fehleranalysen, neue Versuche, Konfliktjobs und Freigabeläufe. Ist eine Grenze erreicht, warten weitere Jobs der Kette und der Hauptchat fragt nach. Weiter gibt der Kette die Grenzen noch einmal; Stoppen bricht die wartenden Jobs ab. Laufzeit zählt nur die Arbeitszeit der Agents, Kosten nur soweit die CLI sie meldet (Claude).",
  },
  sandbox: {
    cpus: "CPU-Kerne (leer = unbegrenzt)",
    cpusPlaceholder: "z. B. 2",
    memory: "Arbeitsspeicher in MB",
    memoryPlaceholder: "z. B. 4096",
    pids: "Prozesse (höchstens)",
    pidsPlaceholder: "z. B. 512",
    hint: "Gilt für den Runner-Container dieses Projekts; laufende Runner übernehmen neue Grenzen sofort (docker update). Das Netzwerk regelt das Plugin «Netzwerk».",
  },
  network: {
    hosts: "Zusätzlich erlaubte Hosts (einer pro Zeile)",
    hint: "Hostname oder *.domain (jede Subdomain, nicht die Domain selbst), klein geschrieben, ohne https://, Port und Pfad; IP-Adressen sind nicht erlaubt. Höchstens {max} Einträge.",
    builtIn: "Eingebaute Liste ({count} Hosts, immer erlaubt)",
    info: "Der Runner erreicht das Netz nur über einen Proxy des Hosts, und der lässt nur diese Hosts durch (und nur Port 80 und 443, nie IP-Adressen oder interne Adressen). WebFetch, der eingebaute Browser, npm, pip und curl erreichen deshalb nur erlaubte Hosts; die Websuche läuft serverseitig bei Anthropic und funktioniert weiter. Wird etwas blockiert, steht es am Ende der Jobausgabe. Git und gh laufen ausserhalb des Runners und sind nicht betroffen. Änderungen gelten ab dem nächsten Start des Runners. Ausgeschaltet ist das Netzwerk offen.",
  },
  memory: {
    label: "Notizen zum Projekt",
    placeholder: "Konventionen, Entscheidungen, Befehle, Stolpersteine …",
    hint: "{count} von {max} Zeichen. Jeder Job bekommt diesen Text im Prompt. Der Koordinator darf ihn mit dem Werkzeug memory_write fortschreiben; deine Änderungen hier gelten sofort.",
  },
  mcp: {
    command: "Befehl",
    args: "Argumente (eines je Zeile)",
    env: "Umgebung (NAME=Wert je Zeile; {placeholder} setzt eine Variable des Projekts ein)",
    add: "MCP-Server hinzufügen",
    hint: "Stdio-Server, die im Runner starten (z. B. per npx). Geheimnisse legst du unter «Umgebung und Geheimnisse» an und verweist hier mit {placeholder} darauf. Feste Werte in der Umgebung gelten als Geheimnis: Nach dem Speichern zeigt die Liste sie nicht mehr an (leer lassen behält den gespeicherten Wert).",
  },
  environment: {
    value: "Wert",
    storedPlaceholder: "unverändert (gespeichert)",
    secret: "Geheimnis (wird nach dem Speichern nie wieder angezeigt)",
    add: "Variable hinzufügen",
    hint: "Gilt für die CLI und den Prüfbefehl jedes Jobs im Runner. Geheime Werte werden in der Ausgabe der Jobs geschwärzt. Namen wie PATH, HOME, ORCA_*, CLAUDE_* oder ANTHROPIC_* sind reserviert.",
  },
};
