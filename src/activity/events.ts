import { Effect, Schema, Stream } from "effect";
import { ActivityUserSchema, ParticipantsResponseSchema } from "./commands.ts";
import type { ActivityRpcArgs } from "./constants.ts";
import { ActivityDecodeError } from "./errors.ts";
import { ActivityTransport } from "./transport.ts";

export const ActivityLayoutModeUpdateSchema = Schema.Struct({
  layout_mode: Schema.Finite,
});

export type ActivityLayoutModeUpdate = typeof ActivityLayoutModeUpdateSchema.Type;

export const subscribe = <A, I>(
  event: string,
  schema: Schema.Codec<A, I>,
  args?: ActivityRpcArgs,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const transport = yield* ActivityTransport;

      return transport.subscribe(event, args).pipe(
        Stream.mapEffect((raw) =>
          Schema.decodeUnknownEffect(schema)(raw).pipe(
            Effect.mapError(
              (cause) =>
                new ActivityDecodeError({
                  command: `EVENT:${event}`,
                  message: `Failed to decode payload for Activity event "${event}".`,
                  cause,
                }),
            ),
          ),
        ),
      );
    }),
  );

export const participantsUpdate = subscribe(
  "ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE",
  ParticipantsResponseSchema,
);

export const currentUserUpdate = subscribe("CURRENT_USER_UPDATE", ActivityUserSchema);

export const layoutModeUpdate = subscribe(
  "ACTIVITY_LAYOUT_MODE_UPDATE",
  ActivityLayoutModeUpdateSchema,
);
