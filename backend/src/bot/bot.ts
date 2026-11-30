import { Client, Collection, GatewayIntentBits } from "discord.js";
import log from "../utils/log";
import { getEnv } from "../utils";
import { ExtendedClient } from "../interface";
import CommandHandler from "./handlers/Commands";
import EventHandler from "./handlers/Events";
import BaseCommand from "./baseCommand";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
}) as ExtendedClient;

client.commands = new Collection<string, BaseCommand>();

CommandHandler(client);
EventHandler(client);

const token = process.env.DISCORD_BOT_TOKEN || process.env.TOKEN || "";
if (!token || token === "BOT_TOKEN_HERE") {
  log.warn("Discord bot token is not configured; skipping bot startup.", "Bot");
} else {
  client.login(token);
}
