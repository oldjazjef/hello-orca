import { clampWidth, loadWidth, saveWidth } from "./panel-width";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => { data.clear(); },
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}

describe("panel-width", () => {
  it("keeps the width between minimum and maximum", () => {
    expect(clampWidth(100, { min: 280, max: 800 })).toBe(280);
    expect(clampWidth(900, { min: 280, max: 800 })).toBe(800);
    expect(clampWidth(400.4, { min: 280, max: 800 })).toBe(400);
    expect(clampWidth(Number.NaN, { min: 280, max: 800 })).toBe(280);
    expect(clampWidth(500, { min: 280, max: 200 })).toBe(280);
  });

  it("saves, reads and clears the width", () => {
    const storage = memoryStorage();
    expect(loadWidth("job", storage)).toBeNull();
    saveWidth("job", 512.6, storage);
    expect(loadWidth("job", storage)).toBe(513);
    saveWidth("job", null, storage);
    expect(loadWidth("job", storage)).toBeNull();
  });

  it("ignoriert unbrauchbare gespeicherte Werte", () => {
    const storage = memoryStorage();
    storage.setItem("hello-orca.panel-width.job", "abc");
    expect(loadWidth("job", storage)).toBeNull();
  });
});
