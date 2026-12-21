import type { ConnectorId, ConnectorManifest } from "@orca/protocol";
import { confluenceConnector } from "./connectors/confluence.js";
import { googleDriveConnector } from "./connectors/google-drive.js";
import { jiraConnector } from "./connectors/jira.js";
import { mcpConnector } from "./connectors/mcp.js";
import { notionConnector } from "./connectors/notion.js";
import { obsidianConnector } from "./connectors/obsidian.js";
import { sharepointConnector } from "./connectors/sharepoint.js";
import { websiteConnector } from "./connectors/website.js";
import type { Connector } from "./types.js";

/** The connectors that ship with hello-orca, in the order they were built (Confluence and Jira first). */
export const BUILTIN_CONNECTORS: readonly Connector[] = [confluenceConnector, jiraConnector, websiteConnector, obsidianConnector, mcpConnector, sharepointConnector, notionConnector, googleDriveConnector];

export function builtinConnector(id: ConnectorId): Connector | undefined {
  return BUILTIN_CONNECTORS.find((connector) => connector.manifest.id === id);
}

export function builtinManifests(): ConnectorManifest[] {
  return BUILTIN_CONNECTORS.map((connector) => connector.manifest);
}
