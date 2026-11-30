import { spawn } from "node:child_process";
import { Pool } from "pg";
import {
  ActionRowBuilder,
  ActivityType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Message,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type Interaction,
  type User,
} from "discord.js";

/**
 * Nexium's operator bot. It is deliberately not a slash-command bot: the
 * community uses a comma prefix, and owner-only actions are checked against
 * the permanent Discord IDs on every message.
 */

const OWNER_DEFAULTS = ["1348853985766801482", "1567265364558225609"];
const PREFIX = String(process.env.NEXIUM_BOT_PREFIX || ",").slice(0, 3) || ",";
const SITE_URL = String(process.env.PUBLIC_SITE_URL || "https://nexiumfn.vercel.app").replace(/\/+$/, "");
const COMMAND_COUNT = 8;
const HELP_ID = "nexium_help";

function ownerIds(): Set<string> {
  const configured = String(process.env.DISCORD_OWNER_IDS || "").trim();
  const source = configured || OWNER_DEFAULTS.join(",");
  return new Set(
    source
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^\d{16,21}$/.test(value))
  );
}

const OWNERS = ownerIds();

function isOwner(id: string | null | undefined): boolean {
  return Boolean(id && OWNERS.has(id));
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required for the Nexium bot");

function localDatabase(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

const pool = new Pool({
  connectionString,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  ssl: localDatabase(connectionString) ? undefined : { rejectUnauthorized: true },
  application_name: "nexium-discord-bot",
});

async function query<T extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  values: unknown[] = []
): Promise<{ rows: T[]; rowCount: number | null }> {
  return pool.query<T>(text, values);
}

function dateLabel(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value || ""));
  return Number.isNaN(date.getTime()) ? "unknown" : `<t:${Math.floor(date.getTime() / 1000)}:d>`;
}

function helpEmbed(category: "overview" | "public" | "owner"): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setAuthor({ name: "NEXIUMFN", iconURL: `${SITE_URL}/assets/launcher-real.png` })
    .setTitle("Nexium command guide")
    .setURL(SITE_URL)
    .setFooter({ text: `Prefix ${PREFIX} · ${COMMAND_COUNT} commands · NexiumFN` })
    .setTimestamp();

  if (category === "overview") {
    embed
      .setDescription(
        `Use **${PREFIX}command** in any channel where Nexium can read messages.\n` +
          "Select a category below for the exact command list and permissions."
      )
      .addFields(
        {
          name: "Public",
          value: `${PREFIX}help · ${PREFIX}userinfo @user`,
          inline: false,
        },
        {
          name: "Owner only",
          value:
            `${PREFIX}whitelist @user · ${PREFIX}unwhitelist @user · ${PREFIX}whitelist list\n` +
            `${PREFIX}announce message · ${PREFIX}maintenance on|off · ${PREFIX}restart`,
          inline: false,
        },
        {
          name: "Website admin access",
          value:
            "Only the two permanent owner accounts can grant or revoke the separate website administrator whitelist. Whitelisted staff cannot whitelist anyone.",
          inline: false,
        }
      )
      .setImage(`${SITE_URL}/assets/hero.webp`);
    return embed;
  }

  if (category === "public") {
    embed
      .setDescription("Available to everyone. These commands do not change any account or server state.")
      .addFields(
        { name: `${PREFIX}help`, value: "Show this command panel and category selector.", inline: false },
        { name: `${PREFIX}userinfo @user`, value: "Show public Discord account information for a member.", inline: false }
      );
    return embed;
  }

  embed
    .setDescription(
      "Restricted to the two permanent Nexium owner Discord IDs. The bot re-checks the sender's actual Discord ID on every command."
    )
    .addFields(
      { name: `${PREFIX}whitelist @user`, value: "Grant the selected Discord account website admin-panel access.", inline: false },
      { name: `${PREFIX}unwhitelist @user`, value: "Revoke that account's website admin-panel access.", inline: false },
      { name: `${PREFIX}whitelist list`, value: "List active website administrators.", inline: false },
      { name: `${PREFIX}announce message`, value: "Publish an announcement to the website and launcher.", inline: false },
      { name: `${PREFIX}maintenance on|off`, value: "Enable or disable the real persistent maintenance state.", inline: false },
      { name: `${PREFIX}restart`, value: "Restart only the approved Nexium game services configured by the operator.", inline: false }
    );
  return embed;
}

function helpComponents(): ActionRowBuilder<StringSelectMenuBuilder>[] {
  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(HELP_ID)
        .setPlaceholder("Choose a command category")
        .addOptions(
          new StringSelectMenuOptionBuilder()
            .setLabel("Overview")
            .setValue("overview")
            .setDescription("All categories and the command prefix")
            .setDefault(true),
          new StringSelectMenuOptionBuilder()
            .setLabel("Public commands")
            .setValue("public")
            .setDescription("Help and user information"),
          new StringSelectMenuOptionBuilder()
            .setLabel("Owner commands")
            .setValue("owner")
            .setDescription("Whitelist, announcements, maintenance and restart")
        )
    ),
  ];
}

async function resolveUser(message: Message, raw: string | undefined): Promise<User | null> {
  const mentioned = message.mentions.users.first();
  if (mentioned) return mentioned;
  const id = String(raw || "").replace(/[<@!>]/g, "").trim();
  if (!/^\d{16,21}$/.test(id)) return null;
  return message.client.users.fetch(id).catch(() => null);
}

async function send(message: Message, content: string, embeds: EmbedBuilder[] = []): Promise<void> {
  await message.reply({ content, embeds, allowedMentions: { parse: [] } });
}

async function grantWhitelist(message: Message, target: User, actor: string): Promise<void> {
  if (isOwner(target.id)) {
    await send(message, "That account is a permanent Nexium owner and is already protected.");
    return;
  }
  if (target.bot) {
    await send(message, "Bots cannot be website administrators.");
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO admin_whitelist (discord_id, granted_by, granted_at, revoked_by, revoked_at)
       VALUES ($1, $2, now(), NULL, NULL)
       ON CONFLICT (discord_id) DO UPDATE SET
         granted_by = EXCLUDED.granted_by,
         granted_at = now(),
         revoked_by = NULL,
         revoked_at = NULL`,
      [target.id, actor]
    );
    await client.query(
      `INSERT INTO admin_whitelist_events (action, discord_id, actor_discord_id)
       VALUES ('grant', $1, $2)`,
      [target.id, actor]
    );
    await client.query(
      `UPDATE users SET role = 'admin', updated_at = now()
        WHERE discord_id = $1 AND deleted_at IS NULL`,
      [target.id]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await send(
    message,
    `<@${target.id}> can now sign in to the Nexium website admin panel. ` +
      "Only permanent owners can grant or revoke this access."
  );
}

async function revokeWhitelist(message: Message, target: User, actor: string): Promise<void> {
  if (isOwner(target.id)) {
    await send(message, "A permanent Nexium owner cannot be removed from the owner allowlist.");
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE admin_whitelist
          SET revoked_by = $2, revoked_at = now()
        WHERE discord_id = $1 AND revoked_at IS NULL
        RETURNING discord_id`,
      [target.id, actor]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      await send(message, `<@${target.id}> is not on the website administrator whitelist.`);
      return;
    }
    await client.query(
      `INSERT INTO admin_whitelist_events (action, discord_id, actor_discord_id)
       VALUES ('revoke', $1, $2)`,
      [target.id, actor]
    );
    await client.query(
      `UPDATE users SET role = 'player', updated_at = now()
        WHERE discord_id = $1 AND deleted_at IS NULL`,
      [target.id]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await send(message, `<@${target.id}> no longer has website admin-panel access.`);
}

async function listWhitelist(message: Message): Promise<void> {
  const result = await query<{ discord_id: string; granted_by: string; granted_at: Date }>(
    `SELECT discord_id, granted_by, granted_at
       FROM admin_whitelist
      WHERE revoked_at IS NULL
      ORDER BY granted_at ASC
      LIMIT 50`
  );
  if (!result.rows.length) {
    await send(message, "The website administrator whitelist is empty. Permanent owners still have full access.");
    return;
  }
  const lines = result.rows.map(
    (row, index) =>
      `${index + 1}. <@${row.discord_id}> · granted by <@${row.granted_by}> · ${dateLabel(row.granted_at)}`
  );
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setTitle("Nexium website administrators")
    .setDescription(lines.join("\n").slice(0, 3900))
    .setFooter({ text: "Permanent owners are not listed here and cannot be revoked." });
  await message.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function announce(message: Message, text: string, actor: string): Promise<void> {
  const clean = text.trim();
  if (!clean) {
    await send(message, `Usage: ${PREFIX}announce message`);
    return;
  }
  const title = clean.split(/\r?\n/)[0].slice(0, 120);
  const excerpt = clean.slice(0, 400);
  const slug = `announcement-${Date.now()}`;
  const owner = await query<{ id: string }>(
    `SELECT id FROM users WHERE discord_id = $1 AND deleted_at IS NULL LIMIT 1`,
    [actor]
  );
  await query(
    `INSERT INTO news_posts (slug, title, excerpt, body_md, category, author_id, is_published, published_at)
     VALUES ($1, $2, $3, $4, 'announcement', $5, true, now())`,
    [slug, title, excerpt, clean, owner.rows[0]?.id ?? null]
  );
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setTitle("Announcement published")
    .setDescription(clean.slice(0, 3500))
    .addFields(
      { name: "Website", value: `${SITE_URL}/#news`, inline: true },
      { name: "Launcher", value: "Next announcement refresh", inline: true }
    )
    .setTimestamp();
  await send(message, "", [embed]);
}

async function setMaintenance(message: Message, state: string): Promise<void> {
  const enabled = state.toLowerCase() === "on" ? true : state.toLowerCase() === "off" ? false : null;
  if (enabled === null) {
    await send(message, `Usage: ${PREFIX}maintenance on|off`);
    return;
  }
  await query(
    `INSERT INTO platform_settings (key, value)
     VALUES ('site', jsonb_build_object('maintenance', $1::boolean))
     ON CONFLICT (key) DO UPDATE SET
       value = jsonb_set(platform_settings.value, '{maintenance}', to_jsonb($1::boolean), true),
       updated_at = now()`,
    [enabled]
  );
  await send(
    message,
    enabled
      ? "Maintenance mode is now **on**. The website notice and launcher state will pick it up on the next refresh."
      : "Maintenance mode is now **off**. Normal service messaging is restored."
  );
}

async function restartServices(message: Message): Promise<void> {
  const services = String(process.env.NEXIUM_RESTART_SERVICES || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const tasks = String(process.env.NEXIUM_RESTART_TASKS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const names = [...services, ...tasks];
  if (!names.length) {
    await send(
      message,
      "No approved restart targets are configured. Set `NEXIUM_RESTART_SERVICES` or `NEXIUM_RESTART_TASKS`."
    );
    return;
  }
  if (names.length > 8 || !names.every((name) => /^[A-Za-z0-9_. -]{1,80}$/.test(name))) {
    await send(message, "The configured restart targets are not valid. Ask the operator to review them.");
    return;
  }
  if (process.platform !== "win32") {
    await send(message, "The restart command is only supported on the Windows VPS host.");
    return;
  }
  const quoted = (values: string[]) => values.map((name) => `'${name.replace(/'/g, "''")}'`).join(",");
  const parts: string[] = [];
  if (services.length) parts.push(`Restart-Service -Name ${quoted(services)} -Force`);
  for (const task of tasks) {
    parts.push(`& schtasks.exe /End /TN ${quoted([task])} 2>$null`);
    parts.push(`& schtasks.exe /Run /TN ${quoted([task])}`);
  }
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", parts.join("; ")], {
    windowsHide: true,
    stdio: "ignore",
  });
  child.unref();
  await send(message, `Restart requested for: ${names.join(", ")}. Other services were not touched.`);
}

async function handleMessage(message: Message): Promise<void> {
  if (message.author.bot || !message.content.startsWith(PREFIX)) return;
  const body = message.content.slice(PREFIX.length).trim();
  if (!body) return;
  const command = body.split(/\s+/, 1)[0].toLowerCase();
  const rest = body.slice(command.length).trim();
  const args = rest.split(/\s+/).filter(Boolean);
  const actor = message.author.id;
  const ownerCommand = ["whitelist", "unwhitelist", "announce", "maintenance", "restart"].includes(command);

  if (ownerCommand && !isOwner(actor)) {
    await send(message, "Only the two permanent Nexium owners can use that command.");
    return;
  }

  switch (command) {
    case "help":
      await message.reply({ embeds: [helpEmbed("overview")], components: helpComponents() });
      return;
    case "userinfo": {
      const target = await resolveUser(message, args[0]);
      if (!target) {
        await send(message, `Usage: ${PREFIX}userinfo @user`);
        return;
      }
      const member = message.guild ? await message.guild.members.fetch(target.id).catch(() => null) : null;
      const embed = new EmbedBuilder()
        .setColor(0x8b5cf6)
        .setAuthor({ name: "NEXIUMFN", iconURL: `${SITE_URL}/assets/launcher-real.png` })
        .setTitle(target.globalName || target.username)
        .setThumbnail(target.displayAvatarURL({ size: 128 }))
        .addFields(
          { name: "Discord ID", value: target.id, inline: true },
          { name: "Username", value: target.username, inline: true },
          { name: "Account created", value: dateLabel(target.createdAt), inline: true },
          {
            name: "Joined server",
            value: member?.joinedAt ? dateLabel(member.joinedAt) : "Not a member of this server",
            inline: true,
          },
          { name: "Bot account", value: target.bot ? "Yes" : "No", inline: true }
        )
        .setTimestamp();
      await message.reply({ embeds: [embed], allowedMentions: { parse: [] } });
      return;
    }
    case "whitelist": {
      if (args[0]?.toLowerCase() === "list") {
        await listWhitelist(message);
        return;
      }
      const target = await resolveUser(message, args[0]);
      if (!target) {
        await send(message, `Usage: ${PREFIX}whitelist @user or ${PREFIX}whitelist list`);
        return;
      }
      await grantWhitelist(message, target, actor);
      return;
    }
    case "unwhitelist": {
      const target = await resolveUser(message, args[0]);
      if (!target) {
        await send(message, `Usage: ${PREFIX}unwhitelist @user`);
        return;
      }
      await revokeWhitelist(message, target, actor);
      return;
    }
    case "announce":
      await announce(message, rest, actor);
      return;
    case "maintenance":
      await setMaintenance(message, args[0] || "");
      return;
    case "restart":
      await restartServices(message);
      return;
    default:
      await send(message, `Unknown command. Use ${PREFIX}help for the command list.`);
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once("clientReady", () => {
  console.log(`[Nexium bot] signed in as ${client.user?.tag}`);
  client.user?.setPresence({
    status: "online",
    activities: [{ name: `NexiumFN | ${PREFIX}help`, type: ActivityType.Watching }],
  });
});

client.on("messageCreate", (message) => {
  void handleMessage(message).catch((error) => {
    console.error(`[Nexium bot] ${(error as Error).message}`);
    void message.reply("That command failed. Check the bot logs and try again.").catch(() => undefined);
  });
});

client.on("interactionCreate", (interaction: Interaction) => {
  if (!interaction.isStringSelectMenu() || interaction.customId !== HELP_ID) return;
  const value = interaction.values[0];
  const category = value === "public" || value === "owner" ? value : "overview";
  void interaction
    .reply({ embeds: [helpEmbed(category)], ephemeral: true })
    .catch(() => undefined);
});

client.on("error", (error) => console.error(`[Nexium bot] Discord error: ${error.message}`));

const token = String(process.env.DISCORD_BOT_TOKEN || "").trim();
if (!token) {
  console.error("[Nexium bot] DISCORD_BOT_TOKEN is not configured.");
  process.exit(1);
}

client.login(token).catch((error) => {
  console.error(`[Nexium bot] login failed: ${error.message}`);
  process.exit(1);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[Nexium bot] ${signal}; shutting down`);
  await client.destroy().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
