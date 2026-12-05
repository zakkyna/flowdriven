import { isAbsolute } from "node:path";
import { hasHiddenText, type InputDeclV12, LONGTEXT_MAX } from "@flowdriven/sdk";
import type {
  InputProblem,
  InputType,
  ParseContext,
  ParseInputDecl,
  ParseProblemParams,
  ParseResult,
  TypedValue,
} from "./types.ts";

export type {
  InputProblem,
  InputType,
  ParseContext,
  ParseInputDecl,
  ParseProblemParams,
  ParseResult,
  TypedValue,
};

type LocalDateTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
};

const MAX_DURATION_MINUTES = 16 * 60;

const WEEKDAYS: Readonly<Record<string, number>> = {
  sunday: 0,
  sun: 0,
  minggu: 0,
  min: 0,
  mgg: 0,
  monday: 1,
  mon: 1,
  senin: 1,
  sen: 1,
  tuesday: 2,
  tue: 2,
  selasa: 2,
  sel: 2,
  wednesday: 3,
  wed: 3,
  rabu: 3,
  rab: 3,
  thursday: 4,
  thu: 4,
  kamis: 4,
  kam: 4,
  friday: 5,
  fri: 5,
  jumat: 5,
  "jum'at": 5,
  jum: 5,
  saturday: 6,
  sat: 6,
  sabtu: 6,
  sab: 6,
};

const MONTHS: Readonly<Record<string, number>> = {
  january: 1,
  jan: 1,
  januari: 1,
  february: 2,
  feb: 2,
  februari: 2,
  march: 3,
  mar: 3,
  maret: 3,
  april: 4,
  apr: 4,
  may: 5,
  mei: 5,
  june: 6,
  jun: 6,
  juni: 6,
  july: 7,
  jul: 7,
  juli: 7,
  august: 8,
  aug: 8,
  agustus: 8,
  agu: 8,
  agt: 8,
  september: 9,
  sep: 9,
  october: 10,
  oct: 10,
  oktober: 10,
  okt: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
  desember: 12,
  des: 12,
};

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  nol: 0,
  satu: 1,
  dua: 2,
  tiga: 3,
  empat: 4,
  lima: 5,
  enam: 6,
  tujuh: 7,
  delapan: 8,
  sembilan: 9,
  sepuluh: 10,
  sebelas: 11,
  "dua belas": 12,
};

const HOUR_UNITS = new Set(["h", "hr", "hrs", "hour", "hours", "jam"]);
const MINUTE_UNITS = new Set(["m", "min", "mins", "minute", "minutes", "menit", "mnt"]);
const SECRET_REF_MAX = 64;
const SECRET_REF_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SECRET_MASK_PATTERNS = [/sk-[A-Za-z0-9_-]{20,}/i, /ghp_[A-Za-z0-9]{20,}/i, /\bBearer\s+\S+/i];
const BOOL_TRUE = new Set(["yes", "ya", "true"]);
const BOOL_FALSE = new Set(["no", "tidak", "false"]);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function shiftYmd(year: number, month: number, day: number, deltaDays: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function localDateTime(ref: Date, zone: string): LocalDateTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ref);

  const readPart = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : Number.NaN;
  };

  const year = readPart("year");
  const month = readPart("month");
  const day = readPart("day");
  const rawHour = readPart("hour");
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = readPart("minute");
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return { year, month, day, hour, minute, weekday };
}

export function normalizeDecl(decl: ParseInputDecl): InputDeclV12 {
  const type = decl.type === "enum" ? ("choice" as const) : decl.type;
  return {
    ...decl,
    type,
    remember: decl.remember ?? false,
  };
}

function parseDateValue(trimmed: string, ctx: ParseContext): ParseResult {
  const normalized = trimmed.toLowerCase().replace(/\s+/g, " ");
  const ref = ctx.slot ?? ctx.now;
  const local = localDateTime(ref, ctx.zone);

  const okDate = (value: string): ParseResult => ({ ok: true, value: { type: "date", value } });
  const fail = (): ParseResult => ({ ok: false, problem: "unreadable" });

  if (normalized === "today" || normalized === "hari ini") {
    return okDate(formatYmd(local.year, local.month, local.day));
  }
  if (normalized === "yesterday" || normalized === "kemarin") {
    return okDate(shiftYmd(local.year, local.month, local.day, -1));
  }
  if (
    normalized === "the day before yesterday" ||
    normalized === "day before yesterday" ||
    normalized === "kemarin lusa"
  ) {
    return okDate(shiftYmd(local.year, local.month, local.day, -2));
  }
  if (normalized === "tomorrow" || normalized === "besok") {
    return okDate(shiftYmd(local.year, local.month, local.day, 1));
  }

  const lastPrefix = normalized.match(/^last\s+(?:hari\s+)?([a-z']+)$/);
  if (lastPrefix) {
    const target = WEEKDAYS[lastPrefix[1] ?? ""];
    if (target !== undefined) {
      const diff = (local.weekday - target + 7) % 7;
      const back = diff === 0 ? 7 : diff;
      return okDate(shiftYmd(local.year, local.month, local.day, -back));
    }
  }

  const laluSuffix = normalized.match(/^(?:hari\s+)?([a-z']+)\s+lalu$/);
  if (laluSuffix) {
    const target = WEEKDAYS[laluSuffix[1] ?? ""];
    if (target !== undefined) {
      const diff = (local.weekday - target + 7) % 7;
      const back = diff === 0 ? 7 : diff;
      return okDate(shiftYmd(local.year, local.month, local.day, -back));
    }
  }

  const plainWeekday = normalized.match(/^(?:hari\s+)?([a-z']+)$/);
  if (plainWeekday) {
    const target = WEEKDAYS[plainWeekday[1] ?? ""];
    if (target !== undefined) {
      const back = (local.weekday - target + 7) % 7;
      return okDate(shiftYmd(local.year, local.month, local.day, -back));
    }
  }

  const iso = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    return isValidYmd(year, month, day) ? okDate(formatYmd(year, month, day)) : fail();
  }

  const dayMonth = normalized.match(/^(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$/);
  if (dayMonth) {
    const day = Number(dayMonth[1]);
    const month = MONTHS[dayMonth[2] ?? ""];
    const year = dayMonth[3] ? Number(dayMonth[3]) : local.year;
    if (month !== undefined && isValidYmd(year, month, day)) {
      return okDate(formatYmd(year, month, day));
    }
    return fail();
  }

  const monthDay = normalized.match(/^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/);
  if (monthDay) {
    const month = MONTHS[monthDay[1] ?? ""];
    const day = Number(monthDay[2]);
    const year = monthDay[3] ? Number(monthDay[3]) : local.year;
    if (month !== undefined && isValidYmd(year, month, day)) {
      return okDate(formatYmd(year, month, day));
    }
    return fail();
  }

  const slash = normalized.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  if (slash) {
    const day = Number(slash[1]);
    const month = Number(slash[2]);
    const year = slash[3] ? Number(slash[3]) : local.year;
    return isValidYmd(year, month, day) ? okDate(formatYmd(year, month, day)) : fail();
  }

  return fail();
}

function parseTimeValue(trimmed: string, ctx: ParseContext): ParseResult {
  const normalized = trimmed.toLowerCase().replace(/\s+/g, " ");
  const ref = ctx.slot ?? ctx.now;
  const okTime = (hour: number, minute: number): ParseResult => ({
    ok: true,
    value: { type: "time", value: `${pad2(hour)}:${pad2(minute)}` },
  });
  const fail = (): ParseResult => ({ ok: false, problem: "unreadable" });

  if (normalized === "now" || normalized === "sekarang") {
    const local = localDateTime(ref, ctx.zone);
    return okTime(local.hour, local.minute);
  }

  const amPm = normalized.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)$/);
  if (amPm) {
    const rawHour = Number(amPm[1]);
    const minute = amPm[2] ? Number(amPm[2]) : 0;
    const period = amPm[3];
    if (rawHour < 1 || rawHour > 12 || minute < 0 || minute > 59) return fail();
    const hour = period === "am" ? (rawHour === 12 ? 0 : rawHour) : rawHour === 12 ? 12 : rawHour + 12;
    return okTime(hour, minute);
  }

  const h24 = normalized.match(/^(\d{1,2})[:.](\d{2})$/);
  if (h24) {
    const hour = Number(h24[1]);
    const minute = Number(h24[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return fail();
    return okTime(hour, minute);
  }

  return fail();
}

function parseUnsignedQty(rawQty: string): number | undefined {
  const s = rawQty.trim();
  if (/^\d+(?:[.,]\d+)?$/.test(s)) {
    const value = Number(s.replace(",", "."));
    return Number.isFinite(value) ? value : undefined;
  }
  return NUMBER_WORDS[s];
}

function parseUnitAmount(
  part: string,
  units: ReadonlySet<string>,
  singularPhrases: readonly string[],
): number | undefined {
  const s = part.trim();
  if (singularPhrases.includes(s)) return 1;

  const numMatch = s.match(/^(\d+(?:[.,]\d+)?)\s*([a-z]+)$/);
  if (numMatch) {
    const unit = numMatch[2] ?? "";
    if (!units.has(unit)) return undefined;
    return parseUnsignedQty(numMatch[1] ?? "");
  }

  const wordMatch = s.match(/^([a-z]+(?:\s+[a-z]+)?)\s+([a-z]+)$/);
  if (wordMatch) {
    const unit = wordMatch[2] ?? "";
    if (!units.has(unit)) return undefined;
    return parseUnsignedQty(wordMatch[1] ?? "");
  }

  return undefined;
}

function parseDurationMinutes(normalized: string): number | undefined {
  if (normalized === "sejam" || normalized === "an hour" || normalized === "a hour") return 60;
  if (normalized === "half an hour" || normalized === "half hour" || normalized === "setengah jam") {
    return 30;
  }
  if (
    normalized === "sejam setengah" ||
    normalized === "satu setengah jam" ||
    normalized === "one and a half hours" ||
    normalized === "an hour and a half"
  ) {
    return 90;
  }

  const compact = normalized.match(/^(\d+)\s*h\s*(\d{1,2})\s*(?:m|min|mins|minute|minutes)?$/);
  if (compact) {
    const hours = Number(compact[1]);
    const mins = Number(compact[2]);
    if (mins < 60) return hours * 60 + mins;
    return undefined;
  }

  const range = normalized.match(
    /^(.+?)\s*(?:-|–|to|sampai)\s*(\d+(?:[.,]\d+)?|dua belas|[a-z]+)\s*([a-z]+)$/,
  );
  if (range) {
    const left = parseUnsignedQty(range[1] ?? "");
    const right = parseUnsignedQty(range[2] ?? "");
    const unit = range[3] ?? "";
    if (left !== undefined && right !== undefined && right >= left) {
      if (HOUR_UNITS.has(unit)) return Math.round(right * 60);
      if (MINUTE_UNITS.has(unit)) return Math.round(right);
    }
  }

  const hourSing = ["sejam", "an hour", "a hour"];
  const tokens = normalized.split(/\s+/);
  for (let split = 1; split < tokens.length; split += 1) {
    const left = tokens.slice(0, split).join(" ");
    let right = tokens.slice(split).join(" ");
    right = right.replace(/^(?:and|dan|,)\s+/, "");
    if (!right) continue;
    const hours = parseUnitAmount(left.replace(/,$/, ""), HOUR_UNITS, hourSing);
    if (hours === undefined) continue;
    const minutes = parseUnitAmount(right, MINUTE_UNITS, []);
    if (minutes !== undefined) return Math.round(hours * 60 + minutes);
  }

  const singleHours = parseUnitAmount(normalized, HOUR_UNITS, hourSing);
  if (singleHours !== undefined) return Math.round(singleHours * 60);

  const singleMinutes = parseUnitAmount(normalized, MINUTE_UNITS, []);
  if (singleMinutes !== undefined) return Math.round(singleMinutes);

  return undefined;
}

function parseDurationValue(trimmed: string): ParseResult {
  const normalized = trimmed.toLowerCase().replace(/\s+/g, " ");
  const total = parseDurationMinutes(normalized);
  if (total === undefined || !Number.isFinite(total) || total < 0) {
    return { ok: false, problem: "unreadable" };
  }
  if (total === 0) return { ok: false, problem: "zero" };
  if (total > MAX_DURATION_MINUTES) return { ok: false, problem: "too_long" };
  return { ok: true, value: { type: "duration", value: total } };
}

function parseNumberValue(decl: InputDeclV12, trimmed: string): ParseResult {
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    return { ok: false, problem: "unreadable" };
  }
  const rawNum = Number(trimmed);
  if (!Number.isFinite(rawNum)) return { ok: false, problem: "unreadable" };
  const value = Object.is(rawNum, -0) ? 0 : rawNum;

  const belowMin = decl.min !== undefined && value < decl.min;
  const aboveMax = decl.max !== undefined && value > decl.max;
  if (belowMin || aboveMax) {
    const params: ParseProblemParams = {};
    if (decl.min !== undefined) params.min = decl.min;
    if (decl.max !== undefined) params.max = decl.max;
    return { ok: false, problem: "out_of_range", params };
  }

  return { ok: true, value: { type: "number", value } };
}

function parseChoiceValue(decl: InputDeclV12, trimmed: string): ParseResult {
  if (!decl.choices || decl.choices.length === 0) {
    return { ok: false, problem: "unreadable" };
  }
  const lower = trimmed.toLowerCase();
  const match = decl.choices.find(
    (choice) => choice.key.toLowerCase() === lower || choice.label.trim().toLowerCase() === lower,
  );
  if (!match) return { ok: false, problem: "not_a_choice" };
  return { ok: true, value: { type: "choice", value: match.key } };
}

function parseTextValue(trimmed: string): ParseResult {
  if (trimmed.includes("\n")) return { ok: false, problem: "unreadable" };
  if (trimmed.length > LONGTEXT_MAX) return { ok: false, problem: "too_long_text" };
  return { ok: true, value: { type: "text", value: trimmed } };
}

function parseLongTextValue(trimmed: string): ParseResult {
  if (trimmed.length > LONGTEXT_MAX) return { ok: false, problem: "too_long_text" };
  return { ok: true, value: { type: "longtext", value: trimmed } };
}

function parsePathValue(type: "file" | "folder", trimmed: string): ParseResult {
  if (trimmed.includes("\n")) return { ok: false, problem: "unreadable" };
  if (!isAbsolute(trimmed) || trimmed.split(/[\\/]/).includes("..")) {
    return { ok: false, problem: "unreadable" };
  }
  if (trimmed.length > LONGTEXT_MAX) return { ok: false, problem: "too_long_text" };
  return { ok: true, value: { type, value: trimmed } };
}

function parseUrlValue(trimmed: string): ParseResult {
  if (/\s/.test(trimmed)) return { ok: false, problem: "unreadable" };
  if (trimmed.length > LONGTEXT_MAX) return { ok: false, problem: "too_long_text" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, problem: "unreadable" };
  }
  const authority = /^https:\/\/([^/?#]*)/i.exec(trimmed)?.[1];
  if (
    !authority ||
    authority.includes("@") ||
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.hostname.length === 0
  ) {
    return { ok: false, problem: "unreadable" };
  }
  return { ok: true, value: { type: "url", value: trimmed } };
}

function parseBoolValue(trimmed: string): ParseResult {
  const lower = trimmed.toLowerCase();
  if (BOOL_TRUE.has(lower)) return { ok: true, value: { type: "bool", value: true } };
  if (BOOL_FALSE.has(lower)) return { ok: true, value: { type: "bool", value: false } };
  return { ok: false, problem: "unreadable" };
}

function parseListTextValue(trimmed: string): ParseResult {
  if (trimmed.includes("\n")) return { ok: false, problem: "unreadable" };
  const items: string[] = [];
  let item = "";
  let quoted = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '"') {
      if (quoted && trimmed[i + 1] === '"') {
        item += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (ch === "," && !quoted) {
      if (item.trim()) items.push(item.trim());
      item = "";
    } else item += ch;
  }
  if (quoted) return { ok: false, problem: "unreadable" };
  if (item.trim()) items.push(item.trim());
  if (items.length === 0) return { ok: false, problem: "empty" };
  if (items.some((item) => item.length > LONGTEXT_MAX)) {
    return { ok: false, problem: "too_long_text" };
  }
  return { ok: true, value: { type: "list<text>", value: items } };
}

function parseSecretRefValue(trimmed: string): ParseResult {
  if (
    trimmed.length > SECRET_REF_MAX ||
    !SECRET_REF_PATTERN.test(trimmed) ||
    SECRET_MASK_PATTERNS.some((pattern) => pattern.test(trimmed))
  ) {
    return { ok: false, problem: "unreadable" };
  }
  return { ok: true, value: { type: "secret_ref", value: trimmed } };
}

export function parseValue(decl: ParseInputDecl, raw: unknown, ctx: ParseContext): ParseResult {
  if (typeof raw !== "string") return { ok: false, problem: "unreadable" };
  if (hasHiddenText(raw)) return { ok: false, problem: "hidden_characters" };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, problem: "empty" };

  const normalizedDecl = normalizeDecl(decl);
  switch (normalizedDecl.type) {
    case "date":
      return parseDateValue(trimmed, ctx);
    case "time":
      return parseTimeValue(trimmed, ctx);
    case "duration":
      return parseDurationValue(trimmed);
    case "number":
      return parseNumberValue(normalizedDecl, trimmed);
    case "choice":
      return parseChoiceValue(normalizedDecl, trimmed);
    case "text":
      return parseTextValue(trimmed);
    case "longtext":
      return parseLongTextValue(trimmed);
    case "file":
      return parsePathValue("file", trimmed);
    case "folder":
      return parsePathValue("folder", trimmed);
    case "url":
      return parseUrlValue(trimmed);
    case "bool":
      return parseBoolValue(trimmed);
    case "list<text>":
      return parseListTextValue(trimmed);
    case "secret_ref":
      return parseSecretRefValue(trimmed);
  }
}
