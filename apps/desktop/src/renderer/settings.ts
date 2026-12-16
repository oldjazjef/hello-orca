// Settings page (classic script, see orca-desktop.d.ts).
void (async () => {
  await window.orcaI18n.init();
  const t = window.orcaI18n.t;

  interface ActionResult {
    ok: boolean;
    error: string | null;
    version: string | null;
  }

  interface ConfigPayload {
    serverUrl: string | null;
    defaultUrl: string;
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  function readActionResult(value: unknown): ActionResult | null {
    if (!isRecord(value) || typeof value["ok"] !== "boolean") {
      return null;
    }
    const error = value["error"];
    const version = value["version"];
    return {
      ok: value["ok"],
      error: typeof error === "string" ? error : null,
      version: typeof version === "string" ? version : null,
    };
  }

  function readConfig(value: unknown): ConfigPayload | null {
    if (!isRecord(value)) {
      return null;
    }
    const serverUrl = value["serverUrl"];
    const defaultUrl = value["defaultUrl"];
    if (typeof defaultUrl !== "string") {
      return null;
    }
    if (typeof serverUrl === "string") {
      return { serverUrl, defaultUrl };
    }
    return serverUrl === null ? { serverUrl: null, defaultUrl } : null;
  }

  function requireElement<T extends HTMLElement>(id: string, ctor: new () => T): T {
    const element = document.getElementById(id);
    if (!(element instanceof ctor)) {
      throw new Error(`Element #${id} is missing.`);
    }
    return element;
  }

  const input = requireElement("server-url", HTMLInputElement);
  const form = requireElement("settings-form", HTMLFormElement);
  const testButton = requireElement("test-button", HTMLButtonElement);
  const saveButton = requireElement("save-button", HTMLButtonElement);
  const status = requireElement("status", HTMLParagraphElement);
  const api = window.orcaDesktop;

  function setStatus(text: string, kind: "ok" | "error" | "neutral"): void {
    status.textContent = text;
    status.className = kind === "neutral" ? "status" : `status ${kind}`;
  }

  function setBusy(busy: boolean): void {
    testButton.disabled = busy;
    saveButton.disabled = busy;
  }

  function describeError(error: string | null): string {
    return error ?? t("errors.unknown");
  }

  async function runTest(): Promise<void> {
    setBusy(true);
    setStatus(t("settings.checking"), "neutral");
    try {
      const result = readActionResult(await api.testServer(input.value));
      if (result === null) {
        setStatus(t("errors.unexpectedResponse"), "error");
      } else if (result.ok) {
        setStatus(result.version === null ? t("settings.testOk") : t("settings.testOkVersion", { version: result.version }), "ok");
      } else {
        setStatus(describeError(result.error), "error");
      }
    } finally {
      setBusy(false);
    }
  }

  async function runSave(): Promise<void> {
    setBusy(true);
    setStatus(t("settings.saving"), "neutral");
    try {
      const result = readActionResult(await api.saveServerUrl(input.value));
      if (result === null) {
        setStatus(t("errors.unexpectedResponse"), "error");
        setBusy(false);
      } else if (!result.ok) {
        setStatus(describeError(result.error), "error");
        setBusy(false);
      }
      // On success the app loads the server and this page is replaced.
    } catch {
      setStatus(t("settings.saveFailed"), "error");
      setBusy(false);
    }
  }

  requireElement("local-server-link", HTMLAnchorElement).addEventListener("click", (event) => {
    event.preventDefault();
    void api.openLocalServer();
  });

  testButton.addEventListener("click", () => {
    void runTest();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void runSave();
  });

  void api.getConfig().then((value: unknown) => {
    const config = readConfig(value);
    if (config === null) {
      setStatus(t("settings.configUnreadable"), "error");
      return;
    }
    input.value = config.serverUrl ?? "";
    input.placeholder = config.defaultUrl;
    input.focus();
  });
})();
