import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ResizeHandle } from "./resize-handle";

@Component({
  imports: [ResizeHandle],
  template: `<orca-resize-handle
    [width]="400"
    [min]="280"
    [max]="800"
    (widthChange)="widths.push($event)"
    (commit)="commits = commits + 1"
    (resetWidth)="resets = resets + 1"
  />`,
})
class Host {
  readonly widths: number[] = [];
  commits = 0;
  resets = 0;
}

describe("ResizeHandle", () => {
  it("ändert die Breite mit den Pfeiltasten, speichert und setzt per Doppelklick zurück", async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const handle: unknown = fixture.debugElement.query((debug) => debug.name === "orca-resize-handle").nativeElement;
    expect(handle).toBeInstanceOf(HTMLElement);
    if (!(handle instanceof HTMLElement)) {
      return;
    }
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(fixture.componentInstance.widths).toEqual([416, 336]);
    expect(fixture.componentInstance.commits).toBe(2);
    expect(fixture.componentInstance.resets).toBe(1);
  });
});
