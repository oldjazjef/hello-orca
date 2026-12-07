import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { ProjectFile, ProjectFileListResponse } from "@orca/protocol";
import { formatBytes, ProjectFilesSection } from "./project-files-section";
import { hostElement } from "../test-dom";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const FILES_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/files`;
const FILE_ID = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function file(path: string): ProjectFile {
  return {
    id: FILE_ID,
    projectId: PROJECT_ID,
    path,
    mimeType: "image/png",
    sizeBytes: 2048,
    sha256: "0".repeat(64),
    updatedBy: { kind: "agent", jobId: null, jobNumber: 7, name: "Agent art-director" },
    createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z",
  };
}

function listBody(files: ProjectFile[]): ProjectFileListResponse {
  return { files, usedBytes: 2048, quotaBytes: 1024 * 1024, fileMaxBytes: 4096 };
}

describe("ProjectFilesSection (Ablage)", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ProjectFilesSection>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ProjectFilesSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
  });

  afterEach(() => {
    http.verify();
  });

  function chooseFiles(files: File[]): void {
    const input = hostElement(fixture).querySelector<HTMLInputElement>("[data-testid=files-input]");
    if (input === null) {
      throw new Error("Dateiauswahl fehlt");
    }
    // jsdom kennt kein DataTransfer; die Komponente liest `files` nur mit Array.from.
    Object.defineProperty(input, "files", { value: files, configurable: true });
  }

  it("zeigt die Dateien mit Autor, Grösse und Download-Link", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([file("entwuerfe/logo.png")]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    const rows = element.querySelectorAll("[data-testid=files-row]");
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain("entwuerfe/logo.png");
    expect(rows[0]?.textContent).toContain("Agent art-director (#7)");
    expect(rows[0]?.textContent).toContain("2.0 KB");
    expect(rows[0]?.querySelector(".path a")?.getAttribute("href")).toBe(`${FILES_URL}/${FILE_ID}/content`);
  });

  it("lädt in einen Ordner hoch und lädt die Liste neu", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    expect(element.querySelector("[data-testid=files-empty]")).not.toBeNull();

    const folder = element.querySelector<HTMLInputElement>("[data-testid=files-folder-input]");
    if (folder !== null) {
      folder.value = "entwuerfe/";
    }
    chooseFiles([new File(["abc"], "skizze.png")]);
    element.querySelector<HTMLButtonElement>("[data-testid=files-upload]")?.click();

    const upload = http.expectOne((request) => request.url === `${FILES_URL}/content`);
    expect(upload.request.method).toBe("PUT");
    expect(upload.request.params.get("path")).toBe("entwuerfe/skizze.png");
    expect(upload.request.headers.get("x-orca-upload")).toBe("1");
    expect(upload.request.headers.get("content-type")).toBe("application/octet-stream");
    upload.flush(file("entwuerfe/skizze.png"));
    http.expectOne(FILES_URL).flush(listBody([file("entwuerfe/skizze.png")]));
    fixture.detectChanges();
    expect(element.querySelectorAll("[data-testid=files-row]").length).toBe(1);
  });

  it("prüft Pfad und Grösse vor dem Upload", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    chooseFiles([new File([new Uint8Array(5000)], "gross.bin")]);
    element.querySelector<HTMLButtonElement>("[data-testid=files-upload]")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-error]")?.textContent).toContain("zu gross");

    const folder = element.querySelector<HTMLInputElement>("[data-testid=files-folder-input]");
    if (folder !== null) {
      folder.value = "../oben";
    }
    chooseFiles([new File(["x"], "a.txt")]);
    element.querySelector<HTMLButtonElement>("[data-testid=files-upload]")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-error]")?.textContent).toContain("«..»");
  });

  it("löscht eine Datei", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([file("a.png")]));
    fixture.detectChanges();
    hostElement(fixture).querySelector<HTMLButtonElement>("[aria-label='Löschen: a.png']")?.click();
    const removal = http.expectOne(`${FILES_URL}/${FILE_ID}`);
    expect(removal.request.method).toBe("DELETE");
    removal.flush({ ok: true });
    http.expectOne(FILES_URL).flush(listBody([]));
  });

  it("formatiert Grössen", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
  });
});
