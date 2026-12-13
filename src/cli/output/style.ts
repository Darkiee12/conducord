import type { CliActor } from "./actor.ts";

export interface AnsiStyle {
  readonly bold: (text: string) => string;
  readonly dim: (text: string) => string;
  readonly green: (text: string) => string;
  readonly cyan: (text: string) => string;
  readonly yellow: (text: string) => string;
  readonly red: (text: string) => string;
}

export interface AnsiCapabilities {
  readonly isTty: boolean;
  readonly noColor: boolean;
}

const identity = (text: string): string => text;

const wrap =
  (code: string) =>
  (text: string): string =>
    `\u001b[${code}m${text}\u001b[0m`;

export const ANSI_PLAIN: AnsiStyle = {
  bold: identity,
  dim: identity,
  green: identity,
  cyan: identity,
  yellow: identity,
  red: identity,
};

export const ANSI_COLOR: AnsiStyle = {
  bold: wrap("1"),
  dim: wrap("2"),
  green: wrap("32"),
  cyan: wrap("36"),
  yellow: wrap("33"),
  red: wrap("31"),
};

const supportsColor = (
  actor: CliActor,
  capabilities: AnsiCapabilities = {
    isTty: process.stdout.isTTY === true,
    noColor: process.env["NO_COLOR"] !== undefined,
  },
): boolean => actor === "human" && capabilities.isTty && !capabilities.noColor;

const resolveStyle = (actor: CliActor, capabilities?: AnsiCapabilities): AnsiStyle =>
  supportsColor(actor, capabilities) ? ANSI_COLOR : ANSI_PLAIN;

const fromCanColor = (actor: CliActor, canColor: boolean): AnsiStyle =>
  actor === "human" && canColor ? ANSI_COLOR : ANSI_PLAIN;

export const AnsiStyle = {
  color: ANSI_COLOR,
  plain: ANSI_PLAIN,
  supportsColor,
  resolve: resolveStyle,
  fromCanColor,
} as const;
