import { Config, Data, Effect, Option, Schema, SchemaTransformation } from "effect";
import { Flag } from "effect/cli";

export const CliActorSchema = Schema.Literals(["human", "ai"]);

export type CliActor = typeof CliActorSchema.Type;

export const CliActorFromString = Schema.String.pipe(
  Schema.decode(
    SchemaTransformation.composeTransformation(
      SchemaTransformation.trim(),
      SchemaTransformation.toLowerCase(),
    ),
  ),
  Schema.decodeTo(CliActorSchema),
);

export class ActorCliError extends Data.TaggedError("ActorCliError")<{
  readonly reason: string;
}> {}

const decodeActorOption = Schema.decodeUnknownOption(CliActorFromString);

const decodeActorEffect = Schema.decodeUnknownEffect(CliActorFromString);

const extractRawActorFlag = (argv: ReadonlyArray<string>): Option.Option<string> => {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--actor") {
      const next = argv[index + 1];

      if (next !== undefined) {
        return Option.some(next);
      }
    } else if (arg !== undefined && arg.startsWith("--actor=")) {
      return Option.some(arg.slice("--actor=".length));
    }
  }

  return Option.none();
};

const parseActor = (raw: string): Effect.Effect<CliActor, ActorCliError> =>
  decodeActorEffect(raw).pipe(
    Effect.mapError(
      () =>
        new ActorCliError({
          reason: `Invalid --actor "${raw}". Expected "human" or "ai".`,
        }),
    ),
  );

const resolveActor = (
  flag: Option.Option<string>,
  envValue: string | undefined = process.env["CONDUCORD_ACTOR"],
): Effect.Effect<CliActor, ActorCliError> => {
  if (Option.isSome(flag)) {
    return parseActor(flag.value);
  }

  if (envValue !== undefined && envValue.trim().length > 0) {
    return parseActor(envValue);
  }

  return Effect.succeed<CliActor>("human");
};

const resolveFallbackFromArgv = (
  argv: ReadonlyArray<string>,
  envValue: string | undefined = process.env["CONDUCORD_ACTOR"],
): CliActor => {
  const candidate = Option.getOrElse(extractRawActorFlag(argv), () => envValue ?? "");

  return Option.getOrElse(decodeActorOption(candidate), () => "human");
};

export const actorFlag = Flag.String("actor").pipe(
  Flag.withDescription(
    "Output mode: human (colorful, default) or ai (compact single-line, zero ANSI)",
  ),
  Flag.withSchema(CliActorFromString),
  Flag.withFallbackConfig(Config.schema(CliActorFromString, "CONDUCORD_ACTOR")),
  Flag.withDefault("human"),
);

export const CliActor = {
  Schema: CliActorSchema,
  FromString: CliActorFromString,
  flag: actorFlag,
  parse: parseActor,
  resolve: resolveActor,
  resolveFallbackFromArgv,
} as const;
