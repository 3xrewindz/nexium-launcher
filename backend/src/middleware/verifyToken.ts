import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { getEnv, sendErrorResponse } from "../utils";
import Users from "../models/Users";
import log from "../utils/log";
import Accounts from "../models/Accounts";

/**
 * Validates a Fortnite access token.
 *
 * The token is signed by our own OAuth endpoint with CLIENT_SECRET, so the
 * signature is verified here rather than merely decoded. This is the boundary
 * that stops a forged token from reaching any game service.
 */
export default async function verifyToken(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const { headers, originalUrl } = req;
  const { authorization } = headers;

  const servicePath = originalUrl.split("/")[1];
  const reqService = ["account", "com.epicgames.account.public"].includes(servicePath)
    ? undefined
    : servicePath;

  try {
    if (!authorization || !authorization.toLowerCase().startsWith("bearer eg1~")) {
      throw new Error("Invalid authorization format");
    }

    const token = authorization.slice("bearer eg1~".length);
    const decoded = jwt.verify(token, getEnv("CLIENT_SECRET")) as jwt.JwtPayload;

    if (!decoded?.sub) throw new Error("Token has no subject");

    const [user, account] = await Promise.all([
      Users.findOne({ accountId: decoded.sub }).cacheQuery(),
      Accounts.findOne({ accountId: decoded.sub }).cacheQuery(),
    ]);

    res.locals = { user, account, decodedToken: decoded };
    (global as any).accountId = decoded.sub as string;

    if (!user) {
      res.status(404).json({ error: "User not found." });
      return;
    }

    if (user.banned) {
      sendErrorResponse(
        res,
        "errors.com.epicgames.account.account_not_active",
        "You have been permanently banned from Fortnite."
      );
      return;
    }

    next();
  } catch (error) {
    const isTokenError = error instanceof jwt.JsonWebTokenError;
    const errorCode = isTokenError
      ? "errors.com.epicgames.common.authentication.token_verification_failed"
      : "errors.com.epicgames.common.authentication.authentication_failed";

    const safeUrl = originalUrl.replace(/(eg1~)[^/?#&]+/g, "$1<redacted>");
    const errorMessage = isTokenError
      ? "Sorry, we couldn't validate your token. Please try again with a new token."
      : `Authentication failed for ${safeUrl.replace("/account", "")}`;

    log.warn(`Token rejected on ${safeUrl}: ${(error as Error).message}`, "Auth");

    res.status(401).json({
      errorCode,
      errorMessage,
      messageVars: isTokenError ? [null] : [safeUrl.replace("/account", "")],
      numericErrorCode: isTokenError ? 1014 : 1032,
      originatingService: reqService,
      intent: "prod",
    });
  }
}
