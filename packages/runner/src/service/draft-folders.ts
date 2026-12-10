import { FOLDER_REASON, resolveExtraFolder } from "../folders/extra.ts";

export function readFolderPlace(
  place: string,
  options: { home: string; dataDir: string; volumes?: string },
): { place: string } | { refused: keyof typeof FOLDER_REASON } {
  const value = place.replace(/^folder:/, "").replace(/\/$/, "");
  const relative = value.startsWith(`${options.home}/`)
    ? value.slice(options.home.length + 1)
    : value.startsWith("~/")
      ? value.slice(2)
      : !value.startsWith("/") && !value.startsWith("~")
        ? value
        : "";
  const ref = value.startsWith("/Volumes/") ? value : `~/${relative}`;
  const result = resolveExtraFolder(ref, options);
  if (result.ok) return { place: `folder:${ref}` };
  if (result.reason === FOLDER_REASON.form) {
    if (value.split("/").some((part) => part.startsWith("."))) return { refused: "hidden" };
    if (/^\/Volumes\/[^/]+$/.test(value)) return { refused: "driveRoot" };
    if (value === "~" || value === options.home || value === "") return { refused: "wide" };
    return { refused: "outsideHome" };
  }
  const refused = (Object.keys(FOLDER_REASON) as (keyof typeof FOLDER_REASON)[]).find(
    (key) => FOLDER_REASON[key] === result.reason,
  );
  return { refused: refused ?? "form" };
}
