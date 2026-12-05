import { ChangeDetectionStrategy, Component } from "@angular/core";
import { HealthStatus } from "../health/health-status";

@Component({
  selector: "orca-start-page",
  imports: [HealthStatus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Willkommen bei Orca</h1>
    <p>Zusammenarbeit von Menschen und KI-Agenten in gemeinsamen Projekten.</p>
    <h2>Systemstatus</h2>
    <orca-health-status />
  `,
})
export class StartPage {}
