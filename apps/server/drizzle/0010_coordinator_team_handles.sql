-- Datenschritt (kein Schemawechsel): Das Koordinator-Team bekommt das Handle `koordination`, wenn es mit dem Handle
-- seines Koordinator-Agents zusammenfällt (`koordinator`, siehe 0009). Sonst erscheint `@koordinator` im Composer
-- zweimal. Ist `koordination` im Projekt (Team, Agent) oder unter den Mitgliedern des Workspace schon vergeben,
-- hängt die Migration ein Kürzel der Team-ID an.
UPDATE "project_teams" AS "t"
SET "handle" = CASE
  WHEN EXISTS (SELECT 1 FROM "project_teams" "x" WHERE "x"."project_id" = "t"."project_id" AND "x"."handle" = 'koordination')
    OR EXISTS (SELECT 1 FROM "project_agents" "y" WHERE "y"."project_id" = "t"."project_id" AND "y"."handle" = 'koordination')
    OR EXISTS (
      SELECT 1
      FROM "projects" "p"
      JOIN "workspace_members" "wm" ON "wm"."workspace_id" = "p"."workspace_id"
      JOIN "users" "u" ON "u"."id" = "wm"."user_id"
      WHERE "p"."id" = "t"."project_id" AND "u"."handle" = 'koordination'
    )
  THEN 'koordination-' || substr(md5("t"."id"::text), 1, 6)
  ELSE 'koordination'
END
FROM "project_agents" AS "a"
WHERE "a"."team_id" = "t"."id"
  AND "a"."coordinator"
  AND "t"."handle" = "a"."handle";
