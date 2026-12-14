import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { ApplicationIntegrationType } from "effecord/model/application";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  InteractionContextType,
} from "effecord/model/interaction";
import {
  Command,
  CommandGroup,
  CommandOption,
  RouteRegistry,
  SubcommandGroup,
} from "../src/index.ts";

describe("CommandSync golden payload snapshot", () => {
  it("produces deterministic Discord application command payloads across slash, groups, context menus, and registrations", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Check bot latency",
      nsfw: false,
      contexts: ["guild", "bot-dm"],
      integrationTypes: ["guild", "user"],
      options: {
        verbose: CommandOption.boolean({
          description: "Include extra latency details",
          required: false,
        }),
      },
      handler: () => Effect.void,
    });

    const inspectUser = Command.userMenu({
      name: "Inspect User",
      contexts: ["guild"],
      integrationTypes: ["guild"],
      registration: "guild",
      handler: () => Effect.void,
    });

    const quoteMessage = Command.messageMenu({
      name: "Quote Message",
      handler: () => Effect.void,
    });

    const ban = Command.subcommand({
      name: "ban",
      description: "Ban a guild member",
      options: {
        user: CommandOption.user({
          description: "Target member",
          required: true,
        }),
        reason: CommandOption.string({
          description: "Reason for ban",
          required: false,
        }),
      },
      handler: () => Effect.void,
    });

    const addRole = Command.subcommand({
      name: "add",
      description: "Add a role",
      handler: () => Effect.void,
    });

    const rolesGroup = SubcommandGroup.make({
      name: "roles",
      description: "Manage roles",
      subcommands: [addRole],
    });

    const modGroup = CommandGroup.make({
      name: "mod",
      description: "Moderation commands",
      registration: "guild",
      integrationTypes: ["guild"],
      subcommands: [ban, rolesGroup],
    });

    const registry = await Effect.runPromise(
      RouteRegistry.make([ping, inspectUser, quoteMessage, modGroup]),
    );

    const bodies = registry.toApplicationCommands();

    expect(bodies).toEqual([
      {
        name: "ping",
        type: ApplicationCommandType.enums.ChatInput,
        description: "Check bot latency",
        options: [
          {
            type: ApplicationCommandOptionType.enums.Boolean,
            name: "verbose",
            description: "Include extra latency details",
            required: false,
          },
        ],
        integrationTypes: [
          ApplicationIntegrationType.enums.GuildInstall,
          ApplicationIntegrationType.enums.UserInstall,
        ],
        contexts: [InteractionContextType.enums.Guild, InteractionContextType.enums.BotDm],
        nsfw: false,
      },
      {
        name: "Inspect User",
        type: ApplicationCommandType.enums.User,
        integrationTypes: [ApplicationIntegrationType.enums.GuildInstall],
        contexts: [InteractionContextType.enums.Guild],
      },
      {
        name: "Quote Message",
        type: ApplicationCommandType.enums.Message,
      },
      {
        name: "mod",
        type: ApplicationCommandType.enums.ChatInput,
        description: "Moderation commands",
        options: [
          {
            type: ApplicationCommandOptionType.enums.SubCommand,
            name: "ban",
            description: "Ban a guild member",
            options: [
              {
                type: ApplicationCommandOptionType.enums.User,
                name: "user",
                description: "Target member",
                required: true,
              },
              {
                type: ApplicationCommandOptionType.enums.String,
                name: "reason",
                description: "Reason for ban",
                required: false,
              },
            ],
          },
          {
            type: ApplicationCommandOptionType.enums.SubCommandGroup,
            name: "roles",
            description: "Manage roles",
            options: [
              {
                type: ApplicationCommandOptionType.enums.SubCommand,
                name: "add",
                description: "Add a role",
              },
            ],
          },
        ],
        integrationTypes: [ApplicationIntegrationType.enums.GuildInstall],
      },
    ]);

    const guildBodies = registry.toApplicationCommands((entry) => entry.registration === "guild");
    const globalBodies = registry.toApplicationCommands((entry) => entry.registration === "global");

    expect(guildBodies.map((body) => body.name)).toEqual(["Inspect User", "mod"]);
    expect(globalBodies.map((body) => body.name)).toEqual(["ping", "Quote Message"]);
  });
});
