// "Local server" page (classic script, see orca-desktop.d.ts). All answers of the
// main process are validated here; the main process validates the requests with Zod.
void (async () => {
  await window.orcaI18n.init();
  const t = window.orcaI18n.t;

  type Phase = "stopped" | "starting" | "running" | "degraded";

  interface Config {
    host: string;
    tlsMode: string;
    version: string;
    httpPort: number;
    httpsPort: number;
  }

  interface ServiceInfo {
    service: string;
    state: string;
    health: string | null;
    ok: boolean;
  }

  type Response =
    | { kind: "error"; error: string; hint: string | null }
    | { kind: "done"; message: string }
    | { kind: "docker"; version: string }
    | { kind: "file"; path: string | null }
    | { kind: "image-loaded"; message: string; version: string }
    | { kind: "logs"; text: string }
    | { kind: "status"; installed: boolean; phase: Phase; url: string | null; setupToken: string | null; services: ServiceInfo[] }
    | {
        kind: "overview";
        installed: boolean;
        config: Config | null;
        defaults: Config;
        url: string | null;
        autostart: boolean;
        serverDir: string;
      };

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  function readConfig(value: unknown): Config | null {
    if (!isRecord(value)) {
      return null;
    }
    const { host, tlsMode, version, httpPort, httpsPort } = value;
    if (
      typeof host === "string" &&
      typeof tlsMode === "string" &&
      typeof version === "string" &&
      typeof httpPort === "number" &&
      typeof httpsPort === "number"
    ) {
      return { host, tlsMode, version, httpPort, httpsPort };
    }
    return null;
  }

  function readService(value: unknown): ServiceInfo | null {
    if (!isRecord(value)) {
      return null;
    }
    const { service, state, health, ok } = value;
    if (typeof service === "string" && typeof state === "string" && typeof ok === "boolean") {
      return { service, state, health: typeof health === "string" ? health : null, ok };
    }
    return null;
  }

  function readPhase(value: unknown): Phase | null {
    return value === "stopped" || value === "starting" || value === "running" || value === "degraded" ? value : null;
  }

  function readResponse(value: unknown): Response | null {
    if (!isRecord(value)) {
      return null;
    }
    switch (value["kind"]) {
      case "error": {
        const { error, hint } = value;
        return typeof error === "string" ? { kind: "error", error, hint: typeof hint === "string" ? hint : null } : null;
      }
      case "done":
        return typeof value["message"] === "string" ? { kind: "done", message: value["message"] } : null;
      case "docker":
        return typeof value["version"] === "string" ? { kind: "docker", version: value["version"] } : null;
      case "file": {
        const path = value["path"];
        return path === null || typeof path === "string" ? { kind: "file", path } : null;
      }
      case "image-loaded": {
        const { message, version } = value;
        return typeof message === "string" && typeof version === "string" ? { kind: "image-loaded", message, version } : null;
      }
      case "logs":
        return typeof value["text"] === "string" ? { kind: "logs", text: value["text"] } : null;
      case "status": {
        const { installed, url, services } = value;
        const phase = readPhase(value["phase"]);
        if (typeof installed !== "boolean" || phase === null || !Array.isArray(services)) {
          return null;
        }
        const infos: ServiceInfo[] = [];
        for (const entry of services) {
          const info = readService(entry);
          if (info === null) {
            return null;
          }
          infos.push(info);
        }
        const { setupToken } = value;
        return { kind: "status", installed, phase, url: typeof url === "string" ? url : null, setupToken: typeof setupToken === "string" ? setupToken : null, services: infos };
      }
      case "overview": {
        const { installed, autostart, serverDir, url } = value;
        const defaults = readConfig(value["defaults"]);
        if (typeof installed !== "boolean" || typeof autostart !== "boolean" || typeof serverDir !== "string" || defaults === null) {
          return null;
        }
        return {
          kind: "overview",
          installed,
          config: readConfig(value["config"]),
          defaults,
          url: typeof url === "string" ? url : null,
          autostart,
          serverDir,
        };
      }
      default:
        return null;
    }
  }

  function requireElement<T extends HTMLElement>(id: string, ctor: new () => T): T {
    const element = document.getElementById(id);
    if (!(element instanceof ctor)) {
      throw new Error(`Element #${id} is missing.`);
    }
    return element;
  }

  const api = window.orcaDesktop;
  const dockerStatus = requireElement("docker-status", HTMLParagraphElement);
  const phaseText = requireElement("phase", HTMLParagraphElement);
  const servicesList = requireElement("services", HTMLUListElement);
  const serverDir = requireElement("server-dir", HTMLElement);
  const setupCodeRow = requireElement("setup-code-row", HTMLElement);
  const setupCode = requireElement("setup-code", HTMLElement);
  const message = requireElement("message", HTMLParagraphElement);
  const hint = requireElement("hint", HTMLParagraphElement);
  const output = requireElement("output", HTMLPreElement);
  const logs = requireElement("logs", HTMLPreElement);
  const logsLive = requireElement("logs-live", HTMLInputElement);
  const hostInput = requireElement("host", HTMLInputElement);
  const tlsSelect = requireElement("tls-mode", HTMLSelectElement);
  const versionInput = requireElement("version", HTMLInputElement);
  const httpPortInput = requireElement("http-port", HTMLInputElement);
  const httpsPortInput = requireElement("https-port", HTMLInputElement);
  const autostart = requireElement("autostart", HTMLInputElement);
  const installButton = requireElement("install-button", HTMLButtonElement);
  const startButton = requireElement("start-button", HTMLButtonElement);
  const stopButton = requireElement("stop-button", HTMLButtonElement);
  const updateButton = requireElement("update-button", HTMLButtonElement);
  const connectButton = requireElement("connect-button", HTMLButtonElement);
  const uninstallButton = requireElement("uninstall-button", HTMLButtonElement);
  const purgeButton = requireElement("purge-button", HTMLButtonElement);
  const imageFileInput = requireElement("image-file", HTMLInputElement);
  const imagePickButton = requireElement("image-pick-button", HTMLButtonElement);
  const imageLoadButton = requireElement("image-load-button", HTMLButtonElement);
  const logsButton = requireElement("logs-button", HTMLButtonElement);
  const dockerCheckButton = requireElement("docker-check-button", HTMLButtonElement);

  const PHASE_TEXT: Record<Phase, string> = {
    stopped: t("local.phaseStopped"),
    starting: t("local.phaseStarting"),
    running: t("local.phaseRunning"),
    degraded: t("local.phaseDegraded"),
  };

  let installed = false;
  let running = false;
  let busy = false;
  let dockerOk = false;
  let logsTimer: number | null = null;

  async function request(body: Record<string, unknown>): Promise<Response> {
    try {
      const response = readResponse(await api.localServer(body));
      return response ?? { kind: "error", error: t("errors.unexpectedResponse"), hint: null };
    } catch {
      return { kind: "error", error: t("errors.requestFailed"), hint: null };
    }
  }

  function setMessage(text: string, kind: "ok" | "error" | "neutral", hintText: string | null = null): void {
    message.textContent = text;
    message.className = kind === "neutral" ? "status" : `status ${kind}`;
    hint.textContent = hintText ?? "";
  }

  function updateControls(): void {
    installButton.textContent = installed ? t("local.saveSettings") : t("local.install");
    installButton.disabled = busy || !dockerOk;
    startButton.disabled = busy || !installed || !dockerOk;
    stopButton.disabled = busy || !installed || !dockerOk;
    updateButton.disabled = busy || !installed || !dockerOk;
    uninstallButton.disabled = busy || !installed || !dockerOk;
    purgeButton.disabled = busy || !installed || !dockerOk;
    connectButton.disabled = busy || !running;
    imagePickButton.disabled = busy;
    imageLoadButton.disabled = busy || !dockerOk || imageFileInput.value === "";
  }

  function fillConfig(config: Config): void {
    hostInput.value = config.host;
    tlsSelect.value = config.tlsMode;
    versionInput.value = config.version;
    httpPortInput.value = String(config.httpPort);
    httpsPortInput.value = String(config.httpsPort);
  }

  function readForm(): Record<string, unknown> {
    return {
      host: hostInput.value,
      tlsMode: tlsSelect.value,
      version: versionInput.value,
      httpPort: httpPortInput.value.trim() === "" ? null : Number(httpPortInput.value),
      httpsPort: httpsPortInput.value.trim() === "" ? null : Number(httpsPortInput.value),
    };
  }

  function renderStatus(response: Response): void {
    if (response.kind === "error") {
      phaseText.textContent = response.error;
      phaseText.className = "status error";
      running = false;
      updateControls();
      return;
    }
    if (response.kind !== "status") {
      return;
    }
    installed = response.installed;
    running = response.phase === "running";
    phaseText.textContent = installed ? PHASE_TEXT[response.phase] : t("local.notInstalled");
    phaseText.className = response.phase === "running" ? "status ok" : response.phase === "degraded" ? "status error" : "status";
    setupCodeRow.hidden = !installed || response.setupToken === null;
    setupCode.textContent = response.setupToken ?? "";
    servicesList.replaceChildren();
    for (const info of response.services) {
      const item = document.createElement("li");
      const health = info.health === null ? "" : `, ${info.health}`;
      const missing = info.state === "missing";
      item.textContent = `${info.service}: ${missing ? t("local.serviceMissing") : info.state}${health}`;
      item.className = info.ok ? "ok" : missing || info.state === "exited" ? "" : "bad";
      servicesList.append(item);
    }
    updateControls();
  }

  async function refreshStatus(): Promise<void> {
    renderStatus(await request({ action: "status" }));
  }

  async function refreshDocker(): Promise<void> {
    dockerStatus.textContent = t("local.dockerChecking");
    dockerStatus.className = "status";
    const response = await request({ action: "check-docker" });
    dockerOk = response.kind === "docker";
    if (response.kind === "docker") {
      dockerStatus.textContent = t("local.dockerOk", { version: response.version });
      dockerStatus.className = "status ok";
    } else if (response.kind === "error") {
      dockerStatus.textContent = response.error;
      dockerStatus.className = "status error";
    }
    updateControls();
  }

  async function refreshLogs(): Promise<void> {
    const response = await request({ action: "logs", lines: 200 });
    if (response.kind === "logs") {
      const atBottom = logs.scrollTop + logs.clientHeight >= logs.scrollHeight - 8;
      logs.textContent = response.text;
      if (atBottom) {
        logs.scrollTop = logs.scrollHeight;
      }
    } else if (response.kind === "error") {
      logs.textContent = response.error;
    }
  }

  async function refreshOverview(): Promise<void> {
    const response = await request({ action: "overview" });
    if (response.kind !== "overview") {
      setMessage(response.kind === "error" ? response.error : t("errors.unexpectedResponse"), "error");
      return;
    }
    installed = response.installed;
    serverDir.textContent = response.serverDir;
    autostart.checked = response.autostart;
    fillConfig(response.config ?? response.defaults);
    updateControls();
  }

  /** Runs a modifying operation, locks the buttons meanwhile and shows the result. */
  async function perform(body: Record<string, unknown>, working: string): Promise<boolean> {
    busy = true;
    updateControls();
    output.textContent = "";
    setMessage(working, "neutral");
    const response = await request(body);
    busy = false;
    let ok = false;
    if (response.kind === "done") {
      setMessage(response.message, "ok");
      ok = true;
    } else if (response.kind === "error") {
      setMessage(response.error, "error", response.hint);
    }
    await refreshOverview();
    await refreshStatus();
    return ok;
  }

  function appendOutput(line: string): void {
    output.textContent += `${line}\n`;
    output.scrollTop = output.scrollHeight;
  }

  api.onLocalServerOutput(appendOutput);

  requireElement("config-form", HTMLFormElement).addEventListener("submit", (event) => {
    event.preventDefault();
    const config = readForm();
    void (async () => {
      if (!installed) {
        await perform({ action: "install", config }, t("local.settingUp"));
      } else {
        await perform({ action: "save-config", config, apply: true }, t("local.saving"));
      }
      await request({ action: "set-autostart", enabled: autostart.checked });
    })();
  });

  autostart.addEventListener("change", () => {
    void request({ action: "set-autostart", enabled: autostart.checked }).then((response) => {
      if (response.kind === "done") {
        setMessage(response.message, "ok");
      } else if (response.kind === "error") {
        setMessage(response.error, "error");
      }
    });
  });

  startButton.addEventListener("click", () => {
    void perform({ action: "start" }, t("local.starting"));
  });
  stopButton.addEventListener("click", () => {
    void perform({ action: "stop" }, t("local.stopping"));
  });
  /** Opens the file dialog (main process); returns the path or `null`. */
  async function pickImage(): Promise<string | null> {
    const response = await request({ action: "pick-image" });
    if (response.kind === "file") {
      return response.path;
    }
    if (response.kind === "error") {
      setMessage(response.error, "error", response.hint);
    }
    return null;
  }

  updateButton.addEventListener("click", () => {
    void (async () => {
      const file = await pickImage();
      if (file === null) {
        return;
      }
      imageFileInput.value = file;
      await perform({ action: "update", file }, t("local.updating"));
    })();
  });
  uninstallButton.addEventListener("click", () => {
    void perform({ action: "uninstall", purge: false }, t("local.removing"));
  });
  purgeButton.addEventListener("click", () => {
    void perform({ action: "uninstall", purge: true }, t("local.purging"));
  });
  connectButton.addEventListener("click", () => {
    void perform({ action: "connect" }, t("local.connecting"));
  });

  imagePickButton.addEventListener("click", () => {
    void pickImage().then((file) => {
      if (file !== null) {
        imageFileInput.value = file;
        setMessage(t("local.imagePicked"), "neutral");
        updateControls();
      }
    });
  });
  imageLoadButton.addEventListener("click", () => {
    void (async () => {
      busy = true;
      updateControls();
      output.textContent = "";
      setMessage(t("local.imageLoading"), "neutral");
      const response = await request({ action: "load-image", file: imageFileInput.value });
      busy = false;
      if (response.kind === "image-loaded") {
        setMessage(response.message, "ok");
        if (!installed) {
          versionInput.value = response.version;
        }
      } else if (response.kind === "error") {
        setMessage(response.error, "error", response.hint);
      }
      updateControls();
    })();
  });

  dockerCheckButton.addEventListener("click", () => {
    void refreshDocker();
  });
  logsButton.addEventListener("click", () => {
    void refreshLogs();
  });
  logsLive.addEventListener("change", () => {
    if (logsTimer !== null) {
      window.clearInterval(logsTimer);
      logsTimer = null;
    }
    if (logsLive.checked) {
      void refreshLogs();
      logsTimer = window.setInterval(() => {
        void refreshLogs();
      }, 2000);
    }
  });
  requireElement("settings-button", HTMLButtonElement).addEventListener("click", () => {
    void api.openSettings();
  });
  requireElement("back-button", HTMLButtonElement).addEventListener("click", () => {
    void api.retry();
  });

  updateControls();
  void refreshOverview().then(refreshDocker).then(refreshStatus);
  window.setInterval(() => {
    if (!busy) {
      void refreshStatus();
    }
  }, 4000);
})();
