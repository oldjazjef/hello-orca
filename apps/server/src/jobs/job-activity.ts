import type { JobOutputChunk } from "@orca/protocol";

// What a job is currently working on: a short, readable line from the host's live output ("Reading README.md").
// The tool chunks come from the host as "<tool> <JSON input, possibly truncated>"; the input is therefore not
// parsed, but individual fields are read with a pattern. It all stays display only, nothing is executed.

/** Maximum length of the line; longer ones are shortened with "…". */
export const MAX_ACTIVITY_LENGTH = 120;

/** Reads a string field from (possibly truncated) JSON. */
function field(json: string, name: string): string | undefined {
  const match = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(json);
  const raw = match?.[1];
  if (raw === undefined || raw === "") {
    return undefined;
  }
  return raw.replace(/\\n/g, " ").replace(/\\(.)/g, "$1").trim();
}

/** Only the file name, so that the line stays short. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  return parts.at(-1) ?? path;
}

function shorten(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > MAX_ACTIVITY_LENGTH ? `${single.slice(0, MAX_ACTIVITY_LENGTH - 1)}…` : single;
}

/** Describes a tool call ("Read {"file_path":…}") as the start of an English sentence. */
export function toolActivity(text: string): string {
  const space = text.indexOf(" ");
  const name = space === -1 ? text : text.slice(0, space);
  const input = space === -1 ? "" : text.slice(space + 1);
  const path = field(input, "file_path") ?? field(input, "path") ?? field(input, "notebook_path");
  const orca = /^mcp__orca__(.+)$/.exec(name)?.[1];
  if (orca !== undefined) {
    switch (orca) {
      case "post_message":
        return "Writes a message";
      case "post_image":
        return "Shows an image";
      case "ask_human":
        return "Asks a question";
      case "request_review":
        return "Asks for a review of images";
      case "list_references":
        return "Lists the references";
      case "read_reference":
        return "Reads a reference";
      case "record_reference":
        return "Records a decision in a reference";
      case "read_messages":
        return "Reads the chat history";
      case "request_job": {
        const target = field(input, "target");
        return target === undefined ? "Assigns a task to a team" : `Assigns a task to @${target}`;
      }
      case "report_blocked":
        return "Reports that it is blocked";
      case "propose_plan":
        return "Writes the plan";
      case "retry_job": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Restarts a job" : `Restarts job #${job}`;
      }
      case "release_job": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Releases a waiting job" : `Releases job #${job}`;
      }
      case "close_job": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Closes a job" : `Closes job #${job}`;
      }
      case "close_plan": {
        const plan = /"plan"\s*:\s*(\d+)/.exec(input)?.[1];
        return plan === undefined ? "Closes a plan" : `Closes the plan of #${plan}`;
      }
      case "merge_change_set": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Merges a change set" : `Merges change set #${job}`;
      }
      case "continue_work": {
        const work = /"work"\s*:\s*(\d+)/.exec(input)?.[1];
        return work === undefined ? "Continues an earlier work" : `Continues the work of #${work}`;
      }
      case "knowledge_search":
        return "Searches the knowledge base";
      case "knowledge_get":
        return "Reads a knowledge entry";
      case "knowledge_related":
        return "Looks at related knowledge";
      case "knowledge_insights":
        return "Checks gaps and contradictions in the knowledge";
      case "knowledge_rules":
        return "Looks up the project's rules";
      case "knowledge_propose":
        return "Proposes a knowledge entry";
      case "knowledge_link":
        return "Links work to a knowledge entry";
      case "knowledge_documents":
        return "Lists documents of the knowledge sources";
      case "knowledge_document_read":
        return "Reads a document of a knowledge source";
      case "knowledge_flag":
        return "Flags outdated knowledge";
      case "memory_write":
        return "Maintains the project memory";
      case "save_schedule":
        return "Plans a recurring job";
      case "delete_schedule":
        return "Deletes a recurring job";
      case "list_files":
        return "Looks into Files";
      case "read_file":
        return path === undefined ? "Fetches a file from Files" : `Fetches ${baseName(path)} from Files`;
      case "write_file":
        return path === undefined ? "Puts a file into Files" : `Puts ${baseName(path)} into Files`;
      case "delete_file":
        return path === undefined ? "Deletes a file from Files" : `Deletes ${baseName(path)} from Files`;
      default:
        return `Uses ${orca}`;
    }
  }
  if (name.startsWith("mcp__browser__")) {
    return "Checks in the browser";
  }
  switch (name) {
    case "Read":
    case "NotebookRead":
      return path === undefined ? "Reads files" : `Reads ${baseName(path)}`;
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return path === undefined ? "Edits files" : `Edits ${baseName(path)}`;
    case "Write":
      return path === undefined ? "Writes a file" : `Writes ${baseName(path)}`;
    case "Grep": {
      const pattern = field(input, "pattern");
      return pattern === undefined ? "Searches the code" : `Searches "${pattern}"`;
    }
    case "Glob":
    case "LS":
      return "Looks at the files";
    case "Bash": {
      const description = field(input, "description");
      const command = field(input, "command");
      return description ?? (command === undefined ? "Runs a command" : `Runs: ${command}`);
    }
    case "WebSearch":
    case "WebFetch":
      return "Researches on the web";
    case "TodoWrite":
      return "Plans the next steps";
    case "Task":
    case "Agent":
      return "Works on a subtask";
    default:
      return `Uses ${name}`;
  }
}

/**
 * The activity after an output block: the last tool call, otherwise "Thinking" for text or "Starting" at the
 * start of the session. `undefined` if the block says nothing about the activity (e.g. only errors or the end of the run).
 */
export function activityOf(chunks: readonly JobOutputChunk[]): string | undefined {
  for (const chunk of [...chunks].reverse()) {
    switch (chunk.kind) {
      case "tool":
        return shorten(toolActivity(chunk.text.trim()));
      case "text":
        if (chunk.text.trim() !== "") {
          return "Thinks and formulates";
        }
        break;
      case "status":
        if (chunk.text === "Session started.") {
          return "Reads up";
        }
        break;
      case "error":
        break;
    }
  }
  return undefined;
}
