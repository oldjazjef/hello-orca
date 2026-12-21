# Model providers

Agents normally run on the Claude Code or Codex login of the host that runs them (subscription). Model providers let
them run on an API key or on your own endpoint instead (FR-PROV-01..03). Manage them under **Workspace → Model
providers** (owners and admins); choose one per agent in the team editor and for the coordinator in the project
settings.

| Kind | Runs with | What hello-orca sets |
| --- | --- | --- |
| Anthropic API | Claude Code | `ANTHROPIC_API_KEY` |
| Anthropic-compatible endpoint (Ollama, LM Studio, vLLM, OpenRouter, LiteLLM …) | Claude Code | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (key or a placeholder), all model aliases → the agent's model |
| OpenAI API | Codex | own `model_providers.orca` entry for `https://api.openai.com/v1`, key in `ORCA_PROVIDER_API_KEY` |
| OpenAI-compatible endpoint | Codex | own `model_providers.orca` entry with `wire_api = "responses"`; web search off |

Notes:

- Codex only speaks the OpenAI **Responses** API (Chat Completions was removed in 2026). Ollama, LM Studio, vLLM and
  OpenRouter offer it under `/v1`.
- Many local servers speak the Anthropic Messages API too, so the simplest way to run a local model is often the
  Anthropic-compatible kind with Claude Code, e.g. `http://host.docker.internal:11434` for Ollama.
- Local addresses (`localhost`, IP addresses, `host.docker.internal`) are only reachable when the project's **Network**
  plugin is off: the egress proxy blocks internal addresses. Public provider hosts are allowed automatically from the
  runner's next start.
- Keys are encrypted with the same key as the harness secrets (`ORCA_SECRET_KEY` or `secret.key` in the data folder),
  sent only in `assignJob` to the host that runs the job, and redacted from the job output.
- Jobs on a provider do not wait for the host's login and ignore the host subscription's usage limits; a rejected key
  or a provider limit makes the job fail with the CLI's message.
- Deleting a provider puts its agents back on the host login.

## Embeddings for semantic search

The optional [semantic search of the knowledge base](knowledge.md#semantic-search) uses the `/embeddings` endpoint of an
**OpenAI** or **OpenAI-compatible** provider, chosen per instance by an instance admin. For Ollama, add an
OpenAI-compatible provider with `http://<host>:11434/v1` and use an embedding model such as `nomic-embed-text`.
