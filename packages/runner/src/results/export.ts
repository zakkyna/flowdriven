export type TextPart = { text: string; outside?: boolean };

const secretPatterns = [/sk-[A-Za-z0-9-]{20,}/g, /ghp_[A-Za-z0-9]{20,}/g, /Bearer\s+[A-Za-z0-9._~+/-]{20,}/g];

function replaceSecretValues(text: string, secretValues: readonly string[]): string {
  let result = text;
  for (const value of secretValues) {
    if (value) result = result.replaceAll(value, "[hidden]");
  }
  return result;
}

export function maskText(text: string, secretValues: readonly string[] = []): string {
  return secretPatterns
    .reduce((value, pattern) => value.replace(pattern, "[hidden]"), replaceSecretValues(text, secretValues))
    .replace(/\brun-[0-9a-f]{12}\b/gi, "[hidden]")
    .replace(/\b\d[\d,]*\s+tokens?\b/gi, "[hidden]");
}

export function maskParts<T extends TextPart>(
  parts: readonly T[],
  options: { secretValues: readonly string[] },
): T[] {
  return parts.map((part) => ({ ...part, text: maskText(part.text, options.secretValues) }));
}

export function markHidden<T extends TextPart>(parts: readonly T[]): T[] {
  return parts.map((part) => ({
    ...part,
    text: part.text.replace(/\r\n|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
      character === "\r\n" || character === "\n" || character === "\t"
        ? character
        : `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`,
    ),
  }));
}

export function transformLines<T>(
  value: T,
  transform: (text: string) => string,
  preserveKeys: readonly string[] = [],
): T {
  if (typeof value === "string") return transform(value) as T;
  if (Array.isArray(value)) return value.map((item) => transformLines(item, transform, preserveKeys)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        preserveKeys.includes(key) ? item : transformLines(item, transform, preserveKeys),
      ]),
    ) as T;
  return value;
}
