import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { hostElement } from "../test-dom";
import { ImageGallery, ImageViewer, ImageViewerState, stepIndex, swipeStep } from "./image-viewer";

@Component({
  imports: [ImageGallery, ImageViewer],
  template: `
    <ol orcaImageGallery>
      <li><a href="/a.png" data-viewer-image="a.png" data-testid="first"><img alt="a" /></a></li>
      <li><a href="/doc.pdf">doc.pdf</a></li>
      <li><a href="/b.png" data-viewer-image="b.png" data-testid="second"><img alt="b" /></a></li>
      <li><a href="/c.png" data-viewer-image="c.png">c</a></li>
    </ol>
    <orca-image-viewer />
  `,
})
class Host {}

function query(root: HTMLElement, selector: string): HTMLElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) {
    throw new Error(`Missing ${selector}`);
  }
  return element;
}

describe("stepIndex", () => {
  it("steps and stops at the ends instead of wrapping", () => {
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(2, 1, 3)).toBe(2);
    expect(stepIndex(0, -1, 3)).toBe(0);
    expect(stepIndex(1, -10, 3)).toBe(0);
    expect(stepIndex(0, 1, 0)).toBe(0);
  });
});

describe("swipeStep", () => {
  it("turns a horizontal swipe into a step and ignores short or vertical moves", () => {
    expect(swipeStep(-120, 10)).toBe(1);
    expect(swipeStep(120, -10)).toBe(-1);
    expect(swipeStep(-20, 0)).toBe(0);
    expect(swipeStep(-80, 200)).toBe(0);
  });
});

describe("ImageViewer", () => {
  it("opens the clicked image of the gallery and browses with buttons and keys", async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = hostElement(fixture);

    query(root, "img[alt=b]").click();
    await fixture.whenStable();
    expect(query(root, "[data-testid=image-viewer-image]").getAttribute("src")).toBe("/b.png");
    expect(query(root, "[data-testid=image-viewer-counter]").textContent.trim()).toBe("2 / 3");

    query(root, "[data-testid=image-viewer-next]").click();
    await fixture.whenStable();
    expect(query(root, "[data-testid=image-viewer-image]").getAttribute("src")).toBe("/c.png");
    expect(query(root, "[data-testid=image-viewer-next]").hasAttribute("disabled")).toBe(true);

    query(root, "[data-testid=image-viewer]").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    query(root, "[data-testid=image-viewer]").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await fixture.whenStable();
    expect(query(root, "[data-testid=image-viewer-image]").getAttribute("src")).toBe("/a.png");

    query(root, "[data-testid=image-viewer]").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await fixture.whenStable();
    expect(root.querySelector("[data-testid=image-viewer]")).toBeNull();
  });

  it("leaves a click with a modifier key to the browser", async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = hostElement(fixture);
    const link = query(root, "[data-testid=first]");
    root.addEventListener("click", (event) => {
      event.preventDefault();
    });
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    await fixture.whenStable();
    expect(TestBed.inject(ImageViewerState).isOpen()).toBe(false);
  });
});
