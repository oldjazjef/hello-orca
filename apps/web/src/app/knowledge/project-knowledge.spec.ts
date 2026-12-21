import { knowledgeViewOf } from "./project-knowledge";

describe("knowledgeViewOf", () => {
  it("knows the five sub-views and falls back to the list", () => {
    expect(knowledgeViewOf("graph")).toBe("graph");
    expect(knowledgeViewOf("coverage")).toBe("coverage");
    expect(knowledgeViewOf("review")).toBe("review");
    expect(knowledgeViewOf("sources")).toBe("sources");
    expect(knowledgeViewOf(null)).toBe("list");
    expect(knowledgeViewOf("nonsense")).toBe("list");
  });
});
