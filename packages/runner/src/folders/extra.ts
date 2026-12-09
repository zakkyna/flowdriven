import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isInside, resolveDeep } from "../claude/paths.ts";

export const EXTRA_REF = /^~\/[^/]+(?:\/[^/]+)*$/;
export const FOLDER_REASON = {
  form: "A granted folder is written ~/ or /Volumes/<drive>/ and a folder name, with no hidden or parent parts.",
  driveRoot: "Grant a folder inside the drive, not the whole drive.",
  notConnected: "This drive is not connected.",
  outsideDrive: "This folder resolves outside the drive.",
  backup: "FlowDriven does not grant Time Machine backup folders.",
  outsideHome: "This folder is not inside your home folder.",
  wide: "This folder holds your whole home folder; grant a smaller one.",
  hidden: "This folder is a hidden folder or inside one.",
  library: "FlowDriven does not grant folders inside ~/Library.",
  own: "This folder holds FlowDriven's own data, or is inside it.",
} as const;
export function isExtraRef(ref: string | undefined): boolean {
  // Control, format (zero-width, bidi) and separator characters and backslashes are refused.
  if (
    !ref ||
    !(EXTRA_REF.test(ref) || /^\/Volumes\/[^/]+\/[^/]+(?:\/[^/]+)*$/.test(ref)) ||
    /[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ref)
  )
    return false;
  const parts = ref.startsWith("~/") ? ref.slice(2).split("/") : ref.slice(9).split("/");
  return parts.length <= 16 && parts.every((part) => !part.startsWith("."));
}
export const fold = (path: string) => path.normalize("NFC").toLowerCase();
export function resolveExtraFolder(
  ref: string,
  o: { home: string; dataDir: string; volumes?: string },
): { ok: true; path: string; exists: boolean } | { ok: false; reason: string } {
  if (/^\/Volumes\/[^/.][^/]*$/.test(ref) && !/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ref))
    return { ok: false, reason: FOLDER_REASON.driveRoot };
  if (!isExtraRef(ref)) return { ok: false, reason: FOLDER_REASON.form };
  const home = resolveDeep(o.home);
  const drive = ref.startsWith("/Volumes/");
  const parts = drive ? ref.slice(9).split("/") : [];
  const volumes = drive ? resolveDeep(o.volumes ?? "/Volumes") : undefined;
  const root = volumes && join(volumes, parts[0] ?? "");
  if (drive && (!root || !existsSync(root))) return { ok: false, reason: FOLDER_REASON.notConnected };
  const path =
    drive && root
      ? resolveDeep(join(root, ...parts.slice(1)))
      : home && resolveDeep(join(home, ref.slice(2)));
  const dataDir = resolveDeep(o.dataDir);
  if (!home || !path || !dataDir) return { ok: false, reason: FOLDER_REASON.outsideHome };
  const h = fold(home),
    p = fold(path),
    d = fold(dataDir);
  if (drive && root) {
    if (!isInside(fold(root), p) || fold(root) === p)
      return { ok: false, reason: FOLDER_REASON.outsideDrive };
    const resolvedParts = relative(fold(root), p).split(sep);
    if (resolvedParts.some((part) => part.startsWith(".")))
      return { ok: false, reason: FOLDER_REASON.hidden };
    if (
      [...parts.slice(1).map(fold), ...resolvedParts].some(
        (part) => part === "backups.backupdb" || /\.(backup|inprogress|previous)$/.test(part),
      )
    )
      return { ok: false, reason: FOLDER_REASON.backup };
  } else if (!isInside(h, p)) return { ok: false, reason: FOLDER_REASON.outsideHome };
  if (isInside(p, h)) return { ok: false, reason: FOLDER_REASON.wide };
  if (
    isInside(h, p) &&
    relative(h, p)
      .split(sep)
      .some((part) => part.startsWith("."))
  )
    return { ok: false, reason: FOLDER_REASON.hidden };
  if (isInside(join(h, "library"), p)) return { ok: false, reason: FOLDER_REASON.library };
  if (isInside(d, p) || isInside(p, d)) return { ok: false, reason: FOLDER_REASON.own };
  return { ok: true, path, exists: existsSync(path) };
}
