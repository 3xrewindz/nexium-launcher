import { Router } from "express";
import { Request, Response } from "express";

export function asString(value: unknown, field: string, max = 500): string {
  if (typeof value !== "string") throw new ValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new ValidationError(`${field} is required`);
  if (trimmed.length > max) throw new ValidationError(`${field} is too long`);
  return trimmed;
}

export function optionalString(value: unknown, field: string, max = 2000): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ValidationError(`${field} must be a string`);
  if (value.length > max) throw new ValidationError(`${field} is too long`);
  return value;
}

export class ValidationError extends Error {}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const USERNAME_PATTERN = /^[A-Za-z0-9_.]{3,16}$/;

export function assertEmail(value: unknown): string {
  const email = asString(value, "email", 254).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new ValidationError("Enter a valid email address");
  return email;
}

export function assertUsername(value: unknown): string {
  const username = asString(value, "username", 16);
  if (!USERNAME_PATTERN.test(username)) {
    throw new ValidationError(
      "Username must be 3-16 characters and use only letters, numbers, dots or underscores"
    );
  }
  return username;
}

const WEAK_PASSWORDS = new Set([
  "password",
  "password1",
  "12345678",
  "qwertyui",
  "fortnite",
  "ogfn1234",
]);

export function assertPassword(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("Password is required");
  if (value.length < 8) throw new ValidationError("Password must be at least 8 characters");
  if (value.length > 128) throw new ValidationError("Password must be at most 128 characters");
  if (WEAK_PASSWORDS.has(value.toLowerCase())) {
    throw new ValidationError("That password is too common");
  }
  return value;
}

export function intParam(value: unknown, field: string, min: number, max: number): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (!Number.isInteger(parsed)) throw new ValidationError(`${field} must be an integer`);
  const numeric = parsed as number;
  if (numeric < min || numeric > max) {
    throw new ValidationError(`${field} must be between ${min} and ${max}`);
  }
  return numeric;
}

export function pagination(req: Request): { limit: number; offset: number; page: number } {
  const page = Math.max(1, Number(req.query.page || 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25) || 25));
  return { page, limit, offset: (page - 1) * limit };
}

/** An error whose message is written for the person using the app. */
export class ClientError extends Error {
  constructor(message: string, readonly status: number = 400) {
    super(message);
    this.name = "ClientError";
  }
}

export function handleError(res: Response, error: unknown, context: string): void {
  if (error instanceof ValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }
  if (error instanceof ClientError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  // Service errors from the matchmaker carry an explicit 4xx/503 status and a
  // stable code (for example no_game_servers). Preserve both instead of
  // flattening a real availability answer into a generic 500.
  const status = Number((error as { status?: unknown })?.status);
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    res.status(status).json({
      error: (error as Error).message,
      ...(typeof (error as { code?: unknown })?.code === "string"
        ? { code: (error as { code: string }).code }
        : {}),
    });
    return;
  }
  // eslint-disable-next-line no-console
  console.error(`[${context}]`, error);
  res.status(500).json({ error: "Internal server error" });
}

/** Express wrapper so thrown ValidationErrors become 400s. */
export function route(
  handler: (req: Request, res: Response) => Promise<void>,
  context: string
): (req: Request, res: Response) => void {
  return (req, res) => {
    handler(req, res).catch((error) => handleError(res, error, context));
  };
}

export function createRouter(): Router {
  return Router({ mergeParams: true });
}
