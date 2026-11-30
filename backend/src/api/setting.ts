import { Router } from "express";
import Users from "../models/Users";
import Accounts from "../models/Accounts";

async function getSettings(accountId: string) {
  const user = await Users.findOne({ accountId });
  const account = await Accounts.findOne({ accountId });

  if (!user || !account) return null;

  return [
    {
      accountId: user.accountId,
      key: "avatar",
      value: "cid_001_athena_commando_f_default",
    },
    {
      accountId: user.accountId,
      key: "avatarBackground",
      value: '["#B4F2FE","#00ACF2","#005679"]',
    },
    {
      accountId: user.accountId,
      key: "appInstalled",
      value: "init",
    },
  ];
}

export default function initRoute(router: Router) {
  const resolveAccountId = (value: unknown): string =>
    String(value || "")
      .split(",")[0]
      .trim();

  // Channels' QueryAvatarInfo uses POST with the token's account; older
  // clients and the admin UI pass accountId explicitly.
  const respond = async (res: any, accountId: string) => {
    const settings = accountId ? await getSettings(accountId) : null;
    return res.json(settings || []);
  };

  router.get("/api/v1/user/setting", async (req, res) => {
    const accountId = resolveAccountId(req.query.accountId || req.query.accountIds);
    return respond(res, accountId);
  });

  router.post("/api/v1/user/setting", async (req, res) => {
    const raw = req.body?.accountId ?? req.body?.accountIds;
    const accountId = resolveAccountId(Array.isArray(raw) ? raw[0] : raw);
    return respond(res, accountId);
  });
}
