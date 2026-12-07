import { formatBytes, formatDuration, formatUptime } from "./admin-format";

describe("admin-format", () => {
  it("formatiert die Laufzeit", () => {
    expect(formatUptime(42)).toBe("42 Sek.");
    expect(formatUptime(185)).toBe("3 Min.");
    expect(formatUptime(3 * 3600 + 120)).toBe("3 Std. 2 Min.");
    expect(formatUptime(2 * 86_400 + 4 * 3600 + 60)).toBe("2 Tg. 4 Std. 1 Min.");
  });

  it("formatiert Dauer und Datenmengen", () => {
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(12_000)).toBe("12 Sek.");
    expect(formatDuration(185_000)).toBe("3 Min. 5 Sek.");
    expect(formatBytes(null)).toBe("–");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(13 * 1024 * 1024)).toBe("13.0 MB");
  });
});
