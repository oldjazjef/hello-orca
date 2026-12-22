import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { ProjectFile, ProjectFileListResponse, ProjectFileReference } from "@orca/protocol";
import { archiveName, FILES_CHUNK, formatBytes, ProjectFilesSection } from "./project-files-section";
import { hostElement } from "../test-dom";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const FILES_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/files`;
const FILE_ID = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function file(path: string, id = FILE_ID): ProjectFile {
  return {
    id,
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

/** A valid UUID that differs per number. */
function uuid(n: number): string {
  return `8a1b2c3d-4e5f-4a6b-8c7d-${n.toString(16).padStart(12, "0")}`;
}

function listBody(files: ProjectFile[], references: ProjectFileReference[] = []): ProjectFileListResponse {
  return { files, references, usedBytes: 2048, quotaBytes: 1024 * 1024, fileMaxBytes: 4096 };
}

describe("ProjectFilesSection (files)", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ProjectFilesSection>;

  beforeEach(() => {
    localStorage.removeItem("orca.files.layout");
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
      throw new Error("File input is missing");
    }
    // jsdom has no DataTransfer; the component reads `files` only with Array.from.
    Object.defineProperty(input, "files", { value: files, configurable: true });
  }

  it("shows the files with author, size and download link in the flat view", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([file("drafts/logo.png")]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    element.querySelector<HTMLButtonElement>("[data-testid=files-layout-flat]")?.click();
    fixture.detectChanges();
    expect(localStorage.getItem("orca.files.layout")).toBe("flat");
    const rows = element.querySelectorAll("[data-testid=files-row]");
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain("drafts/logo.png");
    expect(rows[0]?.textContent).toContain("Agent art-director (#7)");
    expect(rows[0]?.textContent).toContain("2.0 KB");
    expect(rows[0]?.querySelector(".path a")?.getAttribute("href")).toBe(`${FILES_URL}/${FILE_ID}/content`);
  });

  it("opens folders one level at a time and uploads into the open folder", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(
      listBody([file("board/2026-12-16/a.png", uuid(1)), file("board/2026-12-16/b.png", uuid(2)), file("board/c.png", uuid(3)), file("notes.md", uuid(4))]),
    );
    fixture.detectChanges();
    const element = hostElement(fixture);
    expect(element.querySelectorAll("[data-testid=files-folder-row]").length).toBe(1);
    expect(element.querySelectorAll("[data-testid=files-row]").length).toBe(1);
    expect(element.querySelector("[data-testid=files-folder-row]")?.textContent).toContain("3 files");

    element.querySelector<HTMLButtonElement>("[aria-label='Open folder board']")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-crumbs]")?.textContent).toContain("board");
    expect(element.querySelectorAll("[data-testid=files-folder-row]").length).toBe(1);
    expect(element.querySelector("[data-testid=files-row]")?.textContent).toContain("c.png");
    expect(element.querySelector<HTMLInputElement>("[data-testid=files-folder-input]")?.value).toBe("board");

    element.querySelector<HTMLButtonElement>("[data-testid=files-up] button")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-up]")).toBeNull();
  });

  it("selects rows, selects all and downloads files and folders as a ZIP", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([file("board/a.png", uuid(1)), file("board/b/c.png", uuid(2)), file("notes.md", uuid(3))]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    expect(element.querySelector("[data-testid=files-selection-bar]")).toBeNull();

    const boxes = element.querySelectorAll<HTMLInputElement>("[data-testid=files-select-row]");
    expect(boxes.length).toBe(2);
    boxes[0]?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-selected-count]")?.textContent).toContain("1 selected");
    expect(element.querySelector<HTMLInputElement>("[data-testid=files-select-all]")?.indeterminate).toBe(true);

    element.querySelector<HTMLInputElement>("[data-testid=files-select-all]")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-selected-count]")?.textContent).toContain("2 selected");

    element.querySelector<HTMLButtonElement>("[data-testid=files-download-selection]")?.click();
    const archive = http.expectOne(`${FILES_URL}/archive`);
    expect(archive.request.method).toBe("POST");
    expect(archive.request.body).toEqual({ fileIds: [uuid(3)], folders: ["board"] });
    archive.flush(new Blob(["zip"]), { status: 200, statusText: "OK" });

    element.querySelector<HTMLButtonElement>("[data-testid=files-clear-selection]")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-selection-bar]")).toBeNull();
  });

  describe("renaming and moving", () => {
    function load(files: ProjectFile[], references: ProjectFileReference[] = []): HTMLElement {
      fixture.detectChanges();
      http.expectOne(FILES_URL).flush(listBody(files, references));
      fixture.detectChanges();
      return hostElement(fixture);
    }

    function submitWith(element: HTMLElement, value: string): void {
      const input = element.querySelector<HTMLInputElement>("[data-testid=move-input]");
      if (input === null) {
        throw new Error("The dialog is not open");
      }
      input.value = value;
      input.dispatchEvent(new Event("input"));
      element.querySelector<HTMLButtonElement>("[data-testid=move-submit]")?.click();
      fixture.detectChanges();
    }

    it("marks files and folders that references use", () => {
      const element = load(
        [file("art/deep/a.png", uuid(1)), file("art/b.png", uuid(2)), file("logo.png", uuid(3)), file("notes.md", uuid(4))],
        [
          { fileId: uuid(1), slug: "mira", name: "Mira" },
          { fileId: uuid(2), slug: "style", name: "Style" },
          { fileId: uuid(3), slug: "mira", name: "Mira" },
        ],
      );
      expect(element.querySelector("[data-testid=files-folder-row] [data-testid=files-reference]")?.textContent).toBe("2 references");
      const rows = element.querySelectorAll("[data-testid=files-row]");
      expect(rows[0]?.querySelector("[data-testid=files-reference]")?.textContent).toBe("Reference: Mira");
      expect(rows[1]?.querySelector("[data-testid=files-reference]")).toBeNull();
    });

    it("renames a file in its folder, names the updated references and reloads", () => {
      const element = load([file("logo.png", uuid(1)), file("notes.md", uuid(2))], [{ fileId: uuid(1), slug: "mira", name: "Mira" }]);
      element.querySelector<HTMLButtonElement>("[data-testid=files-rename]")?.click();
      fixture.detectChanges();
      expect(element.querySelector<HTMLInputElement>("[data-testid=move-input]")?.value).toBe("logo.png");
      expect(element.querySelector("[data-testid=move-references]")?.textContent).toContain("Used by: Mira");

      submitWith(element, "notes.md");
      expect(element.querySelector("[data-testid=move-error]")?.textContent).toBe("“notes.md” already exists.");
      submitWith(element, "a/b.png");
      expect(element.querySelector("[data-testid=move-error]")?.textContent).toContain("must not contain “/”");

      submitWith(element, "brand.png");
      const request = http.expectOne(`${FILES_URL}/move`);
      expect(request.request.body).toEqual({ items: [{ kind: "file", fileId: uuid(1), to: "brand.png" }] });
      request.flush({ movedFiles: 1, updatedReferences: [{ slug: "mira", name: "Mira" }] });
      http.expectOne(FILES_URL).flush(listBody([file("brand.png", uuid(1)), file("notes.md", uuid(2))]));
      fixture.detectChanges();
      expect(element.querySelector("[data-testid=move-dialog]")).toBeNull();
      expect(element.querySelector("[data-testid=files-notice]")?.textContent).toBe("Moved: 1 file. Paths updated in: Mira.");
    });

    it("moves a selection of files and folders into a chosen folder, never into itself", () => {
      const element = load([file("art/a.png", uuid(1)), file("art/deep/b.png", uuid(2)), file("final/c.png", uuid(3)), file("notes.md", uuid(4))]);
      const boxes = element.querySelectorAll<HTMLInputElement>("[data-testid=files-select-row]");
      boxes[0]?.click();
      boxes[2]?.click();
      fixture.detectChanges();
      element.querySelector<HTMLButtonElement>("[data-testid=files-move-selection]")?.click();
      fixture.detectChanges();
      const folders = element.querySelectorAll<HTMLButtonElement>("[data-testid=move-folders] button");
      expect(Array.from(folders).map((button) => button.textContent)).toEqual(["All files", "final"]);
      submitWith(element, "art/deep");
      expect(element.querySelector("[data-testid=move-error]")?.textContent).toContain("cannot be moved into itself");

      folders[1]?.click();
      element.querySelector<HTMLButtonElement>("[data-testid=move-submit]")?.click();
      const request = http.expectOne(`${FILES_URL}/move`);
      expect(request.request.body).toEqual({
        items: [
          { kind: "folder", from: "art", to: "final/art" },
          { kind: "file", fileId: uuid(4), to: "final/notes.md" },
        ],
      });
      request.flush({ message: "gone" }, { status: 500, statusText: "Error" });
      fixture.detectChanges();
      expect(element.querySelector("[data-testid=move-error]")).not.toBeNull();
    });
  });

  it("names the archive after a single folder", () => {
    expect(archiveName(["board/refs"], "")).toBe("refs.zip");
    expect(archiveName(["a", "b"], "")).toBe("hello-orca-files.zip");
    expect(archiveName([], "")).toBe("hello-orca-files.zip");
  });

  it("renders more rows when the table is scrolled to its end", () => {
    fixture.detectChanges();
    const many = Array.from({ length: FILES_CHUNK + 5 }, (_, index) => file(`f${String(index).padStart(3, "0")}.txt`, uuid(index + 10)));
    http.expectOne(FILES_URL).flush(listBody(many));
    fixture.detectChanges();
    const element = hostElement(fixture);
    expect(element.querySelectorAll("[data-testid=files-row]").length).toBe(FILES_CHUNK);
    const scroller = element.querySelector<HTMLElement>("[data-testid=files-scroller]");
    if (scroller === null) {
      throw new Error("Scroller is missing");
    }
    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
    scroller.scrollTop = 600;
    scroller.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();
    expect(element.querySelectorAll("[data-testid=files-row]").length).toBe(FILES_CHUNK + 5);
    expect(element.querySelector("[data-testid=files-more]")).toBeNull();
  });

  it("uploads into a folder and reloads the list", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    expect(element.querySelector("[data-testid=files-empty]")).not.toBeNull();

    const folder = element.querySelector<HTMLInputElement>("[data-testid=files-folder-input]");
    if (folder !== null) {
      folder.value = "drafts/";
    }
    chooseFiles([new File(["abc"], "sketch.png")]);
    element.querySelector<HTMLButtonElement>("[data-testid=files-upload]")?.click();

    const upload = http.expectOne((request) => request.url === `${FILES_URL}/content`);
    expect(upload.request.method).toBe("PUT");
    expect(upload.request.params.get("path")).toBe("drafts/sketch.png");
    expect(upload.request.headers.get("x-orca-upload")).toBe("1");
    expect(upload.request.headers.get("content-type")).toBe("application/octet-stream");
    upload.flush(file("drafts/sketch.png"));
    http.expectOne(FILES_URL).flush(listBody([file("drafts/sketch.png")]));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-folder-row]")?.textContent).toContain("drafts");
  });

  it("checks path and size before the upload", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([]));
    fixture.detectChanges();
    const element = hostElement(fixture);
    chooseFiles([new File([new Uint8Array(5000)], "large.bin")]);
    element.querySelector<HTMLButtonElement>("[data-testid=files-upload]")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-error]")?.textContent).toContain("too large");

    const folder = element.querySelector<HTMLInputElement>("[data-testid=files-folder-input]");
    if (folder !== null) {
      folder.value = "../up";
    }
    chooseFiles([new File(["x"], "a.txt")]);
    element.querySelector<HTMLButtonElement>("[data-testid=files-upload]")?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-error]")?.textContent).toContain("..");
  });

  it("deletes a file", () => {
    fixture.detectChanges();
    http.expectOne(FILES_URL).flush(listBody([file("a.png")]));
    fixture.detectChanges();
    hostElement(fixture).querySelector<HTMLButtonElement>("[aria-label='Delete: a.png']")?.click();
    const removal = http.expectOne(`${FILES_URL}/${FILE_ID}`);
    expect(removal.request.method).toBe("DELETE");
    removal.flush({ ok: true });
    http.expectOne(FILES_URL).flush(listBody([]));
  });

  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
  });
});
