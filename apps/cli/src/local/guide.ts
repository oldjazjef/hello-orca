/** Instructions for an agent that coordinates a team with this CLI (`hello-orca guide`, `hello-orca skill`). */
export const GUIDE = `# Coordinating a model team with hello-orca

You are the coordinator. \`hello-orca\` runs other agents (Claude Code, Codex) on this machine for you.
Add \`--json\` to any command for machine-readable output.

## Start
- \`hello-orca team\` shows the members, their model and access. \`hello-orca init\` creates the team if there is none.

## Delegate
- \`hello-orca delegate <member> "<task>" --title "<short>" --background\` prints the task number.
  The member sees only your task text: state goal, files, constraints and how to check the result.
- \`--after 1,2\` builds on earlier tasks: their results and commits are passed on. Use it for reviews and fixes.
- Anything longer than one plain line: write it to a file and use \`--file task.md\` (also for \`plan\` and \`reply\`).
  On Windows, arguments are otherwise silently cut at the first line break and quotes get lost.
- Run independent tasks in parallel; tasks that edit the same files must be chained with \`--after\`.

## Follow
- \`hello-orca wait 1 2 --timeout 540\` blocks until they finish (exit 0 all done, 1 one failed, 3 still running: call again).
  With \`--json\`, decide by each task's \`status\`: some Windows shims (Volta) replace every error code with 126.
- \`hello-orca result 1\`, \`hello-orca logs 1\`, \`hello-orca status\`, \`hello-orca cancel 1\`.
- \`hello-orca reply 1 "<feedback>" --background\` continues the same session in the same worktree.

## Take over changes
- Tasks that may edit work on branch \`hello-orca/task-<n>\`; nothing reaches your branch by itself.
- Check with \`hello-orca diff <n>\`, then \`hello-orca merge <n>\`. A task built with \`--after\` contains its predecessors.
- \`hello-orca clean\` removes the worktrees of finished tasks.

## Or let the planner split a goal
- \`hello-orca plan "<goal>" --out plan.json\`, check the file, then \`hello-orca run plan.json --background\`.

## With a hello-orca server
- \`hello-orca server help\` lists the same steps against a running server (teams, jobs, plans, merge).
`;

export const SKILL = `---
name: hello-orca
description: Delegate work to a team of Claude and Codex agents with the hello-orca CLI. Use when a task should be split, run in parallel, or reviewed by another model.
---

${GUIDE}`;
