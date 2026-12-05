# hello-orca – Frontend-Architektur (`apps/web`)

Version 0.1 · Stand 2026-12-05 · Status: Entwurf

Dieses Dokument legt fest, wie der Angular-Code in `apps/web` organisiert wird. Es ist verbindlich für Menschen und Agents, die am Frontend arbeiten.

## 1. Grundsätze

- **Modernes Angular:** standalone Components, Signals, zoneless Change Detection, neue Control-Flow-Syntax (`@if`, `@for`), `inject()` statt Konstruktor-Injection.
- **Kein NgRx und keine andere State-Library.** State lebt in schlanken Signal-Services, Abläufe in **Actions** (Abschnitt 5).
- **Atomic Design** mit einem eigenen Design-System auf Basis von **spartan/ng**.
- **Tailwind nur strukturell.** Farben, Typografie und andere optische Eigenschaften kommen ausschliesslich aus Theme-Tokens und den Design-System-Komponenten (Abschnitt 6).
- **Fachlicher Schnitt:** Ordner folgen den Fachbereichen von Orca (Chat, Jobs, Hosts …), nicht technischen Typen.

## 2. Ordnerstruktur

```
apps/web/src/
├── app/
│   ├── core/                    Einmalige App-Infrastruktur
│   │   ├── auth/
│   │   ├── realtime/            RealtimeConnection, EventRouter, Event-Handler
│   │   ├── http/                Interceptors, API-Basis
│   │   ├── actions/             Action-Basisklasse, ActionRunner, History
│   │   └── error/
│   ├── design-system/
│   │   ├── tokens/              Theme: CSS-Variablen, Light/Dark
│   │   ├── atoms/               gekapselte spartan/ng-Komponenten
│   │   ├── molecules/
│   │   ├── organisms/
│   │   └── templates/           Layouts
│   ├── features/
│   │   ├── auth/
│   │   ├── workspace/
│   │   ├── project/
│   │   ├── chat/
│   │   ├── jobs/
│   │   ├── hosts/
│   │   └── admin/
│   ├── app.config.ts
│   └── app.routes.ts
└── styles/
    ├── tailwind.css             Tailwind-Import und reduziertes @theme
    └── global.scss              Reset, Basis-Typografie über Tokens
```

### 2.1 Aufbau eines Features

```
features/chat/
├── pages/
│   └── chat-page/
├── actions/
│   ├── send-message/
│   │   ├── send-message.action.ts
│   │   ├── send-message.action.spec.ts
│   │   └── index.ts
│   └── index.ts
├── state/
│   ├── chat.state.ts
│   └── index.ts
├── chat.routes.ts
└── index.ts                     exportiert NUR die Routes
```

- Ein Feature enthält nur **Pages**, **Actions** und **State**.
- Wiederverwendbare Darstellung gehört ins Design-System, nicht ins Feature.
- Features importieren **nie** aus anderen Features. Gemeinsames gehört nach `core/` oder ins Design-System.

## 3. Komponenten-Konventionen

### 3.1 Ein Ordner pro Komponente, drei Dateien

```
design-system/molecules/message-bubble/
├── message-bubble.component.ts
├── message-bubble.component.html
├── message-bubble.component.scss
├── message-bubble.component.spec.ts
└── index.ts
```

- Keine Inline-Templates und keine Inline-Styles.
- Schematic-Defaults in `angular.json`: `inlineTemplate: false`, `inlineStyle: false`, `style: "scss"`, `changeDetection: "OnPush"`, `standalone: true`.
- Präfix für Selektoren: `orca-` (z. B. `orca-message-bubble`).

### 3.2 Inputs und Outputs

- Ausschliesslich Signal-APIs: `input()`, `input.required()`, `output()`, `model()`.
- Design-System-Komponenten sind **rein präsentational**: kein State-Service, keine Actions, keine HTTP-Aufrufe.
- Optische Varianten werden über Inputs gesteuert (`variant`, `size`, `tone`), nie über Klassen von aussen.

### 3.3 Barrels

- Jeder Komponenten-, Action- und State-Ordner hat ein `index.ts`.
- Jede Design-System-Ebene hat ein `index.ts` (`atoms/index.ts` …).
- Path-Aliases in `tsconfig.json`:

| Alias | Ziel |
|---|---|
| `@orca/core` | `src/app/core/index.ts` |
| `@orca/ui/tokens` | `src/app/design-system/tokens/index.ts` |
| `@orca/ui/atoms` | `src/app/design-system/atoms/index.ts` |
| `@orca/ui/molecules` | `src/app/design-system/molecules/index.ts` |
| `@orca/ui/organisms` | `src/app/design-system/organisms/index.ts` |
| `@orca/ui/templates` | `src/app/design-system/templates/index.ts` |

- **Gegen zirkuläre Imports:** Innerhalb derselben Ebene wird **relativ** importiert, nie über das eigene Barrel.
- Features exportieren über ihr `index.ts` nur ihre Routes. `app.routes.ts` lädt sie lazy.

## 4. Atomic Design

| Ebene | Inhalt | Beispiele |
|---|---|---|
| **Tokens** | CSS-Variablen für Farben, Typografie, Abstände, Radien, Schatten, Motion | `--color-primary`, `--font-size-sm` |
| **Atoms** | Gekapselte spartan/ng-Komponenten (Brain + Helm), einziger Ort mit visuellen Tailwind-Klassen | Button, Input, Badge, Avatar, Icon, Spinner |
| **Molecules** | Kleine Kombinationen von Atoms | FormField, MessageBubble, MentionChip, RunnerStatus |
| **Organisms** | Eigenständige UI-Bereiche | ChatThread, MessageComposer, JobOutputPanel, ProjectSidebar |
| **Templates** | Layouts mit Slots (`ng-content`), ohne Daten | AppShell, ProjectLayout, SplitView |
| **Pages** | Liegen in den Features. Verbinden Templates und Organisms mit State und Actions. | ChatPage, JobDetailPage |

**Importrichtung** (nur abwärts):

```
pages → templates → organisms → molecules → atoms → tokens
```

Erzwungen wird das mit `eslint-plugin-boundaries` (Abschnitt 8).

## 5. State & Actions

### 5.1 State

State lebt in Signal-Services pro Feature, ohne Library:

```ts
@Injectable({ providedIn: 'root' })
export class ChatState {
  private readonly _messages = signal<Message[]>([]);
  readonly messages = this._messages.asReadonly();
  readonly unreadCount = computed(() => this._messages().filter(m => !m.read).length);

  /** Nur von Actions und Event-Handlern aufrufen. */
  add(message: Message): void { this._messages.update(list => [...list, message]); }
  replace(tempId: string, message: Message): void { /* … */ }
  remove(id: string): void { /* … */ }
}
```

- Nach aussen gehen nur `readonly`-Signals und `computed()`.
- Mutationen erfolgen ausschliesslich über **Actions** oder **Realtime-Event-Handler**, nie direkt aus Components.

### 5.2 Actions

Eine Action kapselt **einen fachlichen Ablauf** (Use Case). Sie ist eine **Instanz pro Ausführung** (Command-Pattern): Sie kann asynchron laufen, hat einen eigenen Status und kann sich mit `rollback()` rückgängig machen.

```ts
export type ActionStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'rolledBack';
export type ConcurrencyMode = 'parallel' | 'queue' | 'switch';

export abstract class Action<TInput, TResult = void> {
  private readonly _status = signal<ActionStatus>('idle');
  private readonly _error = signal<unknown>(null);
  private readonly _result = signal<TResult | undefined>(undefined);

  readonly status = this._status.asReadonly();
  readonly error = this._error.asReadonly();
  readonly result = this._result.asReadonly();
  readonly isRunning = computed(() => this._status() === 'running');

  /** Ob die Action über rollback() umkehrbar ist. */
  readonly undoable: boolean = true;
  /** Verhalten bei gleichzeitigen Ausführungen desselben Action-Typs. */
  readonly concurrency: ConcurrencyMode = 'parallel';

  constructor(protected readonly input: TInput) {}

  async execute(): Promise<TResult> {
    this._status.set('running');
    this._error.set(null);
    try {
      const result = await this.run();
      this._result.set(result);
      this._status.set('succeeded');
      return result;
    } catch (error) {
      this._error.set(error);
      this._status.set('failed');
      throw error;
    }
  }

  async rollback(): Promise<void> {
    if (!this.undoable) throw new Error(`${this.constructor.name} ist nicht umkehrbar`);
    await this.undo();
    this._status.set('rolledBack');
  }

  protected abstract run(): Promise<TResult>;
  protected abstract undo(): Promise<void>;
}
```

Beispiel:

```ts
export class SendMessageAction extends Action<{ projectId: string; text: string }, Message> {
  private readonly api = inject(ChatApi);
  private readonly state = inject(ChatState);
  private tempId = crypto.randomUUID();

  protected async run(): Promise<Message> {
    this.state.add(optimisticMessage(this.tempId, this.input));   // sofort sichtbar
    try {
      const saved = await this.api.send(this.input);
      this.state.replace(this.tempId, saved);                    // vom Server bestätigt
      return saved;
    } catch (e) {
      this.state.remove(this.tempId);
      throw e;
    }
  }

  protected async undo(): Promise<void> {
    const saved = this.result();
    if (saved) await this.api.delete(saved.id);
    this.state.remove(saved?.id ?? this.tempId);
  }
}
```

### 5.3 ActionRunner

- Führt Actions im **Injection-Context** aus (`runInInjectionContext`), damit `inject()` in Actions funktioniert.
- Setzt den `concurrency`-Modus durch: `parallel` (gleichzeitig), `queue` (nacheinander) oder `switch` (laufende Instanz wird abgebrochen).
- Protokolliert erfolgreiche, umkehrbare Actions in einer **History**. Sie ist die Basis für späteres Undo/Redo.

```ts
const action = runner.run(SendMessageAction, { projectId, text });
// im Template: action.isRunning(), action.error()
```

### 5.4 Regeln für Actions

- Eine Action pro Use Case. Benannt nach dem Ablauf: `VerbNounAction` (`StartRunnerAction`, `ApproveChangeSetAction`).
- Nicht umkehrbare Abläufe (PR mergen, Job starten) setzen `undoable = false`. Bei Bedarf gibt es stattdessen eine **kompensierende Action** (z. B. `CancelJobAction`).
- Components rufen **nur** Actions auf und lesen **nur** State bzw. den Status der Action.
- Actions dürfen andere Actions über den `ActionRunner` auslösen, aber keine Components kennen.

### 5.5 Realtime

- `RealtimeConnection` (in `core/realtime`) hält die WebSocket-Verbindung zum Server, inkl. Reconnect und Puffer.
- Eingehende Events werden mit den Zod-Schemas aus `@orca/protocol` validiert und vom `EventRouter` an **Event-Handler** pro Feature verteilt (z. B. `chat.message` → `ChatMessageReceivedHandler`).
- Event-Handler schreiben in den State, analog zu Actions, aber ohne History.

## 6. Styling & Theming

### 6.1 Tailwind nur strukturell

**Im HTML erlaubt** sind ausschliesslich Layout-Utilities:

- Layout: `flex`, `grid`, `inline-flex`, `hidden`, `block`, `contents`
- Ausrichtung: `items-*`, `justify-*`, `place-*`, `self-*`, `order-*`
- Grid und Flex: `grid-cols-*`, `col-span-*`, `flex-1`, `grow`, `shrink-*`, `basis-*`, `wrap`
- Abstände aus der Token-Skala: `gap-*`, `p-*`, `m-*`, `space-*`
- Grössen und Positionierung: `w-*`, `h-*`, `min-*`, `max-*`, `relative`, `absolute`, `inset-*`, `overflow-*`, `z-*`
- Responsive- und State-Prefixe für die oben genannten (`md:`, `lg:` …)

**Nicht erlaubt** im HTML (ausser in `design-system/atoms`): Farben (`bg-*`, `text-<farbe>`, `border-<farbe>`), Schriftgrössen und -gewichte, Fonts, Schatten, Radien, Opacity und Transitions.

Optische Eigenschaften entstehen über:

1. **Varianten-Inputs** der Design-System-Komponenten (`variant="danger"`, `size="sm"`)
2. **Komponenten-SCSS**, das ausschliesslich Token-Variablen nutzt

### 6.2 Durchsetzung

- **Tailwind v4 `@theme`:** Standard-Paletten und Typo-Skalen werden zurückgesetzt, z. B. `--color-*: initial; --text-*: initial; --font-*: initial; --shadow-*: initial;`. Es bleiben nur die semantischen Tokens, die spartan/ng braucht (`primary`, `muted`, `destructive` …). Klassen wie `bg-red-500` existieren damit gar nicht.
- **ESLint (Angular-Templates):** Eine Regel verbietet visuelle Utilities in allen `.html`-Dateien ausserhalb von `design-system/atoms/`.
- **Stylelint (SCSS):** Verbietet harte Farbwerte (Hex, `rgb()` …) und `px`-Schriftgrössen. Erlaubt sind nur `var(--…)`.

### 6.3 spartan/ng

- spartan/ng wird **nur in `atoms/`** verwendet. Die Helm-Komponenten von spartan nutzen intern semantische Tailwind-Klassen wie `bg-primary`. Das ist erlaubt, weil sie im Atom gekapselt sind.
- Alle höheren Ebenen verwenden nur die Orca-Atoms, nie spartan direkt.
- Neue spartan-Komponenten werden per spartan-CLI in einen Atom-Ordner generiert und dort gekapselt.

### 6.4 Theming

- Alle Tokens sind CSS-Variablen in `design-system/tokens`, kompatibel zu den shadcn/spartan-Tokens (`--background`, `--foreground`, `--primary` …), ergänzt um eigene Typo-, Abstands- und Motion-Tokens.
- Light/Dark (und weitere Themes) über `[data-theme]` auf `<html>`.
- Komponenten-SCSS referenziert ausschliesslich Tokens:

```scss
:host { display: block; }

.bubble {
  background: var(--color-surface-raised);
  color: var(--color-text);
  font-size: var(--font-size-sm);
  border-radius: var(--radius-md);

  &--own { background: var(--color-primary-subtle); }
}
```

## 7. Routing

- Die Routes spiegeln die Hierarchie: `/w/:workspaceId/p/:projectId/chat/:threadId`.
- `withComponentInputBinding()`: Route-Parameter kommen direkt als `input()` in die Pages.
- Jede Hierarchie-Ebene hat eine **Shell-Route** mit Template, z. B. Workspace-Shell → Projekt-Shell → Chat.
- Features werden lazy geladen (`loadChildren` aus dem Feature-`index.ts`).
- Daten werden beim Betreten einer Route über eine **Load-Action** im Resolver geladen.

## 8. Tooling & Qualitätsregeln

| Bereich | Werkzeug |
|---|---|
| Ebenen-Grenzen | `eslint-plugin-boundaries` (Importrichtung Abschnitt 4, Feature-Isolation) |
| Template-Regeln | `angular-eslint` plus eigene Regel für verbotene Utilities |
| Styles | Stylelint (nur Tokens) |
| Unit-Tests | Vitest (Actions, State, Components) |
| End-to-End | Playwright (z. B. „Job auslösen → Output → PR“) |
| i18n | Transloco (Laufzeit, `de` / `en`) |
| Formulare | Typed Reactive Forms (Signal Forms, sobald stabil) |
| Lange Listen | CDK Virtual Scroll (Chat, Job-Output) |

## 9. Checkliste für neue Komponenten

- [ ] Eigener Ordner mit `.ts`, `.html`, `.scss`, `.spec.ts`, `index.ts`
- [ ] Im Barrel der Ebene exportiert
- [ ] `OnPush`, Signal-Inputs und -Outputs
- [ ] Richtige Ebene gewählt; nur Importe von tieferen Ebenen
- [ ] Im HTML nur strukturelle Tailwind-Klassen
- [ ] SCSS nur mit Token-Variablen
- [ ] Präsentational, falls im Design-System (kein State, keine Actions)
