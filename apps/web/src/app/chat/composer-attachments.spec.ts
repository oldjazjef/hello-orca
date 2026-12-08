import { fileKindLabel, formatSize, isPreviewImage, pastedFiles, roomFor, uploadNameOf } from "./composer-attachments";

describe("composer-attachments", () => {
  it("benennt eingefügte Bilder mit Zeitstempel, andere Dateien behalten ihren Namen", () => {
    const now = new Date(2026, 11, 8, 9, 5, 7);
    expect(uploadNameOf({ name: "image.png", type: "image/png" }, true, now)).toBe("eingefuegt-2026-12-08-090507.png");
    expect(uploadNameOf({ name: "image.jpeg", type: "image/jpeg" }, true, now)).toBe("eingefuegt-2026-12-08-090507.jpg");
    expect(uploadNameOf({ name: "skizze.png", type: "image/png" }, true, now)).toBe("skizze.png");
    expect(uploadNameOf({ name: "image.png", type: "image/png" }, false, now)).toBe("image.png");
  });

  it("nimmt aus der Zwischenablage nur Dateien ohne Text", () => {
    const file = new File(["x"], "a.png", { type: "image/png" });
    const list = [file];
    expect(pastedFiles({ files: list, types: ["Files"] })).toEqual([file]);
    expect(pastedFiles({ files: list, types: ["text/plain", "Files"] })).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });

  it("begrenzt, zeigt Grössen und Typen", () => {
    expect(roomFor(8, 5)).toBe(2);
    expect(roomFor(10, 1)).toBe(0);
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(2048)).toBe("2 KB");
    expect(formatSize(3.5 * 1024 * 1024)).toBe("3.5 MB");
    expect(isPreviewImage("image/png")).toBe(true);
    expect(isPreviewImage("image/svg+xml")).toBe(false);
    expect(fileKindLabel({ fileName: "bericht.pdf" })).toBe("PDF");
    expect(fileKindLabel({ fileName: "README" })).toBe("Datei");
  });
});
