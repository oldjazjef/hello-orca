import { avatarColourIndex, initials } from "./avatar";

describe("Avatar-Hilfen", () => {
  it("bildet Initialen aus höchstens zwei Wörtern", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("orca")).toBe("O");
    expect(initials("@coder")).toBe("C");
    expect(initials("Hans Peter Muster")).toBe("HM");
    expect(initials("")).toBe("");
  });

  it("gibt für denselben Namen immer dieselbe Farbe aus 1 bis 8", () => {
    expect(avatarColourIndex("Ada")).toBe(avatarColourIndex("ada "));
    for (const name of ["Ada", "Ben", "Eme", "Lea", "Koordinator"]) {
      const index = avatarColourIndex(name);
      expect(index).toBeGreaterThanOrEqual(1);
      expect(index).toBeLessThanOrEqual(8);
    }
  });
});
