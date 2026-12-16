import { de, en, flattenMessages, formatLocale, locale, LOCALE_STORAGE_KEY, setLocale, t } from "./i18n";

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? "").sort();
}

describe("message catalogs", () => {
  const english = flattenMessages(en);
  const german = flattenMessages(de);

  it("have exactly the same keys in English and German", () => {
    expect([...german.keys()].sort()).toEqual([...english.keys()].sort());
  });

  it("have no empty messages", () => {
    for (const [key, text] of [...english, ...german]) expect(text.trim(), key).not.toBe("");
  });

  it("use the same placeholders in both languages", () => {
    for (const [key, text] of english) expect(placeholders(german.get(key) ?? ""), key).toEqual(placeholders(text));
  });
});

describe("t()", () => {
  afterEach(() => {
    setLocale("en");
    localStorage.removeItem(LOCALE_STORAGE_KEY);
  });

  it("follows the active language and remembers the choice", () => {
    setLocale("en");
    expect(t("common.save")).toBe("Save");
    setLocale("de");
    expect(locale()).toBe("de");
    expect(t("common.save")).toBe("Speichern");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("de");
    expect(document.documentElement.lang).toBe("de");
    expect(formatLocale()).toBe("de-CH");
  });

  it("fills in placeholders", () => {
    expect(t("shell.userMenu.signedInAs", { email: "a@example.com" })).toBe("Signed in as a@example.com");
  });
});
