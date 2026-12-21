export function findPrivateTraces(text: string): string[] {
  const findings: string[] = [];
  if (
    /(?:\/Users\/[^/\s]+(?:\/|\b)|\/home\/(?!test(?:\/|\b)|example(?:\/|\b))[^/\s]+|\/Volumes\/|[A-Za-z]:\\Users\\)/.test(
      text,
    )
  ) {
    findings.push("absolute local path");
  }
  const addresses = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  if (
    addresses.some(
      (address) =>
        !/^[^@]+@(?:example\.test|example\.com)$/i.test(address) &&
        address.toLowerCase() !== "donotreply@upwork.com",
    )
  ) {
    findings.push("address");
  }
  const withoutHashes = text
    .replace(/sha256:[a-f0-9]{64}\b/gi, "")
    .replace(/\b(?:from\s*|import\s*\(?\s*)["'][^"']+["']/g, "");
  if (/(?<![A-Za-z0-9])[A-Za-z0-9]{40,}(?![A-Za-z0-9])/.test(withoutHashes)) {
    findings.push("long token");
  }
  return findings;
}

export function findBypassFlags(text: string): { line: number; flag: string }[] {
  const findings: { line: number; flag: string }[] = [];
  const patterns = [
    /--dangerously-skip-permissions/g,
    /--dangerously-bypass-approvals-and-sandbox/g,
    /--yolo\b/g,
    /--trust-all-tools/g,
    /danger-full-access/g,
    /bypassPermissions/g,
  ];
  for (const [index, line] of text.split("\n").entries()) {
    for (const pattern of patterns) {
      for (const match of line.matchAll(pattern)) findings.push({ line: index + 1, flag: match[0] });
    }
  }
  return findings;
}

export function findUnsafeCodexCommands(text: string): { line: number; problem: string }[] {
  const findings: { line: number; problem: string }[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!/\bcodex\s+exec\b/.test(line)) continue;
    if (/-s\s+(?:workspace-write|read-only)\b/.test(line) || /sandbox_mode=workspace-write\b/.test(line)) {
      if (/-s\s+danger-full-access\b/.test(line)) {
        findings.push({ line: index + 1, problem: "permission-bypass flag" });
      }
      continue;
    }
    findings.push({ line: index + 1, problem: "sandbox not set explicitly to workspace-write or read-only" });
  }
  return findings;
}
