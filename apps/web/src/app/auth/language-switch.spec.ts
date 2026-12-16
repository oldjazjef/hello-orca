import { provideHttpClient } from "@angular/common/http";
import { provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { LOCALE_STORAGE_KEY, setLocale } from "../i18n/i18n";
import { LoginPage } from "../login/login-page";
import { hostElement } from "../test-dom";
import { localizeMessage } from "./zod-validator";

describe("language on the auth pages", () => {
  afterEach(() => {
    setLocale("en");
    localStorage.removeItem(LOCALE_STORAGE_KEY);
  });

  it("switches the sign-in page between English and German", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const fixture = TestBed.createComponent(LoginPage);
    fixture.detectChanges();
    const host = hostElement(fixture);
    expect(host.querySelector("h1")?.textContent).toBe("Sign in");
    const buttons = Array.from<HTMLButtonElement>(host.querySelectorAll("[data-testid=language-switch] button"));
    buttons.find((button) => button.textContent.trim() === "Deutsch")?.click();
    fixture.detectChanges();
    expect(host.querySelector("h1")?.textContent).toBe("Anmelden");
  });
});

describe("localizeMessage", () => {
  afterEach(() => {
    setLocale("en");
  });

  it("keeps English as it is and translates protocol messages into German", () => {
    expect(localizeMessage("Please enter a valid email address.")).toBe("Please enter a valid email address.");
    setLocale("de");
    expect(localizeMessage("Please enter a valid email address.")).toBe("Bitte eine gültige E-Mail-Adresse eingeben.");
    expect(localizeMessage("The password must be at least 10 characters long.")).toBe("Das Passwort muss mindestens 10 Zeichen lang sein.");
    expect(localizeMessage("The handle \"coder\" is used more than once.")).toBe("Der Handle «coder» wird mehrfach verwendet.");
    expect(localizeMessage("Something unknown.")).toBe("Something unknown.");
  });
});
