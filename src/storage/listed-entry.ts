import {z} from "zod";

const entrySchema = z.object({
  mediaType: z.string(),
  path: z.string(),
  size: z.number().int().nonnegative(),
});

// SQLite returns JSON text. Postgres returns the decoded object.
export const listedEntrySchema = z.union([
  z.string().transform((value) => entrySchema.parse(JSON.parse(value))),
  entrySchema,
]).nullish().transform((entry) => entry ?? undefined);

/**
 * Each list query can project the one exact entry via the manifest primary
 * key. Keep non-Review reads free of this lookup and never join a catalog
 * row to another artifact, project, or Postgres installation.
 */
export function listedEntrySql(
  include: boolean | undefined,
  table: "artifacts" | "versions",
  dialect: "postgres" | "sqlite" = "sqlite",
): string {
  if (!include) return "";
  const postgres = dialect === "postgres";
  const json = postgres ? "json_build_object" : "json_object";
  const entry = `${json}('path', e.path, 'mediaType', e.media_type, 'size', e.size)`;
  if (table === "versions") {
    return `, (SELECT ${entry} FROM manifest_entries e
      WHERE e.version_id = versions.id AND e.path = versions.entry_path
        ${postgres ? "AND e.installation_id = versions.installation_id" : ""}
    ) AS entry`;
  }
  return `, (SELECT ${entry} FROM versions v
    JOIN manifest_entries e ON e.version_id = v.id AND e.path = v.entry_path
      ${postgres ? "AND e.installation_id = v.installation_id" : ""}
    WHERE v.id = artifacts.current_version_id AND v.artifact_id = artifacts.id
      AND v.project_id = artifacts.project_id
      ${postgres ? "AND v.installation_id = artifacts.installation_id" : ""}
  ) AS entry`;
}
