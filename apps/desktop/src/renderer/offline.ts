// Offline-Seite (klassisches Skript, siehe orca-desktop.d.ts).
(() => {
  function requireElement<T extends HTMLElement>(id: string, ctor: new () => T): T {
    const element = document.getElementById(id);
    if (!(element instanceof ctor)) {
      throw new Error(`Element #${id} fehlt.`);
    }
    return element;
  }

  const params = new URLSearchParams(window.location.search);
  requireElement("server-address", HTMLElement).textContent = params.get("url") ?? "";
  requireElement("error-detail", HTMLParagraphElement).textContent = params.get("error") ?? "";

  const api = window.orcaDesktop;
  requireElement("retry-button", HTMLButtonElement).addEventListener("click", () => {
    void api.retry();
  });
  requireElement("local-server-button", HTMLButtonElement).addEventListener("click", () => {
    void api.openLocalServer();
  });
  requireElement("server-change-button", HTMLButtonElement).addEventListener("click", () => {
    void api.openSettings();
  });
})();
