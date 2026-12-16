// Translation helper of the renderer pages (classic script, see orca-desktop.d.ts). The main process
// decides the language and hands out the messages through the preload bridge (`getMessages`).
// Static texts in the HTML are marked with `data-i18n`, `data-i18n-placeholder` or `data-i18n-aria-label`.
(() => {
  let messages: Record<string, string> = {};

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  function readMessages(value: unknown): { language: string; messages: Record<string, string> } | null {
    if (!isRecord(value) || typeof value["language"] !== "string" || !isRecord(value["messages"])) {
      return null;
    }
    const result: Record<string, string> = {};
    for (const [key, text] of Object.entries(value["messages"])) {
      if (typeof text === "string") {
        result[key] = text;
      }
    }
    return { language: value["language"], messages: result };
  }

  function translate(key: string, params?: Readonly<Record<string, string | number>>): string {
    const template = messages[key] ?? key;
    if (params === undefined) {
      return template;
    }
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
      const value = params[name];
      return value === undefined ? match : String(value);
    });
  }

  /** Text in `backticks` becomes <code>; everything else stays plain text. */
  function setRichText(element: HTMLElement, text: string): void {
    const parts = text.split("`");
    const nodes: (string | HTMLElement)[] = parts.map((part, index) => {
      if (index % 2 === 0) {
        return part;
      }
      const code = document.createElement("code");
      code.textContent = part;
      return code;
    });
    element.replaceChildren(...nodes);
  }

  function apply(): void {
    for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-i18n]"))) {
      setRichText(element, translate(element.dataset["i18n"] ?? ""));
    }
    for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-i18n-placeholder]"))) {
      element.setAttribute("placeholder", translate(element.dataset["i18nPlaceholder"] ?? ""));
    }
    for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-i18n-aria-label]"))) {
      element.setAttribute("aria-label", translate(element.dataset["i18nAriaLabel"] ?? ""));
    }
  }

  async function init(): Promise<void> {
    const loaded = readMessages(await window.orcaDesktop.getMessages());
    if (loaded !== null) {
      messages = loaded.messages;
      document.documentElement.lang = loaded.language;
    }
    apply();
  }

  window.orcaI18n = { init, t: translate };
})();
