#!/usr/bin/env node
// Stands in for `claude` and `codex`: same output formats, behaviour scripted by words in the prompt.
import { appendFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const name = basename(process.argv[1]);
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("fake");
  process.exit(0);
}
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
appendFileSync(process.env.FAKE_CALLS, `${JSON.stringify({ name, args, prompt, cwd: process.cwd(), depth: process.env.HELLO_ORCA_DEPTH })}\n`);

// Only plain file names: a later prompt quotes the earlier task's title.
const write = /WRITE ([\w.]+)/.exec(prompt);
if (write) writeFileSync(write[1], `${prompt.length}\n`);
if (prompt.includes("SLEEP")) writeFileSync(`${process.env.FAKE_CALLS}.sleeper`, String(process.pid));
if (prompt.includes("SLEEP")) await new Promise((resolve) => setTimeout(resolve, 60_000));

const plan = JSON.stringify({
  goal: "two files",
  members: [{ name: "writer", cli: "claude", access: "edit", role: "Writes docs." }],
  tasks: [
    { id: "b", member: "reviewer", title: "Review", task: "Review it", dependsOn: ["a"] },
    { id: "a", member: "writer", title: "Write", task: "WRITE planned.txt" },
  ],
});
const answer = prompt.includes("Split this goal") ? `Here is the plan:\n\`\`\`json\n${plan}\n\`\`\`` : `${name} done`;
const out = (event) => console.log(JSON.stringify(event));
const failed = prompt.includes("FAIL");
if (name === "claude") {
  out({ type: "system", subtype: "init", session_id: "session-claude" });
  out({ type: "result", subtype: "success", is_error: failed, result: failed ? "boom" : answer });
} else {
  out({ type: "thread.started", thread_id: "session-codex" });
  if (failed) out({ type: "turn.failed", error: { message: "boom" } });
  else out({ type: "item.completed", item: { type: "agent_message", text: answer } });
}
