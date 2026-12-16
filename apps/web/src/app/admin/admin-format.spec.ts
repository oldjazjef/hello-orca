import { formatBytes, formatDuration, formatUptime } from "./admin-format";

describe("admin-format", () => {
  it("formats the uptime", () => {
    expect(formatUptime(42)).toBe("42 s");
    expect(formatUptime(185)).toBe("3 min");
    expect(formatUptime(3 * 3600 + 120)).toBe("3 h 2 min");
    expect(formatUptime(2 * 86_400 + 4 * 3600 + 60)).toBe("2 d 4 h 1 min");
  });

  it("formats durations and data sizes", () => {
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(12_000)).toBe("12 s");
    expect(formatDuration(185_000)).toBe("3 min 5 s");
    expect(formatBytes(null)).toBe("–");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(13 * 1024 * 1024)).toBe("13.0 MB");
  });
});
