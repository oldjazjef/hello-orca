import { avatarColourIndex, initials } from "./avatar";

describe("Avatar-Hilfen", () => {
  it("builds initials from at most two words", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("orca")).toBe("O");
    expect(initials("@coder")).toBe("C");
    expect(initials("Hans Peter Muster")).toBe("HM");
    expect(initials("")).toBe("");
  });

  it("always returns the same colour from 1 to 8 for the same name", () => {
    expect(avatarColourIndex("Ada")).toBe(avatarColourIndex("ada "));
    for (const name of ["Ada", "Ben", "Eme", "Lea", "Koordinator"]) {
      const index = avatarColourIndex(name);
      expect(index).toBeGreaterThanOrEqual(1);
      expect(index).toBeLessThanOrEqual(8);
    }
  });
});
