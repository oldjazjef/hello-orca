import { TestBed } from "@angular/core/testing";
import { NETWORK_DEFAULT_ALLOW, type HarnessConfigInputs } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { NetworkPluginForm } from "./plugin-forms";

function render(allow: string[]) {
  TestBed.configureTestingModule({});
  const fixture = TestBed.createComponent(NetworkPluginForm);
  fixture.componentRef.setInput("config", { allow });
  fixture.detectChanges();
  return fixture;
}

describe("Plugin «Netzwerk»: Formular", () => {
  it("zeigt die eigenen Hosts je Zeile und die eingebaute Liste schreibgeschützt", () => {
    const fixture = render(["api.example.com", "*.cdn.example.org"]);
    const element = hostElement(fixture);
    expect(element.querySelector<HTMLTextAreaElement>("[data-testid=network-allow]")?.value).toBe("api.example.com\n*.cdn.example.org");
    const defaults = Array.from(element.querySelectorAll<HTMLElement>("[data-testid=network-defaults] code"), (node) => node.textContent);
    expect(defaults).toEqual([...NETWORK_DEFAULT_ALLOW]);
    expect(element.querySelector("[data-testid=network-defaults] input, [data-testid=network-defaults] textarea")).toBeNull();
    expect(element.textContent).toContain("ab dem nächsten Start des Runners");
    expect(element.textContent).toContain("Websuche");
  });

  it("gibt beim Speichern die Zeilen als Liste aus, ohne leere Zeilen", () => {
    const fixture = render([]);
    const saved: HarnessConfigInputs["network"][] = [];
    fixture.componentInstance.saved.subscribe((value) => saved.push(value));
    const element = hostElement(fixture);
    const area = element.querySelector<HTMLTextAreaElement>("[data-testid=network-allow]");
    if (area === null) {
      throw new Error("Textfeld fehlt");
    }
    area.value = "  a.example.com \n\n*.b.example.org\n";
    area.dispatchEvent(new Event("input"));
    element.querySelector("form")?.dispatchEvent(new Event("submit"));
    expect(saved).toEqual([{ allow: ["a.example.com", "*.b.example.org"] }]);
  });
});
