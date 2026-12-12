import type { ConsentPins } from "../storage.ts";

type Place = { kind: string; value: string; label?: string };
type FolderPins = ConsentPins["folders"];

export function pinnedPlace<T extends Place>(place: T, pins: FolderPins): T {
  const pin = place.kind === "folder" ? pins[place.value] : undefined;
  return pin ? { ...place, value: pin.path } : place;
}

export function unpinnedPlace<T extends Place>(place: T, pins: FolderPins): T {
  const id =
    place.kind === "folder" ? Object.keys(pins).find((key) => pins[key]?.path === place.value) : undefined;
  return id ? { ...place, value: id } : place;
}

export function displayFolderPlace<T extends Place>(
  place: T,
  requirements: readonly { id: string; type: string; ref?: string }[],
  pins: FolderPins,
): T {
  if (place.kind !== "folder") return place;
  const requirement = requirements.find((item) => item.type === "path" && item.id === place.value);
  if (!requirement) return place;
  const ref = requirement.ref;
  const value =
    ref?.startsWith("~/") || ref?.startsWith("/Volumes/") ? ref : (pins[place.value]?.path ?? ref);
  return value ? { ...place, value } : place;
}
