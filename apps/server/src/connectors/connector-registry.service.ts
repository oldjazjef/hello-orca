import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { builtinManifests } from "@orca/connectors";
import { type ApproveConnectorRequest, type ConnectorInfo, type ConnectorManifest, ConnectorManifest as ConnectorManifestSchema, type ConnectorPackage } from "@orca/protocol";
import { asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { type KnowledgeConnectorRow, knowledgeConnectors } from "../db/schema.js";

const NPM_REGISTRY = "https://registry.npmjs.org";
const NpmVersion = z.object({ dist: z.object({ integrity: z.string().optional() }) });

/**
 * The connectors that can be used: the ones that ship with hello-orca (their manifests live in the code and are written to the
 * database lazily) and external ones that an instance admin approved with the exact spec, version and integrity hash. A revoked
 * connector is not available any more; its sources stay but their runs fail with a clear message.
 */
@Injectable()
export class ConnectorRegistryService {
  private readonly logger = new Logger("ConnectorRegistry");
  /** Used to look up the integrity of an npm package; replaceable for tests. */
  fetchImpl: typeof fetch = fetch;

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Writes the built-in manifests (the code is authoritative); never touches approved external connectors. */
  async ensureBuiltins(): Promise<void> {
    for (const manifest of builtinManifests()) {
      await this.db
        .insert(knowledgeConnectors)
        .values({ id: manifest.id, origin: "builtin", version: manifest.version, manifest })
        .onConflictDoUpdate({ target: knowledgeConnectors.id, set: { manifest, version: manifest.version, updatedAt: new Date() }, setWhere: eq(knowledgeConnectors.origin, "builtin") });
    }
  }

  private info(row: KnowledgeConnectorRow): ConnectorInfo {
    return {
      manifest: row.manifest,
      origin: row.origin,
      spec: row.spec,
      version: row.version,
      integrity: row.integrity,
      approvedByName: row.approvedByName,
      approvedAt: row.approvedAt === null ? null : toIso(row.approvedAt),
    };
  }

  /** All usable connectors, built-in ones first. */
  async list(): Promise<ConnectorInfo[]> {
    await this.ensureBuiltins();
    const rows = await this.db.select().from(knowledgeConnectors).where(isNull(knowledgeConnectors.revokedAt)).orderBy(sql`${knowledgeConnectors.origin} <> 'builtin'`, asc(knowledgeConnectors.id));
    const order = new Map(builtinManifests().map((manifest, index) => [manifest.id, index]));
    return rows.map((row) => this.info(row)).sort((a, b) => (order.get(a.manifest.id) ?? 999) - (order.get(b.manifest.id) ?? 999) || a.manifest.id.localeCompare(b.manifest.id));
  }

  /** The row of a usable connector; `undefined` if it is unknown or revoked. */
  async find(id: string): Promise<KnowledgeConnectorRow | undefined> {
    await this.ensureBuiltins();
    const [row] = await this.db.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, id)).limit(1);
    return row?.revokedAt !== null ? undefined : row;
  }

  /** How the host gets the code of a connector. */
  packageOf(row: Pick<KnowledgeConnectorRow, "origin" | "spec" | "version" | "integrity">): ConnectorPackage {
    if (row.origin === "builtin" || row.spec === null || row.integrity === null) {
      return { origin: "builtin" };
    }
    return { origin: row.origin, spec: row.spec, version: row.version, integrity: row.integrity };
  }

  /** Approves an external connector (instance admins). Built-in IDs cannot be taken over; an approved one is replaced by a new approval. */
  async approve(admin: { readonly id: string; readonly name: string }, request: ApproveConnectorRequest): Promise<ConnectorInfo> {
    const manifest: ConnectorManifest = request.manifest;
    if (builtinManifests().some((builtin) => builtin.id === manifest.id)) {
      throw new ConflictException(`"${manifest.id}" is the ID of a connector that ships with hello-orca.`);
    }
    if (request.origin === "npm" && manifest.version !== request.version) {
      throw new BadRequestException("The manifest's version must equal the approved npm version.");
    }
    const integrity = request.integrity ?? (request.origin === "npm" ? await this.npmIntegrity(request.spec, request.version) : undefined);
    if (integrity === undefined) {
      throw new BadRequestException("The integrity hash is required.");
    }
    await this.ensureBuiltins();
    const values = { origin: request.origin, spec: request.spec, version: request.version, integrity, manifest, approvedByUserId: admin.id, approvedByName: admin.name, approvedAt: new Date(), revokedAt: null, updatedAt: new Date() };
    const [row] = await this.db
      .insert(knowledgeConnectors)
      .values({ id: manifest.id, ...values })
      .onConflictDoUpdate({ target: knowledgeConnectors.id, set: values, setWhere: sql`${knowledgeConnectors.origin} <> 'builtin'` })
      .returning();
    if (row === undefined) {
      throw new ConflictException(`"${manifest.id}" is the ID of a connector that ships with hello-orca.`);
    }
    this.logger.warn(`Connector ${manifest.id} (${request.origin} ${request.spec}@${request.version}) approved by ${admin.name}.`);
    return this.info(row);
  }

  /** Revokes an approved external connector. */
  async revoke(id: string): Promise<void> {
    const [row] = await this.db.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, id)).limit(1);
    if (row?.revokedAt !== null) {
      throw new NotFoundException("Connector not found.");
    }
    if (row.origin === "builtin") {
      throw new BadRequestException("Connectors that ship with hello-orca cannot be revoked.");
    }
    await this.db.update(knowledgeConnectors).set({ revokedAt: new Date(), updatedAt: new Date() }).where(eq(knowledgeConnectors.id, id));
    this.logger.warn(`Connector ${id} revoked.`);
  }

  /** `dist.integrity` of an exact npm version from the registry (the admin may also give it). */
  private async npmIntegrity(spec: string, version: string): Promise<string> {
    const response = await this.fetchImpl(`${NPM_REGISTRY}/${spec.replace("/", "%2f")}/${encodeURIComponent(version)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    if (!response?.ok) {
      throw new BadRequestException(`The npm registry has no ${spec}@${version} (or cannot be reached). Give the integrity hash yourself.`);
    }
    const parsed = NpmVersion.safeParse(await response.json().catch(() => undefined));
    const integrity = parsed.success ? parsed.data.dist.integrity : undefined;
    if (integrity === undefined || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
      throw new BadRequestException("The registry did not return a sha512 integrity hash. Give the integrity hash yourself.");
    }
    return integrity;
  }

  /** Validates a manifest from the outside (used by tests and the approve controller). */
  static parseManifest(value: unknown): ConnectorManifest {
    return ConnectorManifestSchema.parse(value);
  }
}
