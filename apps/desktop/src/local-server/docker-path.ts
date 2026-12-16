import { posix } from "node:path";

/**
 * Folders where the common macOS Docker engines put the `docker` CLI. An app started from the Finder or the Dock
 * does not get the PATH of the login shell (only `/usr/bin:/bin:/usr/sbin:/sbin`), so `docker` would not be found
 * although it is installed.
 */
export function macDockerDirs(home: string): string[] {
  return [
    "/usr/local/bin", // Docker Desktop (symlinks), Homebrew on Intel
    "/opt/homebrew/bin", // Homebrew on Apple silicon (Colima, docker CLI)
    posix.join(home, ".docker", "bin"), // Docker Desktop without the system symlinks
    posix.join(home, ".orbstack", "bin"), // OrbStack
    posix.join(home, ".rd", "bin"), // Rancher Desktop
    "/Applications/Docker.app/Contents/Resources/bin", // Docker Desktop app bundle
    "/Applications/OrbStack.app/Contents/MacOS/xbin", // OrbStack app bundle
  ];
}

/**
 * The PATH for starting `docker`: on macOS the existing PATH plus the folders of the common Docker engines (existing
 * entries keep their order and come first, nothing appears twice). Other platforms keep the PATH unchanged.
 */
export function dockerSearchPath(currentPath: string | undefined, platform: NodeJS.Platform, home: string): string | undefined {
  if (platform !== "darwin") {
    return currentPath;
  }
  const entries = (currentPath ?? "").split(":").filter((entry) => entry !== "");
  for (const dir of [...macDockerDirs(home), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]) {
    if (!entries.includes(dir)) {
      entries.push(dir);
    }
  }
  return entries.join(":");
}
