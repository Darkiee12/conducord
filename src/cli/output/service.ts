import { type Cause, Console, Context, Effect, Layer, Match, Ref } from "effect";
import { TerminalCapabilities } from "effect/cli";
import type { CliActor } from "./actor.ts";
import { CliEvent, type CliStreamChannel, channelOfEvent } from "./events.ts";
import { renderAiEvent } from "./renderers/ai.ts";
import { renderHumanEvent } from "./renderers/human.ts";
import { ANSI_PLAIN, AnsiStyle } from "./style.ts";

export type CliEventRenderer = (event: CliEvent, style: AnsiStyle) => string;

export const CLI_RENDERERS: Record<CliActor, CliEventRenderer> = {
  human: renderHumanEvent,
  ai: (event) => renderAiEvent(event),
};

export const renderCliEvent = (
  event: CliEvent,
  actor: CliActor,
  style: AnsiStyle = ANSI_PLAIN,
): string => CLI_RENDERERS[actor](event, style);

export interface CliWriter {
  readonly write: (channel: CliStreamChannel, line: string) => Effect.Effect<void>;
}

const defaultWriter: CliWriter = {
  write: (channel, line) => (channel === "stderr" ? Console.error(line) : Console.log(line)),
};

export class CliWriterConfig extends Context.Reference<CliWriter>("conducord/CliWriterConfig", {
  defaultValue: () => defaultWriter,
}) {}

export interface CliRendererService {
  readonly actor: CliActor;
  readonly style: AnsiStyle;
  readonly emit: (event: CliEvent) => Effect.Effect<void>;
  readonly emitError: <E>(cause: Cause.Cause<E>, context?: string) => Effect.Effect<void>;
}

const buildService = (actor: CliActor, style: AnsiStyle, writer: CliWriter): CliRendererService => {
  const emit = (event: CliEvent): Effect.Effect<void> =>
    writer.write(channelOfEvent(event), renderCliEvent(event, actor, style));

  return {
    actor,
    style,
    emit,
    emitError: (cause, context) =>
      emit(
        context !== undefined
          ? CliEvent.CliFailed({ cause, context })
          : CliEvent.CliFailed({ cause }),
      ),
  };
};

export class CliRenderer extends Context.Service<CliRenderer, CliRendererService>()(
  "conducord/CliRenderer",
) {
  static readonly ai: Layer.Layer<CliRenderer> = Layer.effect(
    CliRenderer,
    Effect.gen(function* () {
      const writer = yield* CliWriterConfig;

      return buildService("ai", ANSI_PLAIN, writer);
    }),
  );

  static readonly human = (style?: AnsiStyle): Layer.Layer<CliRenderer> =>
    Layer.effect(
      CliRenderer,
      Effect.gen(function* () {
        const writer = yield* CliWriterConfig;
        const caps = yield* TerminalCapabilities.TerminalCapabilities;
        const resolvedStyle = style ?? AnsiStyle.fromCanColor("human", caps.canColor);

        return buildService("human", resolvedStyle, writer);
      }),
    );

  static readonly layer = (actor: CliActor, style?: AnsiStyle): Layer.Layer<CliRenderer> =>
    Match.value(actor).pipe(
      Match.when("ai", () => CliRenderer.ai),
      Match.when("human", () => CliRenderer.human(style)),
      Match.exhaustive,
    );

  static readonly custom = (options: {
    readonly actor: CliActor;
    readonly style: AnsiStyle;
    readonly writer: CliWriter;
  }): Layer.Layer<CliRenderer> =>
    Layer.succeed(CliRenderer, buildService(options.actor, options.style, options.writer));

  static readonly recording = () =>
    Effect.gen(function* () {
      const ref = yield* Ref.make<ReadonlyArray<CliEvent>>([]);

      const layer = Layer.succeed(CliRenderer, {
        actor: "human",
        style: ANSI_PLAIN,
        emit: (event) => Ref.update(ref, (events) => [...events, event]),
        emitError: (cause, context) =>
          Ref.update(ref, (events) => [
            ...events,
            context !== undefined
              ? CliEvent.CliFailed({ cause, context })
              : CliEvent.CliFailed({ cause }),
          ]),
      });

      return {
        layer,
        events: Ref.get(ref),
      };
    });

  static readonly bufferWriter = () =>
    Effect.gen(function* () {
      const stdoutRef = yield* Ref.make<ReadonlyArray<string>>([]);
      const stderrRef = yield* Ref.make<ReadonlyArray<string>>([]);

      const writer: CliWriter = {
        write: (channel, line) =>
          Ref.update(channel === "stderr" ? stderrRef : stdoutRef, (lines) => [...lines, line]),
      };

      return {
        writer,
        stdout: Ref.get(stdoutRef),
        stderr: Ref.get(stderrRef),
      };
    });

  static readonly emit = (event: CliEvent): Effect.Effect<void, never, CliRenderer> =>
    CliRenderer.use((renderer) => renderer.emit(event));

  static readonly emitError = <E>(
    cause: Cause.Cause<E>,
    context?: string,
  ): Effect.Effect<void, never, CliRenderer> =>
    CliRenderer.use((renderer) => renderer.emitError(cause, context));
}
