import { Effect, Option, Schema } from "effect";
import type { ActivityJsonValue, ActivityRpcArgs } from "./constants.ts";
import { ActivityDecodeError } from "./errors.ts";
import { ActivityTransport, type ActivitySendOptions } from "./transport.ts";

const decodeResponse = <A, I>(
  command: string,
  schema: Schema.Codec<A, I>,
  raw: ActivityJsonValue,
): Effect.Effect<A, ActivityDecodeError> =>
  Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.mapError(
      (cause) =>
        new ActivityDecodeError({
          command,
          message: `Failed to decode response for Activity command "${command}".`,
          cause,
        }),
    ),
  );

export const ActivityUserSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  discriminator: Schema.String,
  avatar: Schema.OptionFromOptionalNullOr(Schema.String),
  global_name: Schema.OptionFromOptionalNullOr(Schema.String),
  public_flags: Schema.OptionFromOptionalNullOr(Schema.Finite),
  flags: Schema.OptionFromOptionalNullOr(Schema.Finite),
  bot: Schema.OptionFromOptionalNullOr(Schema.Boolean),
  nickname: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityUser = typeof ActivityUserSchema.Type;

export const AuthorizeResponseSchema = Schema.Struct({
  code: Schema.String,
});

export type AuthorizeResponse = typeof AuthorizeResponseSchema.Type;

export interface AuthorizeInput {
  readonly scope: ReadonlyArray<string>;
  readonly responseType?: "code";
  readonly state?: string;
  readonly prompt?: "none";
  readonly codeChallenge?: string;
  readonly codeChallengeMethod?: "S256";
  readonly nonce?: string;
}

const buildAuthorizeArgs = (clientId: string, input: AuthorizeInput): ActivityRpcArgs => ({
  client_id: clientId,
  response_type: input.responseType ?? "code",
  scope: input.scope,
  ...(input.state !== undefined ? { state: input.state } : undefined),
  ...(input.prompt !== undefined ? { prompt: input.prompt } : undefined),
  ...(input.codeChallenge !== undefined ? { code_challenge: input.codeChallenge } : undefined),
  ...(input.codeChallengeMethod !== undefined
    ? { code_challenge_method: input.codeChallengeMethod }
    : undefined),
  ...(input.nonce !== undefined ? { nonce: input.nonce } : undefined),
});

export const authorize = (input: AuthorizeInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const args = buildAuthorizeArgs(transport.context.clientId, input);
    const raw = yield* transport.send("AUTHORIZE", args, options);

    return yield* decodeResponse("AUTHORIZE", AuthorizeResponseSchema, raw);
  });

export const AuthenticateApplicationSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  icon: Schema.OptionFromOptionalNullOr(Schema.String),
  rpc_origins: Schema.OptionFromOptional(Schema.Array(Schema.String)),
});

export const AuthenticateResponseSchema = Schema.Struct({
  access_token: Schema.String,
  user: ActivityUserSchema,
  scopes: Schema.Array(Schema.Union([Schema.String, Schema.Finite])),
  expires: Schema.String,
  application: AuthenticateApplicationSchema,
});

export type AuthenticateResponse = typeof AuthenticateResponseSchema.Type;

export interface AuthenticateInput {
  readonly accessToken: string | null;
}

export const authenticate = (input: AuthenticateInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const raw = yield* transport.send("AUTHENTICATE", { access_token: input.accessToken }, options);

    return yield* decodeResponse("AUTHENTICATE", AuthenticateResponseSchema, raw);
  });

export const OpenExternalLinkResponseSchema = Schema.Struct({
  opened: Schema.OptionFromOptionalNullOr(Schema.Boolean),
});

export type OpenExternalLinkResponse = typeof OpenExternalLinkResponseSchema.Type;

export interface OpenExternalLinkInput {
  readonly url: string;
}

export const openExternalLink = (input: OpenExternalLinkInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const raw = yield* transport.send("OPEN_EXTERNAL_LINK", { url: input.url }, options);

    if (raw === undefined || raw === null) {
      return { opened: Option.none<boolean>() };
    }

    return yield* decodeResponse("OPEN_EXTERNAL_LINK", OpenExternalLinkResponseSchema, raw);
  });

export const openInviteDialog = (options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    yield* transport.send("OPEN_INVITE_DIALOG", undefined, options);
  });

export const ShareLinkResponseSchema = Schema.Struct({
  success: Schema.Boolean,
  didCopyLink: Schema.OptionFromOptional(Schema.Boolean),
  didSendMessage: Schema.OptionFromOptional(Schema.Boolean),
});

export type ShareLinkResponse = typeof ShareLinkResponseSchema.Type;

export interface ShareLinkInput {
  readonly message: string;
  readonly customId?: string;
  readonly linkId?: string;
}

const buildShareLinkArgs = (input: ShareLinkInput): ActivityRpcArgs => ({
  message: input.message,
  ...(input.customId !== undefined ? { custom_id: input.customId } : undefined),
  ...(input.linkId !== undefined ? { link_id: input.linkId } : undefined),
});

export const shareLink = (input: ShareLinkInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const args = buildShareLinkArgs(input);
    const raw = yield* transport.send("SHARE_LINK", args, options);

    return yield* decodeResponse("SHARE_LINK", ShareLinkResponseSchema, raw);
  });

export const ActivityChannelSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Finite,
  guild_id: Schema.OptionFromOptionalNullOr(Schema.String),
  name: Schema.OptionFromOptionalNullOr(Schema.String),
  topic: Schema.OptionFromOptionalNullOr(Schema.String),
  bitrate: Schema.OptionFromOptionalNullOr(Schema.Finite),
  user_limit: Schema.OptionFromOptionalNullOr(Schema.Finite),
  position: Schema.OptionFromOptionalNullOr(Schema.Finite),
});

export type ActivityChannel = typeof ActivityChannelSchema.Type;

export interface GetChannelInput {
  readonly channelId: string;
}

export const getChannel = (input: GetChannelInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const raw = yield* transport.send("GET_CHANNEL", { channel_id: input.channelId }, options);

    return yield* decodeResponse("GET_CHANNEL", ActivityChannelSchema, raw);
  });

export const ParticipantsResponseSchema = Schema.Struct({
  participants: Schema.Array(ActivityUserSchema),
});

export type ParticipantsResponse = typeof ParticipantsResponseSchema.Type;

export const getInstanceConnectedParticipants = (options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;

    const raw = yield* transport.send(
      "GET_ACTIVITY_INSTANCE_CONNECTED_PARTICIPANTS",
      undefined,
      options,
    );

    return yield* decodeResponse(
      "GET_ACTIVITY_INSTANCE_CONNECTED_PARTICIPANTS",
      ParticipantsResponseSchema,
      raw,
    );
  });

export const CaptureLogLevel = Schema.Literals(["log", "warn", "debug", "info", "error"]);

export type CaptureLogLevel = typeof CaptureLogLevel.Type;

export interface CaptureLogInput {
  readonly level: CaptureLogLevel;
  readonly message: string;
}

export const captureLog = (input: CaptureLogInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    yield* transport.send("CAPTURE_LOG", { level: input.level, message: input.message }, options);
  });

export const ready = Effect.gen(function* () {
  const transport = yield* ActivityTransport;

  return yield* transport.ready;
});

export const context = Effect.gen(function* () {
  const transport = yield* ActivityTransport;

  return transport.context;
});

export const close = (code?: number, message?: string) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;

    return yield* transport.close(code, message);
  });

export const sendRaw = (command: string, args?: ActivityRpcArgs, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;

    return yield* transport.send(command, args, options);
  });
