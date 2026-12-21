import type { ChatQuestion } from "@orca/protocol";
import { isSettledQuestionCopy } from "./question-card";

function question(overrides: Partial<ChatQuestion> = {}): ChatQuestion {
  return {
    id: "abababab-abab-4bab-8bab-abababababab",
    status: "pending",
    answerMessageId: null,
    options: [],
    recommended: null,
    choice: null,
    answerText: null,
    answeredBy: null,
    threadId: null,
    mirror: true,
    review: null,
    ...overrides,
  };
}

describe("isSettledQuestionCopy", () => {
  it("keeps an open question's copy in the main chat", () => {
    expect(isSettledQuestionCopy({ question: question() })).toBe(false);
  });

  it("hides the main-chat copy once the question is answered or closed", () => {
    expect(isSettledQuestionCopy({ question: question({ status: "answered" }) })).toBe(true);
    expect(isSettledQuestionCopy({ question: question({ status: "closed" }) })).toBe(true);
  });

  it("never hides the question in its thread or ordinary messages", () => {
    expect(isSettledQuestionCopy({ question: question({ status: "answered", mirror: false }) })).toBe(false);
    expect(isSettledQuestionCopy({ question: null })).toBe(false);
  });
});
