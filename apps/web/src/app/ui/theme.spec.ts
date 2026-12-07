import { TestBed } from "@angular/core/testing";
import { THEME_STORAGE_KEY, ThemeService } from "./theme";

describe("ThemeService", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("startet mit «system» und hell, wenn nichts gespeichert ist", () => {
    const theme = TestBed.inject(ThemeService);
    expect(theme.mode()).toBe("system");
    expect(theme.dark()).toBe(false);
  });

  it("liest die gespeicherte Wahl und setzt die Klasse «dark»", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    const theme = TestBed.inject(ThemeService);
    expect(theme.dark()).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("ignoriert ungültige gespeicherte Werte", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "neon");
    expect(TestBed.inject(ThemeService).mode()).toBe("system");
  });

  it("speichert die Wahl und wechselt mit toggle()", () => {
    const theme = TestBed.inject(ThemeService);
    theme.toggle();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    theme.set("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
