import { isExtraRef, resolveExtraFolder } from "../folders/extra.ts";

export function readFolderPlace(
  place: string,
  options: { home: string; dataDir: string; volumes?: string },
): string | null {
  const value = place.replace(/^folder:/, "").replace(/\/$/, "");
  const relative = value.startsWith(`${options.home}/`)
    ? value.slice(options.home.length + 1)
    : value.startsWith("~/")
      ? value.slice(2)
      : !value.startsWith("/") && !value.startsWith("~")
        ? value
        : "";
  const ref = value.startsWith("/Volumes/") ? value : `~/${relative}`;
  return isExtraRef(ref) && resolveExtraFolder(ref, options).ok ? `folder:${ref}` : null;
}
