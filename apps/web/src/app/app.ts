import { ChangeDetectionStrategy, Component } from "@angular/core";
import { RouterOutlet } from "@angular/router";

@Component({
  selector: "orca-root",
  imports: [RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="header"><strong>Orca</strong></header>
    <main class="content"><router-outlet /></main>
  `,
  styles: `
    .header {
      padding: 0.75rem 1.5rem;
      background: #0b3d5c;
      color: #fff;
      font-size: 1.25rem;
    }
    .content {
      max-width: 48rem;
      margin: 0 auto;
      padding: 1.5rem;
    }
  `,
})
export class App {}
