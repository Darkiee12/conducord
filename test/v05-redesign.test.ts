import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Context, Effect, Layer, Option, Schema } from "effect";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import { Conducord } from "#app";
import { Command, CommandGroup, SubcommandGroup } from "#bot/command";
import { InteractionDispatcher } from "#bot/lifecycle";
import { Middleware } from "#bot/middleware";
import { CommandOption } from "#bot/options";
import { InitialResponder } from "#bot/responders";
import { RouteCodegen } from "#cli/generate";
import { RouteRegistry } from "#registry";

const decodeInteraction = Schema.decodeUnknownSync(Interaction);

class AuthContext extends Context.Service<AuthContext, { readonly actorId: string }>()(
  "test/v05/AuthContext",
) {}

class AuditContext extends Context.Service<AuditContext, { readonly label: string }>()(
  "test/v05/AuditContext",
) {}

const withTempProject = <A, E>(use: (rootDir: string) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "conducord-v05-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      ).pipe(Effect.flatMap(use)),
    ),
  );

describe("v0.5.0-rc Track B API redesign", () => {
  it("emits namespace imports and lifts co-located context menus from nested subcommand modules", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "bot", "commands", "mod"), { recursive: true });
          await writeFile(
            join(routesDir, "bot", "commands", "mod", "ban.ts"),
            "export default {};\nexport const userMenu = {};\nexport const messageMenu = {};\n",
          );
        });

        const emitted = yield* RouteCodegen.emit({ routesDir, outDir });

        expect(emitted.botManifestContent).toContain(
          'import * as botRoute0 from "./routes/bot/commands/mod/ban";',
        );
        expect(emitted.botManifestContent).toContain('Command.bindName(botRoute0.default, "ban")');
        expect(emitted.botManifestContent).toContain("...Command.collectContextMenus(botRoute0),");
      }),
    );

    const calls: Array<string> = [];

    const banModule = {
      default: Command.subcommand({
        description: "Ban a member",
        options: {
          reason: CommandOption.string({ description: "Ban reason", required: true }),
        },
        handler: ({ options }) =>
          Effect.gen(function* () {
            calls.push(`slash:${options.reason}`);
            const responder = yield* InitialResponder;

            yield* responder.reply(`Banned: ${options.reason}`);
          }),
      }),
      userMenu: Command.userMenu({
        name: "Ban User",
        handler: ({ invocation }) =>
          Effect.gen(function* () {
            calls.push(`user:${invocation.targetUser.username}`);
            const responder = yield* InitialResponder;

            yield* responder.reply(`Banned user ${invocation.targetUser.username}`);
          }),
      }),
      messageMenu: Command.messageMenu({
        name: "Ban Author",
        handler: ({ invocation }) =>
          Effect.gen(function* () {
            calls.push(`message:${invocation.targetMessage.content}`);
            const responder = yield* InitialResponder;

            yield* responder.reply(`Banned author of ${invocation.targetMessage.content}`);
          }),
      }),
    };

    const modGroup = CommandGroup.make({
      name: "mod",
      description: "Moderation",
      subcommands: [Command.bindName(banModule.default, "ban")],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [modGroup, ...Command.collectContextMenus(banModule)],
        appLayer: Layer.empty,
      }),
    );

    const payloads = app.registry.toApplicationCommands();

    expect(payloads.map((item) => item.name).sort()).toEqual(["Ban Author", "Ban User", "mod"]);

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const slashRes = await Effect.runPromise(
      dispatch(
        decodeInteraction({
          id: "200000000000000009",
          application_id: "300000000000000010",
          type: InteractionType.enums.ApplicationCommand,
          token: "tok-slash",
          version: 1,
          data: {
            id: "400000000000000009",
            name: "mod",
            type: ApplicationCommandType.enums.ChatInput,
            options: [
              {
                name: "ban",
                type: ApplicationCommandOptionType.enums.SubCommand,
                options: [
                  {
                    name: "reason",
                    type: ApplicationCommandOptionType.enums.String,
                    value: "advertising",
                  },
                ],
              },
            ],
          },
        }),
      ),
    );

    expect(slashRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (slashRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(slashRes.body.data.content).toBe("Banned: advertising");
    }

    const userMenuRes = await Effect.runPromise(
      dispatch(
        decodeInteraction({
          id: "200000000000000010",
          application_id: "300000000000000010",
          type: InteractionType.enums.ApplicationCommand,
          token: "tok-user",
          version: 1,
          data: {
            id: "400000000000000010",
            name: "Ban User",
            type: ApplicationCommandType.enums.User,
            target_id: "500000000000000010",
            resolved: {
              users: {
                "500000000000000010": {
                  id: "500000000000000010",
                  username: "troublemaker",
                  discriminator: "0",
                  global_name: null,
                  avatar: null,
                },
              },
            },
          },
        }),
      ),
    );

    expect(userMenuRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    const messageMenuRes = await Effect.runPromise(
      dispatch(
        decodeInteraction({
          id: "200000000000000011",
          application_id: "300000000000000010",
          type: InteractionType.enums.ApplicationCommand,
          token: "tok-msg",
          version: 1,
          data: {
            id: "400000000000000011",
            name: "Ban Author",
            type: ApplicationCommandType.enums.Message,
            target_id: "600000000000000011",
            resolved: {
              messages: {
                "600000000000000011": {
                  id: "600000000000000011",
                  channel_id: "700000000000000011",
                  author: {
                    id: "500000000000000010",
                    username: "troublemaker",
                    discriminator: "0",
                    global_name: null,
                    avatar: null,
                  },
                  content: "spam link",
                  timestamp: "2026-01-01T00:00:00.000Z",
                  edited_timestamp: null,
                  tts: false,
                  mention_everyone: false,
                  mentions: [],
                  mention_roles: [],
                  attachments: [],
                  embeds: [],
                  pinned: false,
                  type: 0,
                },
              },
            },
          },
        }),
      ),
    );

    expect(messageMenuRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(calls).toEqual(["slash:advertising", "user:troublemaker", "message:spam link"]);
  });

  it("composes MiddlewareStack left-to-right and propagates upstream provided services to downstream middleware and handler", async () => {
    const trace: Array<string> = [];

    const provideAuth = Middleware.make<AuthContext>({
      name: "provide-auth",
      phase: "pre-ack",
      run: (_invocation, next) =>
        Effect.suspend(() => {
          trace.push("auth:before");

          return next.pipe(Effect.provideService(AuthContext, { actorId: "u-42" }));
        }),
    });

    const provideAudit = Middleware.make<AuditContext, never, AuthContext>({
      name: "provide-audit",
      phase: "post-ack",
      scope: "execute",
      run: (_invocation, next) =>
        Effect.gen(function* () {
          const auth = yield* AuthContext;

          trace.push(`audit:${auth.actorId}`);

          return yield* next.pipe(
            Effect.provideService(AuditContext, { label: `audit-${auth.actorId}` }),
          );
        }),
    });

    const stack = Middleware.empty.pipe(
      Middleware.andThen(provideAuth),
      Middleware.andThen(provideAudit),
    );

    const cmd = Command.slash({
      name: "audit",
      description: "Run audited action",
      middleware: stack,
      handler: () =>
        Effect.gen(function* () {
          const auth = yield* AuthContext;
          const audit = yield* AuditContext;
          const responder = yield* InitialResponder;

          trace.push(`handler:${auth.actorId}:${audit.label}`);
          yield* responder.reply(`${auth.actorId}/${audit.label}`);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const res = await Effect.runPromise(
      dispatch(
        decodeInteraction({
          id: "200000000000000020",
          application_id: "300000000000000010",
          type: InteractionType.enums.ApplicationCommand,
          token: "tok-audit",
          version: 1,
          data: {
            id: "400000000000000020",
            name: "audit",
            type: ApplicationCommandType.enums.ChatInput,
          },
        }),
      ),
    );

    expect(trace).toEqual(["auth:before", "audit:u-42", "handler:u-42:audit-u-42"]);
    expect(res.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (res.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(res.body.data.content).toBe("u-42/audit-u-42");
    }
  });

  it("supports Middleware.from and Middleware.concat across independently built stacks", async () => {
    const trace: Array<string> = [];

    const authStack = Middleware.from(
      Middleware.make<AuthContext>({
        name: "provide-auth",
        phase: "pre-ack",
        run: (_invocation, next) =>
          Effect.suspend(() => {
            trace.push("from:auth");

            return next.pipe(Effect.provideService(AuthContext, { actorId: "u-99" }));
          }),
      }),
    );

    const auditStack = Middleware.from(
      Middleware.make<AuditContext, never, AuthContext>({
        name: "provide-audit",
        phase: "post-ack",
        scope: "execute",
        run: (_invocation, next) =>
          Effect.gen(function* () {
            const auth = yield* AuthContext;

            trace.push(`concat:audit:${auth.actorId}`);

            return yield* next.pipe(
              Effect.provideService(AuditContext, { label: `concat-${auth.actorId}` }),
            );
          }),
      }),
    );

    const combined = authStack.pipe(Middleware.concat(auditStack));

    expect(combined.middlewares.map((mw) => mw.name)).toEqual(["provide-auth", "provide-audit"]);

    const cmd = Command.slash({
      name: "concat",
      description: "Run concatenated stack",
      middleware: combined,
      handler: () =>
        Effect.gen(function* () {
          const audit = yield* AuditContext;
          const responder = yield* InitialResponder;

          trace.push(`handler:${audit.label}`);
          yield* responder.reply(audit.label);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const res = await Effect.runPromise(
      dispatch(
        decodeInteraction({
          id: "200000000000000021",
          application_id: "300000000000000010",
          type: InteractionType.enums.ApplicationCommand,
          token: "tok-concat",
          version: 1,
          data: {
            id: "400000000000000021",
            name: "concat",
            type: ApplicationCommandType.enums.ChatInput,
          },
        }),
      ),
    );

    expect(trace).toEqual(["from:auth", "concat:audit:u-99", "handler:concat-u-99"]);
    expect(res.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (res.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(res.body.data.content).toBe("concat-u-99");
    }
  });

  it("validates Command.collectRouteModule, Command.collectContextMenus, and Command.bindName at runtime", () => {
    const validUserMenu = Command.userMenu({
      name: "Inspect User",
      handler: () => Effect.void,
    });

    const validMessageMenu = Command.messageMenu({
      name: "Quote Message",
      handler: () => Effect.void,
    });

    const validSlash = Command.slash({
      description: "Ping",
      handler: () => Effect.void,
    });

    const collected = Command.collectRouteModule(
      {
        default: validSlash,
        userMenu: validUserMenu,
        messageMenu: validMessageMenu,
      },
      "ping",
    );

    expect(collected.map((route) => route.name)).toEqual(["ping", "Inspect User", "Quote Message"]);

    expect(() =>
      // @ts-expect-error empty module is rejected at compile time and runtime
      Command.collectRouteModule({}, "ping"),
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error invalid default export is rejected at compile time and runtime
      Command.collectRouteModule({ default: "invalid" }, "ping"),
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error mismatched userMenu trigger kind is rejected at compile time and runtime
      Command.collectRouteModule({ userMenu: validMessageMenu }, "ping"),
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error mismatched messageMenu trigger kind is rejected at compile time and runtime
      Command.collectRouteModule({ messageMenu: validUserMenu }, "ping"),
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error mismatched userMenu trigger kind is rejected at compile time and runtime
      Command.collectContextMenus({ userMenu: validMessageMenu }),
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error mismatched messageMenu trigger kind is rejected at compile time and runtime
      Command.collectContextMenus({ messageMenu: validUserMenu }),
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error bound route is rejected at compile time and runtime
      Command.bindName(validUserMenu, "rebind"),
    ).toThrow(TypeError);
  });

  it("exposes read-only descriptors on CommandGroup/SubcommandGroup and omits raw leaf from ResolvedSubcommandLeaf", async () => {
    const addLeaf = Command.subcommand({
      name: "add",
      description: "Add item",
      handler: () => Effect.void,
    });

    const subGroup = SubcommandGroup.make({
      name: "items",
      description: "Item management",
      subcommands: [addLeaf],
    });

    const group = CommandGroup.make({
      name: "admin",
      description: "Admin tools",
      subcommands: [subGroup],
    });

    expect(subGroup.subcommands[0]?.kind).toBe("Subcommand");
    expect("execute" in (subGroup.subcommands[0] ?? {})).toBe(false);
    expect(group.children[0]?.kind).toBe("SubcommandGroup");
    expect("execute" in (group.children[0] ?? {})).toBe(false);

    const resolvedOpt = group.resolveSubcommand(Option.some("items"), Option.some("add"));

    expect(Option.isSome(resolvedOpt)).toBe(true);

    if (Option.isSome(resolvedOpt)) {
      expect(resolvedOpt.value.name).toBe("add");
      expect(resolvedOpt.value.description).toBe("Add item");
      expect("leaf" in resolvedOpt.value).toBe(false);
    }

    const registry = await Effect.runPromise(RouteRegistry.make([group]));

    expect(registry.commandGroups.has("admin")).toBe(true);
  });
});
