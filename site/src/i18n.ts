/** Texts of the website in English (default) and German. German must cover every English key. */
const en = {
  'meta.title': 'hello-orca – people and AI agents, one shared chat',
  'meta.description':
    'Self-hosted web app where people and AI coding agents (Claude Code, Codex) work together in a shared chat on projects with Git repositories.',
  'nav.features': 'Features',
  'nav.screenshots': 'Screenshots',
  'nav.download': 'Download',
  'nav.github': 'GitHub',
  'hero.title': 'People and AI agents, one shared chat.',
  'hero.lead':
    'hello-orca is a self-hosted web app where people and AI coding agents (Claude Code, Codex) work together on projects with shared Git repositories, on your own machines.',
  'hero.download': 'Download',
  'hero.source': 'View on GitHub',
  'hero.builtWithAi':
    'Built with AI: hello-orca is developed almost entirely by AI coding agents (Claude), directed and reviewed by its maintainer.',
  'features.title': 'What hello-orca does',
  'features.chat.title': 'Chat as control center',
  'features.chat.text':
    'One real-time chat per project with @mentions for teams and agents, threads, file and image uploads. Without an @, the Coordinator answers.',
  'features.coordinator.title': 'Coordinator and plans',
  'features.coordinator.text':
    'The Coordinator breaks larger tasks into a plan with subtasks and dependencies. Plans wait for a human’s approval and can be edited first.',
  'features.jobs.title': 'Jobs with live output',
  'features.jobs.text':
    'Parallel jobs per project, live output in the job thread, limits, cancel and retry. If an agent hits its usage limit, the job waits and continues.',
  'features.changeSets.title': 'Change sets and merge',
  'features.changeSets.text':
    'One pull request per changed repository, grouped into a change set. Authorized humans approve and merge, or turn on auto-merge after green checks.',
  'features.hosts.title': 'Your own machines',
  'features.hosts.text':
    'Agents run in Docker runners on your hosts, which connect outbound. The Claude, Codex and GitHub logins never leave the host.',
  'features.harness.title': 'Harness as plugins',
  'features.harness.text':
    'Files, board, runner browser, MCP servers, secrets, network allowlist, sandbox limits and more, switched on and configured per project.',
  'features.selfHosted.title': 'Self-hosted',
  'features.selfHosted.text':
    'A Docker Compose stack on your computer, home server or VPS. All data stays there: users, workspaces, chat, jobs and audit log.',
  'features.clients.title': 'Web, desktop and mobile',
  'features.clients.text':
    'Angular web app, desktop app for Windows and macOS and a Flutter app for Android, in English and German.',
  'shots.title': 'Screenshots',
  'shots.note': 'A demo instance with made-up data.',
  'shots.overview': 'Overview: projects, hosts with load and team templates.',
  'shots.chatPlan': 'Project chat: the Coordinator presents a plan, subtasks run as jobs.',
  'shots.jobThread': 'Job thread: live output, branch, model and host of a running job.',
  'shots.changeSet': 'Change set: pull request with checks, approval and merge.',
  'shots.board': 'Board: shared whiteboard next to the chat.',
  'shots.hosts': 'Hosts: your own machines and the agents’ sign-ins.',
  'download.title': 'Download',
  'download.lead': 'All files come from the latest GitHub release.',
  'download.version': 'Latest release:',
  'download.server.title': 'Server',
  'download.server.text': 'Runs the hello-orca instance with Docker (any engine, e.g. Docker Desktop, Rancher Desktop, OrbStack or Colima). One command, no account or token needed:',
  'download.server.unix': 'Linux (on macOS without sudo)',
  'download.server.win': 'Windows (PowerShell)',
  'download.server.hosts': 'Your machines for the agents (hosts) are connected the same way: the web app shows the command under Hosts.',
  'download.server.windows': 'Windows installer',
  'download.server.linux': 'Linux & macOS script',
  'download.copy': 'Copy',
  'download.copied': 'Copied',
  'download.desktop.title': 'Desktop app',
  'download.desktop.text': 'Client for Windows and macOS; can also start and configure a local server.',
  'download.desktop.windows': 'Windows installer',
  'download.desktop.mac': 'macOS (DMG)',
  'download.desktop.macNote':
    'macOS 12+, Apple silicon and Intel. The app is not notarized yet: after the first start, allow it once under System Settings → Privacy & Security → Open Anyway.',
  'download.mobile.title': 'Mobile app',
  'download.mobile.text': 'Client for Android and iOS.',
  'download.mobile.apk': 'Android APK',
  'download.all': 'All release files',
  'store.googlePlay.small': 'Get it on',
  'store.googlePlay.big': 'Google Play',
  'store.appStore.small': 'Download on the',
  'store.appStore.big': 'App Store',
  'store.soon': 'Coming soon',
  'footer.license': 'Source available under the PolyForm Noncommercial License 1.0.0: free to use, not for commercial purposes.',
  'footer.builtWithAi': 'Built with AI.',
  'footer.privacy': 'Privacy policy',
  'footer.imprint': 'Imprint',
  'footer.terms': 'Terms of use',
  'footer.support': 'Support',
  'footer.deleteAccount': 'Delete account',
  'page.privacy': 'Privacy policy',
  'page.imprint': 'Imprint',
  'page.terms': 'Terms of use',
  'page.support': 'Support',
  'page.deleteAccount': 'Delete your account and data',
  'page.notFound': 'Page not found',
  'page.updated': 'Last updated:',
  'page.back': 'Back to the home page',
  'placeholder.name': '[name of the responsible person]',
  'placeholder.street': '[street and number]',
  'placeholder.city': '[postal code and city]',
  'placeholder.country': '[country]',
  'placeholder.email': '[contact e-mail]',
  'lang.label': 'Language',
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Readonly<Record<MessageKey, string>>;

const de: Messages = {
  'meta.title': 'hello-orca – Menschen und KI-Agents in einem gemeinsamen Chat',
  'meta.description':
    'Selbst gehostete Web-App, in der Menschen und KI-Coding-Agents (Claude Code, Codex) in einem gemeinsamen Chat an Projekten mit Git-Repositories arbeiten.',
  'nav.features': 'Funktionen',
  'nav.screenshots': 'Screenshots',
  'nav.download': 'Download',
  'nav.github': 'GitHub',
  'hero.title': 'Menschen und KI-Agents in einem gemeinsamen Chat.',
  'hero.lead':
    'hello-orca ist eine selbst gehostete Web-App, in der Menschen und KI-Coding-Agents (Claude Code, Codex) gemeinsam an Projekten mit geteilten Git-Repositories arbeiten, auf deinen eigenen Rechnern.',
  'hero.download': 'Herunterladen',
  'hero.source': 'Auf GitHub ansehen',
  'hero.builtWithAi':
    'Built with AI: hello-orca wird fast vollständig von KI-Coding-Agents (Claude) entwickelt, gesteuert und geprüft von seinem Maintainer.',
  'features.title': 'Was hello-orca kann',
  'features.chat.title': 'Chat als Zentrale',
  'features.chat.text':
    'Ein Echtzeit-Chat pro Projekt mit @Erwähnungen für Teams und Agents, Threads, Datei- und Bild-Uploads. Ohne @ antwortet der Koordinator.',
  'features.coordinator.title': 'Koordinator und Pläne',
  'features.coordinator.text':
    'Der Koordinator zerlegt grössere Aufgaben in einen Plan mit Teilaufgaben und Abhängigkeiten. Pläne warten auf die Freigabe eines Menschen und lassen sich vorher bearbeiten.',
  'features.jobs.title': 'Jobs mit Live-Ausgabe',
  'features.jobs.text':
    'Parallele Jobs pro Projekt, Live-Ausgabe im Job-Thread, Limits, Abbrechen und Wiederholen. Erreicht ein Agent sein Nutzungslimit, wartet der Job und läuft danach weiter.',
  'features.changeSets.title': 'Change-Sets und Merge',
  'features.changeSets.text':
    'Ein Pull Request pro geändertem Repository, gebündelt zu einem Change-Set. Berechtigte Menschen geben frei und mergen, oder schalten «Automatisch mergen» nach grünen Checks ein.',
  'features.hosts.title': 'Deine eigenen Rechner',
  'features.hosts.text':
    'Agents laufen in Docker-Runnern auf deinen Hosts, die sich ausgehend verbinden. Die Logins für Claude, Codex und GitHub verlassen den Host nie.',
  'features.harness.title': 'Harness als Plugins',
  'features.harness.text':
    'Ablage, Board, Runner-Browser, MCP-Server, Secrets, Netzwerk-Allowlist, Sandbox-Limits und mehr, pro Projekt ein- und ausschaltbar und konfigurierbar.',
  'features.selfHosted.title': 'Selbst gehostet',
  'features.selfHosted.text':
    'Ein Docker-Compose-Stack auf deinem Computer, Heimserver oder VPS. Alle Daten bleiben dort: Benutzer, Workspaces, Chat, Jobs und Audit-Log.',
  'features.clients.title': 'Web, Desktop und Mobil',
  'features.clients.text':
    'Angular-Web-App, Desktop-App für Windows und macOS und eine Flutter-App für Android, auf Englisch und Deutsch.',
  'shots.title': 'Screenshots',
  'shots.note': 'Eine Demo-Instanz mit erfundenen Daten.',
  'shots.overview': 'Übersicht: Projekte, Hosts mit Auslastung und Team-Vorlagen.',
  'shots.chatPlan': 'Projekt-Chat: Der Koordinator legt einen Plan vor, Teilaufgaben laufen als Jobs.',
  'shots.jobThread': 'Job-Thread: Live-Ausgabe, Branch, Modell und Host eines laufenden Jobs.',
  'shots.changeSet': 'Change-Set: Pull Request mit Checks, Freigabe und Merge.',
  'shots.board': 'Board: gemeinsames Whiteboard neben dem Chat.',
  'shots.hosts': 'Hosts: deine eigenen Rechner und die Anmeldungen der Agents.',
  'download.title': 'Download',
  'download.lead': 'Alle Dateien stammen aus dem neuesten GitHub-Release.',
  'download.version': 'Neuestes Release:',
  'download.server.title': 'Server',
  'download.server.text': 'Betreibt die hello-orca-Instanz mit Docker (jede Engine, z. B. Docker Desktop, Rancher Desktop, OrbStack oder Colima). Ein Befehl, ohne Konto oder Token:',
  'download.server.unix': 'Linux (auf macOS ohne sudo)',
  'download.server.win': 'Windows (PowerShell)',
  'download.server.hosts': 'Deine Maschinen für die Agents (Hosts) verbindest du genauso: Die Weboberfläche zeigt den Befehl unter Hosts.',
  'download.server.windows': 'Windows-Installer',
  'download.server.linux': 'Skript für Linux & macOS',
  'download.copy': 'Kopieren',
  'download.copied': 'Kopiert',
  'download.desktop.title': 'Desktop-App',
  'download.desktop.text': 'Client für Windows und macOS; kann auch einen lokalen Server starten und einrichten.',
  'download.desktop.windows': 'Windows-Installer',
  'download.desktop.mac': 'macOS (DMG)',
  'download.desktop.macNote':
    'macOS 12+, Apple Silicon und Intel. Die App ist noch nicht von Apple beglaubigt: Nach dem ersten Start einmal unter Systemeinstellungen → Datenschutz & Sicherheit → «Trotzdem öffnen» erlauben.',
  'download.mobile.title': 'Mobile App',
  'download.mobile.text': 'Client für Android und iOS.',
  'download.mobile.apk': 'Android-APK',
  'download.all': 'Alle Release-Dateien',
  'store.googlePlay.small': 'Jetzt bei',
  'store.googlePlay.big': 'Google Play',
  'store.appStore.small': 'Laden im',
  'store.appStore.big': 'App Store',
  'store.soon': 'Demnächst',
  'footer.license': 'Quelltext verfügbar unter der PolyForm Noncommercial License 1.0.0: frei nutzbar, nicht für kommerzielle Zwecke.',
  'footer.builtWithAi': 'Built with AI.',
  'footer.privacy': 'Datenschutz',
  'footer.imprint': 'Impressum',
  'footer.terms': 'Nutzungsbedingungen',
  'footer.support': 'Support',
  'footer.deleteAccount': 'Konto löschen',
  'page.privacy': 'Datenschutzerklärung',
  'page.imprint': 'Impressum',
  'page.terms': 'Nutzungsbedingungen',
  'page.support': 'Support',
  'page.deleteAccount': 'Konto und Daten löschen',
  'page.notFound': 'Seite nicht gefunden',
  'page.updated': 'Stand:',
  'page.back': 'Zurück zur Startseite',
  'placeholder.name': '[Name der verantwortlichen Person]',
  'placeholder.street': '[Strasse und Nummer]',
  'placeholder.city': '[PLZ und Ort]',
  'placeholder.country': '[Land]',
  'placeholder.email': '[Kontakt-E-Mail]',
  'lang.label': 'Sprache',
};

export const languages = ['en', 'de'] as const;
export type Language = (typeof languages)[number];

export const messages: Readonly<Record<Language, Messages>> = { en, de };

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (languages as readonly string[]).includes(value);
}

export function isMessageKey(value: unknown): value is MessageKey {
  return typeof value === 'string' && Object.hasOwn(en, value);
}
