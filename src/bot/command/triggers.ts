import { Match, Option, Schema } from "effect";
import type { Invocation } from "#bot/invocation";

export const CommandTrigger = Schema.Literals(["slash", "user-menu", "message-menu"]);

export type CommandTrigger = typeof CommandTrigger.Type;

export type TriggerTuple = readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];

export const DEFAULT_TRIGGERS: readonly ["slash"] = ["slash"];

export interface InvocationByTrigger {
  readonly slash: Extract<Invocation, { readonly _tag: "SlashInvocation" }>;
  readonly "user-menu": Extract<Invocation, { readonly _tag: "UserMenuInvocation" }>;
  readonly "message-menu": Extract<Invocation, { readonly _tag: "MessageMenuInvocation" }>;
}

export type InvocationForTrigger<T extends CommandTrigger> = InvocationByTrigger[T];

export type InvocationForTriggers<Triggers extends TriggerTuple = TriggerTuple> =
  InvocationByTrigger[Triggers[number]];

type TriggerMatcherMap = {
  readonly [K in CommandTrigger]: (invocation: Invocation) => Option.Option<InvocationByTrigger[K]>;
};

const TRIGGER_MATCHERS: TriggerMatcherMap = {
  slash: (invocation) =>
    Match.value(invocation).pipe(
      Match.tag("SlashInvocation", (inv) => Option.some(inv)),
      Match.orElse(() => Option.none<InvocationByTrigger["slash"]>()),
    ),
  "user-menu": (invocation) =>
    Match.value(invocation).pipe(
      Match.tag("UserMenuInvocation", (inv) => Option.some(inv)),
      Match.orElse(() => Option.none<InvocationByTrigger["user-menu"]>()),
    ),
  "message-menu": (invocation) =>
    Match.value(invocation).pipe(
      Match.tag("MessageMenuInvocation", (inv) => Option.some(inv)),
      Match.orElse(() => Option.none<InvocationByTrigger["message-menu"]>()),
    ),
};

const matchOneTrigger = <K extends CommandTrigger>(
  trigger: K,
  invocation: Invocation,
): Option.Option<InvocationByTrigger[K]> => TRIGGER_MATCHERS[trigger](invocation);

export const matchInvocationForTriggers = <const Triggers extends TriggerTuple>(
  triggers: Triggers,
  invocation: Invocation,
): Option.Option<InvocationForTriggers<Triggers>> => {
  for (const trigger of triggers) {
    const matched = matchOneTrigger<Triggers[number]>(trigger, invocation);

    if (Option.isSome(matched)) {
      return matched;
    }
  }

  return Option.none();
};
