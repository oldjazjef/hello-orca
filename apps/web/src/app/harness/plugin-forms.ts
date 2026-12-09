import { ChangeDetectionStrategy, Component, Directive, effect, input, output, signal, untracked } from "@angular/core";
import { type CustomMcpServer, type EnvVariable, MEMORY_MAX_CHARS, NETWORK_ALLOW_MAX, NETWORK_DEFAULT_ALLOW, type ScheduleEntry } from "@orca/protocol";
import type { HarnessConfigInputs, HarnessConfigs } from "@orca/protocol";
import { checkedOf, linesOf, numberOrNull, textOf } from "./form-helpers";

// Die Formulare der Plugins im Harness-Editor. Jedes bekommt die gespeicherte Konfiguration, hält Änderungen lokal und gibt
// beim Speichern die neue Konfiguration aus; geprüft wird sie vom Server (dieselben Zod-Schemas wie im Protokoll).

const FORM_STYLES = `
  :host {
    display: grid;
    gap: calc(var(--spacing) * 3);
  }
  .row {
    display: grid;
    gap: calc(var(--spacing) * 2);
    grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
    align-items: end;
  }
  .item {
    display: grid;
    gap: calc(var(--spacing) * 2);
    padding: calc(var(--spacing) * 3);
    border: var(--border-width) solid var(--border);
    border-radius: var(--control-radius);
    background: var(--background);
  }
  label {
    display: grid;
    gap: calc(var(--spacing) * 1);
    font-weight: 500;
  }
  label.checkbox {
    display: flex;
    align-items: center;
    gap: calc(var(--spacing) * 2);
    font-weight: 400;
  }
  textarea {
    min-block-size: 5rem;
    font-family: var(--font-mono, monospace);
  }
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: calc(var(--spacing) * 3);
  }
`;

/** Gemeinsame Eingaben der Formulare. */
@Directive()
abstract class PluginForm {
  readonly saving = input(false);
  readonly error = input<string | null>(null);
}

@Component({
  selector: "orca-usage-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        Obergrenze je Job in US-Dollar (leer = keine)
        <input type="text" inputmode="decimal" [value]="limit()" (input)="limit.set(text($event))" placeholder="z. B. 5" data-testid="usage-limit-input" />
      </label>
      <p class="hint">Gilt für Claude: Der Job endet, sobald seine Kosten die Grenze erreichen. Codex meldet keine Kosten; dort zählen nur Tokens.</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class UsagePluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["usage"]>();
  readonly saved = output<HarnessConfigInputs["usage"]>();
  protected readonly limit = signal("");
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config().maxCostUsdPerJob;
      untracked(() => {
        this.limit.set(value === null ? "" : String(value));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ maxCostUsdPerJob: numberOrNull(this.limit()) });
  }
}

@Component({
  selector: "orca-session-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label class="checkbox"><input type="checkbox" [checked]="onRetry()" (change)="onRetry.set(checked($event))" data-testid="session-retry" /> Neue Versuche setzen die Sitzung des fehlgeschlagenen Jobs fort</label>
      <label class="checkbox"><input type="checkbox" [checked]="onFollowUp()" (change)="onFollowUp.set(checked($event))" data-testid="session-follow-up" /> Folgeaufträge im Thread setzen die Sitzung des Vorgängers fort</label>
      <p class="hint">Nur Claude. Ist die Sitzung im Runner nicht mehr da (z. B. nach einem neuen Runner), startet der Job frisch.</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class SessionPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["session"]>();
  readonly saved = output<HarnessConfigInputs["session"]>();
  protected readonly onRetry = signal(true);
  protected readonly onFollowUp = signal(true);
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.onRetry.set(value.onRetry);
        this.onFollowUp.set(value.onFollowUp);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ onRetry: this.onRetry(), onFollowUp: this.onFollowUp() });
  }
}

@Component({
  selector: "orca-verify-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        Prüfbefehl (leer = nichts prüfen)
        <input type="text" [value]="command()" (input)="command.set(text($event))" placeholder="pnpm test" autocomplete="off" data-testid="verify-command" />
      </label>
      <div class="row">
        <label>
          Reparaturrunden (0 bis 3)
          <input type="number" min="0" max="3" [value]="rounds()" (input)="rounds.set(text($event))" data-testid="verify-rounds" />
        </label>
        <label>
          Zeitlimit in Sekunden
          <input type="number" min="30" max="3600" [value]="timeout()" (input)="timeout.set(text($event))" data-testid="verify-timeout" />
        </label>
      </div>
      <label class="checkbox"><input type="checkbox" [checked]="failIfRed()" (change)="failIfRed.set(checked($event))" data-testid="verify-fail" /> Job fehlschlagen lassen, wenn der Befehl rot bleibt (sonst wird veröffentlicht und die Warnung im Bericht vermerkt)</label>
      <p class="hint">Der Befehl läuft im Runner in jedem Repository, in dem der Job etwas geändert hat. Ist er rot, bekommt der Agent die Ausgabe und repariert, bevor der Pull Request entsteht.</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class VerifyPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["verify"]>();
  readonly saved = output<HarnessConfigInputs["verify"]>();
  protected readonly command = signal("");
  protected readonly rounds = signal("1");
  protected readonly timeout = signal("600");
  protected readonly failIfRed = signal(false);
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.command.set(value.command ?? "");
        this.rounds.set(String(value.maxRepairRounds));
        this.timeout.set(String(value.timeoutSec));
        this.failIfRed.set(value.failIfRed);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const command = this.command().trim();
    this.saved.emit({
      command: command === "" ? null : command,
      maxRepairRounds: numberOrNull(this.rounds()) ?? 0,
      timeoutSec: numberOrNull(this.timeout()) ?? 600,
      failIfRed: this.failIfRed(),
    });
  }
}

@Component({
  selector: "orca-sandbox-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <div class="row">
        <label>
          CPU-Kerne (leer = unbegrenzt)
          <input type="text" inputmode="decimal" [value]="cpus()" (input)="cpus.set(text($event))" placeholder="z. B. 2" data-testid="sandbox-cpus" />
        </label>
        <label>
          Arbeitsspeicher in MB
          <input type="text" inputmode="numeric" [value]="memory()" (input)="memory.set(text($event))" placeholder="z. B. 4096" data-testid="sandbox-memory" />
        </label>
        <label>
          Prozesse (höchstens)
          <input type="text" inputmode="numeric" [value]="pids()" (input)="pids.set(text($event))" placeholder="z. B. 512" data-testid="sandbox-pids" />
        </label>
      </div>
      <p class="hint">Gilt für den Runner-Container dieses Projekts; laufende Runner übernehmen neue Grenzen sofort (docker update). Das Netzwerk regelt das Plugin «Netzwerk».</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class SandboxPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["sandbox"]>();
  readonly saved = output<HarnessConfigInputs["sandbox"]>();
  protected readonly cpus = signal("");
  protected readonly memory = signal("");
  protected readonly pids = signal("");
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.cpus.set(value.cpus === null ? "" : String(value.cpus));
        this.memory.set(value.memoryMb === null ? "" : String(value.memoryMb));
        this.pids.set(value.pidsLimit === null ? "" : String(value.pidsLimit));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ cpus: numberOrNull(this.cpus()), memoryMb: numberOrNull(this.memory()), pidsLimit: numberOrNull(this.pids()) });
  }
}

@Component({
  selector: "orca-network-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        Zusätzlich erlaubte Hosts (einer pro Zeile)
        <textarea rows="5" [value]="hosts()" (input)="hosts.set(text($event))" placeholder="api.example.com&#10;*.cdn.example.org" data-testid="network-allow"></textarea>
      </label>
      <p class="hint">
        Hostname oder *.domain (jede Subdomain, nicht die Domain selbst), klein geschrieben, ohne https://, Port und Pfad; IP-Adressen sind nicht erlaubt. Höchstens {{ max }} Einträge.
      </p>
      <details>
        <summary>Eingebaute Liste ({{ defaults.length }} Hosts, immer erlaubt)</summary>
        <ul class="defaults" data-testid="network-defaults">
          @for (host of defaults; track host) {
            <li>
              <code>{{ host }}</code>
            </li>
          }
        </ul>
      </details>
      <p class="hint">
        Der Runner erreicht das Netz nur über einen Proxy des Hosts, und der lässt nur diese Hosts durch (und nur Port 80 und 443, nie IP-Adressen oder interne Adressen).
        WebFetch, der eingebaute Browser, npm, pip und curl erreichen deshalb nur erlaubte Hosts; die Websuche läuft serverseitig bei Anthropic und funktioniert weiter. Wird etwas blockiert, steht es am Ende der Jobausgabe.
        Git und gh laufen ausserhalb des Runners und sind nicht betroffen. Änderungen gelten ab dem nächsten Start des Runners. Ausgeschaltet ist das Netzwerk offen.
      </p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: [
    FORM_STYLES,
    `
      .defaults {
        columns: 2 14rem;
        margin: calc(var(--spacing) * 2) 0 0;
        padding-inline-start: calc(var(--spacing) * 5);
        font-size: var(--text-sm);
      }
    `,
  ],
})
export class NetworkPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["network"]>();
  readonly saved = output<HarnessConfigInputs["network"]>();
  protected readonly hosts = signal("");
  protected readonly text = textOf;
  protected readonly defaults = NETWORK_DEFAULT_ALLOW;
  protected readonly max = NETWORK_ALLOW_MAX;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.hosts.set(value.allow.join("\n"));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ allow: linesOf(this.hosts()) });
  }
}

@Component({
  selector: "orca-memory-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        Notizen zum Projekt
        <textarea rows="10" [value]="body()" (input)="body.set(text($event))" placeholder="Konventionen, Entscheidungen, Befehle, Stolpersteine …" data-testid="memory-text"></textarea>
      </label>
      <p class="hint">{{ body().length }} von {{ max }} Zeichen. Jeder Job bekommt diesen Text im Prompt. Der Koordinator darf ihn mit dem Werkzeug memory_write fortschreiben; deine Änderungen hier gelten sofort.</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class MemoryPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["memory"]>();
  readonly saved = output<HarnessConfigInputs["memory"]>();
  protected readonly body = signal("");
  protected readonly max = MEMORY_MAX_CHARS;
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config().text;
      untracked(() => {
        this.body.set(value);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ text: this.body() });
  }
}

/** Eine Zeile im Formular der MCP-Server: Argumente und Umgebung als Text, eine Angabe je Zeile. */
interface McpRow {
  name: string;
  command: string;
  argsText: string;
  envText: string;
  enabled: boolean;
}

@Component({
  selector: "orca-mcp-servers-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      @for (row of rows(); track $index; let index = $index) {
        <div class="item" [attr.data-testid]="'mcp-row-' + index">
          <div class="row">
            <label>
              Name
              <input type="text" [value]="row.name" (input)="edit(index, 'name', text($event))" placeholder="sentry" autocomplete="off" data-testid="mcp-name" />
            </label>
            <label>
              Befehl
              <input type="text" [value]="row.command" (input)="edit(index, 'command', text($event))" placeholder="npx" autocomplete="off" data-testid="mcp-command" />
            </label>
          </div>
          <label>
            Argumente (eines je Zeile)
            <textarea rows="3" [value]="row.argsText" (input)="edit(index, 'argsText', text($event))" placeholder="-y&#10;@sentry/mcp-server" data-testid="mcp-args"></textarea>
          </label>
          <label>
            Umgebung (NAME=Wert je Zeile; <code>&#36;&#123;NAME&#125;</code> setzt eine Variable des Projekts ein)
            <textarea rows="2" [value]="row.envText" (input)="edit(index, 'envText', text($event))" placeholder="SENTRY_AUTH_TOKEN=&#36;&#123;SENTRY_TOKEN&#125;" data-testid="mcp-env"></textarea>
          </label>
          <div class="actions">
            <label class="checkbox"><input type="checkbox" [checked]="row.enabled" (change)="editEnabled(index, checked($event))" /> Eingeschaltet</label>
            <button type="button" class="btn btn-sm" (click)="remove(index)" data-testid="mcp-remove">Entfernen</button>
          </div>
        </div>
      }
      <div class="actions">
        <button type="button" class="btn btn-sm" (click)="add()" data-testid="mcp-add">MCP-Server hinzufügen</button>
      </div>
      <p class="hint">Stdio-Server, die im Runner starten (z. B. per npx). Geheimnisse legst du unter «Umgebung und Geheimnisse» an und verweist hier mit &#36;&#123;NAME&#125; darauf. Feste Werte in der Umgebung gelten als Geheimnis: Nach dem Speichern zeigt die Liste sie nicht mehr an (leer lassen behält den gespeicherten Wert).</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class McpServersPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["mcp-servers"]>();
  readonly saved = output<HarnessConfigInputs["mcp-servers"]>();
  protected readonly rows = signal<McpRow[]>([]);
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const servers = this.config().servers;
      untracked(() => {
        this.rows.set(
          servers.map((server) => ({
            name: server.name,
            command: server.command,
            argsText: server.args.join("\n"),
            envText: Object.entries(server.env)
              .map(([key, value]) => `${key}=${value}`)
              .join("\n"),
            enabled: server.enabled,
          })),
        );
      });
    });
  }

  protected add(): void {
    this.rows.update((rows) => [...rows, { name: "", command: "", argsText: "", envText: "", enabled: true }]);
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_row, position) => position !== index));
  }

  protected edit(index: number, field: "name" | "command" | "argsText" | "envText", value: string): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, [field]: value } : row)));
  }

  protected editEnabled(index: number, enabled: boolean): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, enabled } : row)));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const servers: CustomMcpServer[] = this.rows().map((row) => ({
      name: row.name.trim(),
      command: row.command.trim(),
      args: row.argsText.split("\n").filter((line) => line.trim() !== ""),
      env: Object.fromEntries(
        linesOf(row.envText).map((line) => {
          const at = line.indexOf("=");
          return at < 0 ? [line, ""] : [line.slice(0, at).trim(), line.slice(at + 1)];
        }),
      ),
      enabled: row.enabled,
    }));
    this.saved.emit({ servers });
  }
}

/** Eine Variable im Formular; `stored` heisst: Der Server hat dafür ein Geheimnis, das nie zurückkommt. */
interface EnvRow {
  name: string;
  value: string;
  secret: boolean;
  stored: boolean;
}

@Component({
  selector: "orca-environment-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      @for (row of rows(); track $index; let index = $index) {
        <div class="item" [attr.data-testid]="'env-row-' + index">
          <div class="row">
            <label>
              Name
              <input type="text" [value]="row.name" (input)="edit(index, 'name', text($event))" placeholder="STRIPE_TEST_KEY" autocomplete="off" data-testid="env-name" />
            </label>
            <label>
              Wert
              <input
                [type]="row.secret ? 'password' : 'text'"
                [value]="row.value"
                (input)="edit(index, 'value', text($event))"
                [placeholder]="row.secret && row.stored ? 'unverändert (gespeichert)' : ''"
                autocomplete="off"
                data-testid="env-value"
              />
            </label>
          </div>
          <div class="actions">
            <label class="checkbox"><input type="checkbox" [checked]="row.secret" (change)="editSecret(index, checked($event))" data-testid="env-secret" /> Geheimnis (wird nach dem Speichern nie wieder angezeigt)</label>
            <button type="button" class="btn btn-sm" (click)="remove(index)" data-testid="env-remove">Entfernen</button>
          </div>
        </div>
      }
      <div class="actions">
        <button type="button" class="btn btn-sm" (click)="add()" data-testid="env-add">Variable hinzufügen</button>
      </div>
      <p class="hint">Gilt für die CLI und den Prüfbefehl jedes Jobs im Runner. Geheime Werte werden in der Ausgabe der Jobs geschwärzt. Namen wie PATH, HOME, ORCA_*, CLAUDE_* oder ANTHROPIC_* sind reserviert.</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class EnvironmentPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["environment"]>();
  readonly saved = output<HarnessConfigInputs["environment"]>();
  protected readonly rows = signal<EnvRow[]>([]);
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const variables = this.config().variables;
      untracked(() => {
        this.rows.set(variables.map((variable) => ({ name: variable.name, value: variable.value, secret: variable.secret, stored: variable.secret })));
      });
    });
  }

  protected add(): void {
    this.rows.update((rows) => [...rows, { name: "", value: "", secret: true, stored: false }]);
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_row, position) => position !== index));
  }

  protected edit(index: number, field: "name" | "value", value: string): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, [field]: value } : row)));
  }

  protected editSecret(index: number, secret: boolean): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, secret } : row)));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const variables: EnvVariable[] = this.rows().map((row) => ({ name: row.name.trim(), value: row.value, secret: row.secret }));
    this.saved.emit({ variables });
  }
}

const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"] as const;

interface ScheduleRow {
  id: string;
  title: string;
  target: string;
  instruction: string;
  every: "hour" | "day" | "week";
  weekday: number;
  hour: string;
  minute: string;
  timezone: string;
  enabled: boolean;
}

function newId(): string {
  return `job-${Math.random().toString(36).slice(2, 8)}`;
}

@Component({
  selector: "orca-schedule-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      @for (row of rows(); track row.id; let index = $index) {
        <div class="item" [attr.data-testid]="'schedule-row-' + index">
          <div class="row">
            <label>
              Titel
              <input type="text" [value]="row.title" (input)="edit(index, 'title', text($event))" placeholder="Nächtlicher Testlauf" data-testid="schedule-title" />
            </label>
            <label>
              Ziel (Handle eines Agents oder Teams, ohne &#64;)
              <input type="text" [value]="row.target" (input)="edit(index, 'target', text($event))" placeholder="dev" autocomplete="off" data-testid="schedule-target" />
            </label>
          </div>
          <label>
            Auftrag
            <textarea rows="3" [value]="row.instruction" (input)="edit(index, 'instruction', text($event))" placeholder="Führe die Tests aus und melde, was rot ist." data-testid="schedule-instruction"></textarea>
          </label>
          <div class="row">
            <label>
              Wiederholung
              <select [value]="row.every" (change)="editEvery(index, text($event))" data-testid="schedule-every">
                <option value="hour" [selected]="row.every === 'hour'">stündlich</option>
                <option value="day" [selected]="row.every === 'day'">täglich</option>
                <option value="week" [selected]="row.every === 'week'">wöchentlich</option>
              </select>
            </label>
            @if (row.every === "week") {
              <label>
                Wochentag
                <select [value]="row.weekday" (change)="edit(index, 'weekday', text($event))" data-testid="schedule-weekday">
                  @for (name of weekdays; track name; let day = $index) {
                    <option [value]="day" [selected]="row.weekday === day">{{ name }}</option>
                  }
                </select>
              </label>
            }
            @if (row.every !== "hour") {
              <label>
                Stunde
                <input type="number" min="0" max="23" [value]="row.hour" (input)="edit(index, 'hour', text($event))" data-testid="schedule-hour" />
              </label>
            }
            <label>
              Minute
              <input type="number" min="0" max="59" [value]="row.minute" (input)="edit(index, 'minute', text($event))" data-testid="schedule-minute" />
            </label>
            <label>
              Zeitzone
              <input type="text" [value]="row.timezone" (input)="edit(index, 'timezone', text($event))" data-testid="schedule-timezone" />
            </label>
          </div>
          <div class="actions">
            <label class="checkbox"><input type="checkbox" [checked]="row.enabled" (change)="editEnabled(index, checked($event))" /> Eingeschaltet</label>
            <button type="button" class="btn btn-sm" (click)="remove(index)" data-testid="schedule-remove">Entfernen</button>
          </div>
        </div>
      }
      <div class="actions">
        <button type="button" class="btn btn-sm" (click)="add()" data-testid="schedule-add">Geplanten Job hinzufügen</button>
      </div>
      <p class="hint">hello-orca startet den Auftrag zur eingestellten Zeit, als hätte ihn jemand im Chat geschrieben. Ein neuer Eintrag startet zum nächsten Termin, nicht sofort.</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">Speichern</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class SchedulePluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["schedule"]>();
  readonly saved = output<HarnessConfigInputs["schedule"]>();
  protected readonly rows = signal<ScheduleRow[]>([]);
  protected readonly weekdays = WEEKDAYS;
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const entries = this.config().entries;
      untracked(() => {
        this.rows.set(entries.map(toRow));
      });
    });
  }

  protected add(): void {
    this.rows.update((rows) => [
      ...rows,
      { id: newId(), title: "", target: "", instruction: "", every: "day", weekday: 1, hour: "3", minute: "0", timezone: "Europe/Zurich", enabled: true },
    ]);
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_row, position) => position !== index));
  }

  protected edit(index: number, field: "title" | "target" | "instruction" | "hour" | "minute" | "timezone" | "weekday", value: string): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, [field]: field === "weekday" ? Number(value) : value } : row)));
  }

  protected editEvery(index: number, value: string): void {
    const every = value === "hour" || value === "week" ? value : "day";
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, every } : row)));
  }

  protected editEnabled(index: number, enabled: boolean): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, enabled } : row)));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const entries: ScheduleEntry[] = this.rows().map((row) => {
      const minute = numberOrNull(row.minute) ?? 0;
      const hour = numberOrNull(row.hour) ?? 0;
      const repeat: ScheduleEntry["repeat"] = row.every === "hour" ? { every: "hour", minute } : row.every === "day" ? { every: "day", hour, minute } : { every: "week", weekday: row.weekday, hour, minute };
      return { id: row.id, title: row.title.trim(), instruction: row.instruction.trim(), target: row.target.trim().replace(/^@/, ""), repeat, timezone: row.timezone.trim(), enabled: row.enabled };
    });
    this.saved.emit({ entries });
  }
}

function toRow(entry: ScheduleEntry): ScheduleRow {
  const { repeat } = entry;
  return {
    id: entry.id,
    title: entry.title,
    target: entry.target,
    instruction: entry.instruction,
    every: repeat.every,
    weekday: repeat.every === "week" ? repeat.weekday : 1,
    hour: repeat.every === "hour" ? "3" : String(repeat.hour),
    minute: String(repeat.minute),
    timezone: entry.timezone,
    enabled: entry.enabled,
  };
}

/** Alle Formulare, die der Editor einbindet. */
export const PLUGIN_FORMS = [UsagePluginForm, SessionPluginForm, VerifyPluginForm, SandboxPluginForm, NetworkPluginForm, MemoryPluginForm, McpServersPluginForm, EnvironmentPluginForm, SchedulePluginForm] as const;
