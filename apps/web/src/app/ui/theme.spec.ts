import { TestBed } from "@angular/core/testing";
import { THEME_STORAGE_KEY, ThemeService } from "./theme";

describe("ThemeService", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("starts with «system» and light when nothing is stored", () => {
    const theme = TestBed.inject(ThemeService);
    expect(theme.mode()).toBe("system");
    expect(theme.dark()).toBe(false);
  });

  it("reads the stored choice and sets the class «dark»", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    const theme = TestBed.inject(ThemeService);
    expect(theme.dark()).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("ignores invalid stored values", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "neon");
    expect(TestBed.inject(ThemeService).mode()).toBe("system");
  });

  it("stores the choice and switches with toggle()", () => {
    const theme = TestBed.inject(ThemeService);
    theme.toggle();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    theme.set("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
