import axios from "axios";
import log from "../../log";
import {
  Canvas,
  SKRSContext2D,
  createCanvas,
  loadImage,
} from "@napi-rs/canvas";
import { ShopItem } from "../../storefront/types/ShopTypes";

/** Height reserved under each icon for the name and price. */
export const TILE_LABEL_HEIGHT = 58;

const RARITY_COLORS: Record<number, string> = {
  0: "#6b7480",
  1: "#4caf6d",
  2: "#4a90d9",
  3: "#a259d9",
  4: "#d98a2b",
  5: "#d4b23f",
};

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

function fitText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed.trimEnd()}…`;
}

export const drawItems = async (
  items: ShopItem[],
  startY: number,
  itemsPerRow: number,
  ICON_SIZE: number,
  ctx: SKRSContext2D,
  pattern: Canvas,
  ITEM_MARGIN: number
): Promise<number> => {
  const tileWidth = ICON_SIZE;
  const tileHeight = ICON_SIZE + TILE_LABEL_HEIGHT;
  const totalWidth = itemsPerRow * (tileWidth + ITEM_MARGIN) - ITEM_MARGIN;
  const startX = (ctx.canvas.width - totalWidth) / 2;

  await Promise.all(
    items.map(async (itemData, index) => {
      const item = String(itemData.item).replace(
        /^(AthenaCharacter|AthenaDance|AthenaItemWrap|AthenaGlider|AthenaPickaxe|AthenaBackpack)[:,]/,
        ""
      );

      const rowIndex = Math.floor(index / itemsPerRow);
      const columnIndex = index % itemsPerRow;
      const x = startX + columnIndex * (tileWidth + ITEM_MARGIN);
      const y = startY + rowIndex * (tileHeight + ITEM_MARGIN);

      const rarity = RARITY_COLORS[Number(itemData.rarity)] || "#6b7480";

      try {
        const { data: cosmeticImage } = await axios.get(
          `https://fortnite-api.com/v2/cosmetics/br/${encodeURIComponent(item)}`,
          { timeout: 15000 }
        );

        const image = await loadImage(cosmeticImage.data.images.icon);

        ctx.save();
        roundedRect(ctx, x, y, tileWidth, tileHeight, 10);
        ctx.clip();

        ctx.fillStyle = "#1b2030";
        ctx.fillRect(x, y, tileWidth, tileHeight);

        const gradient = ctx.createLinearGradient(x, y, x, y + tileHeight);
        gradient.addColorStop(0, `${rarity}33`);
        gradient.addColorStop(1, "#0f131c");
        ctx.fillStyle = gradient;
        ctx.fillRect(x, y, tileWidth, tileHeight);

        ctx.globalCompositeOperation = "overlay";
        ctx.drawImage(pattern, x, y, ICON_SIZE, ICON_SIZE);
        ctx.globalCompositeOperation = "source-over";

        const iconSize = ICON_SIZE - 12;
        ctx.drawImage(image, x + 6, y + 6, iconSize, iconSize);

        ctx.fillStyle = "rgba(10, 13, 20, 0.72)";
        ctx.fillRect(x, y + ICON_SIZE - 4, tileWidth, TILE_LABEL_HEIGHT + 4);
        ctx.restore();

        roundedRect(ctx, x + 0.5, y + 0.5, tileWidth - 1, tileHeight - 1, 10);
        ctx.strokeStyle = rarity;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#e7ebf3";
        ctx.font = "bold 15px Arial";
        ctx.fillText(
          fitText(ctx, itemData.name || item, tileWidth - 14),
          x + tileWidth / 2,
          y + ICON_SIZE + 12
        );

        ctx.fillStyle = "#f0c56a";
        ctx.font = "bold 14px Arial";
        ctx.fillText(
          `${Number(itemData.price).toLocaleString("en-GB")} V-Bucks`,
          x + tileWidth / 2,
          y + ICON_SIZE + 34
        );
        ctx.restore();
      } catch (error) {
        log.error(`Error loading image for ${item}: ${error}`, "SendWebhook");

        ctx.fillStyle = "#1b2030";
        ctx.fillRect(x, y, tileWidth, tileHeight);
        ctx.save();
        ctx.fillStyle = "#e7ebf3";
        ctx.font = "bold 15px Arial";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(itemData.name || item, x + tileWidth / 2, y + ICON_SIZE / 2);
        ctx.restore();
      }
    })
  );

  const rows = Math.max(1, Math.ceil(items.length / itemsPerRow));
  return rows * tileHeight + (rows - 1) * ITEM_MARGIN;
};
