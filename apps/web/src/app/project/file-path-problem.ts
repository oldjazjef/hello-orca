import { FILE_PATH_MAX_DEPTH, FILE_PATH_MAX_LENGTH, FILE_SEGMENT_MAX_LENGTH, filePathProblem } from "@orca/protocol";
import { t } from "../i18n/i18n";

// Control characters, backslash and slash are forbidden in a path segment (same rule as `filePathProblem`).
// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[\u0000-\u001f\u007f/\\]/;

/**
 * Path problem in the active language, or `undefined` if the path is valid. The rules come from `filePathProblem` in
 * `@orca/protocol` (English only); this maps them to translated texts.
 */
export function localizedPathProblem(path: string): string | undefined {
  if (filePathProblem(path) === undefined) {
    return undefined;
  }
  if (path === "") {
    return t("project.files.pathProblem.empty");
  }
  if (path.length > FILE_PATH_MAX_LENGTH) {
    return t("project.files.pathProblem.tooLong", { max: FILE_PATH_MAX_LENGTH });
  }
  const segments = path.split("/");
  if (segments.length > FILE_PATH_MAX_DEPTH) {
    return t("project.files.pathProblem.tooDeep", { max: FILE_PATH_MAX_DEPTH });
  }
  for (const segment of segments) {
    if (segment === "") {
      return t("project.files.pathProblem.slashes");
    }
    if (segment === "." || segment === "..") {
      return t("project.files.pathProblem.dots");
    }
    if (segment.trim() !== segment) {
      return t("project.files.pathProblem.spaces");
    }
    if (segment.length > FILE_SEGMENT_MAX_LENGTH) {
      return t("project.files.pathProblem.segmentTooLong", { max: FILE_SEGMENT_MAX_LENGTH });
    }
    if (FORBIDDEN_SEGMENT_CHARS.test(segment)) {
      return t("project.files.pathProblem.forbidden");
    }
  }
  return filePathProblem(path);
}
