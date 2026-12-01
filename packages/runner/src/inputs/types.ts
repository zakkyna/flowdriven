import type { InputDecl, InputDeclV12 } from "@flowdriven/sdk";

export type InputType =
  | "text"
  | "longtext"
  | "number"
  | "bool"
  | "date"
  | "time"
  | "duration"
  | "choice"
  | "url"
  | "file"
  | "folder"
  | "secret_ref"
  | "list<text>";

export type TypedValue = {
  type: InputType;
  value: string | number | boolean | string[];
};

export type InputProblem =
  | "empty"
  | "unreadable"
  | "zero"
  | "too_long"
  | "too_long_text"
  | "out_of_range"
  | "not_a_choice"
  | "hidden_characters";

export type ParseProblemParams = {
  min?: number;
  max?: number;
};

export type ParseResult =
  | { ok: true; value: TypedValue }
  | { ok: false; problem: InputProblem; params?: ParseProblemParams };

export type ParseContext = {
  now: Date;
  zone: string;
  slot?: Date;
};

export type ParseInputDecl = InputDeclV12 | InputDecl;
