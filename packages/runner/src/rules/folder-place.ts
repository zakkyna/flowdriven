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
