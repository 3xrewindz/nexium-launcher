import { createCanvas, SKRSContext2D } from "@napi-rs/canvas";
import { WebhookClient, AttachmentBuilder, EmbedBuilder } from "discord.js";
import { DateTime } from "luxon";
import { SavedData } from "../storefront/types/ShopTypes";
import { getEnv } from "../getEnv";
import createImagePattern from "./helpers/createImagePattern";
import { drawItems, TILE_LABEL_HEIGHT } from "./helpers/drawItems";
import log from "../log";

let webhook: WebhookClient | null = null;

/**
 * Accepts either a complete Discord webhook URL (SHOP_WEBHOOK_URL) or the
 * legacy webhookId/webhookToken pair. The URL is preferred because it is a
 * single operator setting.
 */
function getWebhook(): WebhookClient | null {
  if (webhook) return webhook;

  const url = getEnv("SHOP_WEBHOOK_URL", "");
  if (url) {
    const match = String(url).match(
      /discord(?:app)?\.com\/api\/webhooks\/(\d+)\/([A-Za-z0-9_-]+)/
    );
    if (!match) {
      log.error("SHOP_WEBHOOK_URL is not a Discord webhook URL.", "SendWebhook");
      return null;
    }
    webhook = new WebhookClient({ id: match[1], token: match[2] });
    return webhook;
  }

  const id = getEnv("webhookId", "");
  const token = getEnv("webhookToken", "");
  if (!id || !token) return null;
  webhook = new WebhookClient({ id, token });
  return webhook;
}

const CARD_WIDTH = 760;
const CARD_PADDING = 40;
const ICON_SIZE = 190;
const ITEM_MARGIN = 18;
const ITEMS_PER_ROW = 3;
const SECTION_GAP = 34;
const SECTION_LABEL_HEIGHT = 42;
const HEADER_HEIGHT = 208;
const FOOTER_HEIGHT = 64;

function roundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function blockHeight(count: number): number {
  const rows = Math.max(1, Math.ceil(count / ITEMS_PER_ROW));
  return rows * (ICON_SIZE + TILE_LABEL_HEIGHT) + (rows - 1) * ITEM_MARGIN;
}

export async function buildShopCard(
  savedData: SavedData,
  now: DateTime = DateTime.now().setZone("Europe/London")
): Promise<Buffer> {
  const dateLabel = now.toFormat("cccc, dd LLLL yyyy");
  const timeLabel = now.toFormat("dd/LL/yyyy h:mm a");

  const weeklyHeight = blockHeight(savedData.weekly.length);
  const dailyHeight = blockHeight(savedData.daily.length);

  const canvasHeight =
    HEADER_HEIGHT +
    SECTION_LABEL_HEIGHT +
    weeklyHeight +
    SECTION_GAP +
    SECTION_LABEL_HEIGHT +
    dailyHeight +
    FOOTER_HEIGHT +
    CARD_PADDING;

  const canvas = createCanvas(CARD_WIDTH, canvasHeight);
  const ctx = canvas.getContext("2d");

  // Card background with a purple accent edge, matching the reference layout.
  ctx.clearRect(0, 0, CARD_WIDTH, canvasHeight);
  roundedRect(ctx, 0, 0, CARD_WIDTH, canvasHeight, 18);
  ctx.fillStyle = "#141821";
  ctx.fill();
  ctx.strokeStyle = "#2a3040";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.save();
  roundedRect(ctx, 0, 0, CARD_WIDTH, canvasHeight, 18);
  ctx.clip();
  ctx.fillStyle = "#8b5cf6";
  ctx.fillRect(0, 0, 6, canvasHeight);
  ctx.restore();

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = "#a78bfa";
  ctx.font = "bold 15px Arial";
  ctx.fillText("FORTNITE ITEM SHOP UPDATED", CARD_PADDING, 46);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 38px Arial";
  ctx.fillText("Item Shop", CARD_PADDING, 92);

  ctx.fillStyle = "#9aa4b8";
  ctx.font = "18px Arial";
  ctx.fillText(dateLabel, CARD_PADDING, 124);

  ctx.strokeStyle = "#2c3346";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(CARD_PADDING, 152);
  ctx.lineTo(CARD_WIDTH - CARD_PADDING, 152);
  ctx.stroke();

  const pattern = await createImagePattern(ICON_SIZE);

  let cursorY = HEADER_HEIGHT;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#8b93a7";
  ctx.font = "bold 14px Arial";
  ctx.fillText("FEATURED ITEMS", CARD_PADDING, cursorY + 16);
  cursorY += SECTION_LABEL_HEIGHT;

  if (savedData.weekly.length) {
    cursorY += await drawItems(
      savedData.weekly,
      cursorY,
      ITEMS_PER_ROW,
      ICON_SIZE,
      ctx,
      pattern,
      ITEM_MARGIN
    );
  } else {
    ctx.fillStyle = "#6b7480";
    ctx.font = "16px Arial";
    ctx.fillText("No featured items this rotation.", CARD_PADDING, cursorY + 22);
    cursorY += 44;
  }

  cursorY += SECTION_GAP;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#8b93a7";
  ctx.font = "bold 14px Arial";
  ctx.fillText("DAILY ITEMS", CARD_PADDING, cursorY + 16);
  cursorY += SECTION_LABEL_HEIGHT;

  if (savedData.daily.length) {
    cursorY += await drawItems(
      savedData.daily,
      cursorY,
      ITEMS_PER_ROW,
      ICON_SIZE,
      ctx,
      pattern,
      ITEM_MARGIN
    );
  } else {
    ctx.fillStyle = "#6b7480";
    ctx.font = "16px Arial";
    ctx.fillText("No daily items this rotation.", CARD_PADDING, cursorY + 22);
  }

  ctx.fillStyle = "#6f788b";
  ctx.font = "14px Arial";
  ctx.textAlign = "left";
  ctx.fillText("NEXIUM", CARD_PADDING, canvasHeight - 26);
  ctx.textAlign = "right";
  ctx.fillText(timeLabel, CARD_WIDTH - CARD_PADDING, canvasHeight - 26);

  return canvas.encode("png");
}

export async function SendWebhook(savedData: SavedData): Promise<void> {
  const client = getWebhook();
  if (!client) {
    // Shop webhooks are optional; the shop itself still rotates without one.
    return;
  }

  const now = DateTime.now().setZone("Europe/London");
  const attachment = new AttachmentBuilder(await buildShopCard(savedData, now), {
    name: "shop_items.png",
    description: "Fortnite item shop",
  });

  const embed = new EmbedBuilder()
    .setTitle("FORTNITE ITEM SHOP UPDATED")
    .setDescription("The Item Shop has been updated.")
    .setColor(0x8b5cf6)
    .addFields({
      name: "Updated",
      value: now.toFormat("LLLL dd, yyyy h:mm a"),
      inline: false,
    })
    .setImage("attachment://shop_items.png")
    .setTimestamp(now.toJSDate());

  try {
    await client.send({
      username: "Nexium",
      embeds: [embed],
      files: [attachment],
      allowedMentions: { parse: [] },
    });
    log.log("Item shop webhook sent.", "SendWebhook", "green");
  } catch (error) {
    log.error(
      `Item shop webhook failed: ${(error as Error).message}`,
      "SendWebhook"
    );
  }
}
