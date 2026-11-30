/**
 * OGFN backend integration test.
 *
 * Runs against a live backend and a real PostgreSQL database. It creates real
 * accounts (no mocks), authenticates through the real endpoints, reports real
 * Arena matches and verifies persisted state through the public API.
 *
 *   BASE_URL=http://127.0.0.1:5555 node test/api.test.js
 */

const BASE = process.env.BASE_URL || "http://127.0.0.1:5555";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@ogfn.local";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ChangeThisAdminPassword123";
const SERVICE_KEY = process.env.GAME_SERVER_API_KEY || "local_service_key_change_me_1234567890";

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` :: ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
  }
}

async function request(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    signal: AbortSignal.timeout(15000),
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  let body = null;
  const text = await response.text();
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

const suffix = Date.now().toString(36);
const user = {
  email: `player.${suffix}@ogfn.test`,
  username: `Player${suffix.substring(0, 6)}`,
  password: "SeasonX-Test-Password-2026",
};

async function main() {
  console.log(`OGFN backend integration test against ${BASE}\n`);

  console.log("Service health");
  const health = await request("/api/v1/health");
  check("health endpoint returns ok", health.status === 200 && health.body?.ok === true, health.body);
  check("PostgreSQL is reachable", health.body?.database?.ok === true, health.body);

  const site = await request("/api/v1/site");
  check("site configuration loads", site.status === 200 && site.body?.site?.name, site.body);
  check("game build is 10.40.2 / CL-9380822", site.body?.gameBuild?.cl === "9380822", site.body?.gameBuild);

  console.log("\nRegistration");
  const registered = await request("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify(user),
  });
  check("registration succeeds", registered.status === 201 && registered.body?.accessToken, registered.body);
  check(
    "registration issues a session cookie for the website",
    String(registered.headers.get("set-cookie") || "").includes("ogfn_refresh="),
    registered.headers.get("set-cookie")
  );

  const duplicate = await request("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify(user),
  });
  check("duplicate registration is rejected", duplicate.status === 409, duplicate.body);

  const weak = await request("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify({ email: `weak.${suffix}@ogfn.test`, username: `Weak${suffix.substring(0, 4)}`, password: "short" }),
  });
  check("weak password is rejected", weak.status === 400, weak.body);

  console.log("\nLogin and sessions");
  const badLogin = await request("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: user.email, password: "wrong-password" }),
  });
  check("wrong password is rejected", badLogin.status === 401, badLogin.body);

  const login = await request("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: user.email, password: user.password, remember: false }),
  });
  check("login succeeds", login.status === 200 && login.body?.accessToken, login.body);

  let accessToken = login.body.accessToken;

  const launcherSession = await request("/api/v1/auth/login", {
    method: "POST",
    headers: { "X-OGFN-Client": "launcher" },
    body: JSON.stringify({ email: user.email, password: user.password, remember: true, client: "launcher" }),
  });
  check("launcher login returns a refresh token", Boolean(launcherSession.body?.refreshToken), launcherSession.body);
  const refreshToken = launcherSession.body.refreshToken;

  const me = await request("/api/v1/auth/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  check("authenticated profile loads", me.status === 200 && me.body?.user?.username === user.username, me.body);
  check("game account id is linked", Boolean(me.body?.user?.accountId), me.body?.user);

  const refreshed = await request("/api/v1/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken, client: "launcher" }),
  });
  check("refresh token rotates", refreshed.status === 200 && refreshed.body?.accessToken, refreshed.body);
  accessToken = refreshed.body.accessToken;

  const replay = await request("/api/v1/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken, client: "launcher" }),
  });
  check("used refresh token cannot be replayed", replay.status === 401, replay.body);

  console.log("\nGame protocol (Fortnite 10.40)");
  const basic = Buffer.from("fortnite:client").toString("base64");
  const gameToken = await request("/account/api/oauth/token", {
    method: "POST",
    headers: { Authorization: `Basic ${basic}` },
    body: JSON.stringify({
      grant_type: "password",
      username: user.email,
      password: user.password,
    }),
  });
  check("game OAuth password grant issues eg1~ token", gameToken.status === 200 && String(gameToken.body?.access_token).startsWith("eg1~"), gameToken.body);

  const gameAccess = gameToken.body?.access_token;
  const verify = await request("/account/api/oauth/verify", {
    headers: { Authorization: `Bearer ${gameAccess}` },
  });
  check("game token verifies", verify.status === 200 && verify.body?.account_id, verify.body);

  const profile = await request(
    `/fortnite/api/game/v2/profile/${verify.body.account_id}/client/QueryProfile?profileId=athena&rvn=-1`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${gameAccess}` },
      body: JSON.stringify({}),
    }
  );
  check(
    "athena profile loads with cosmetics",
    profile.status === 200 && profile.body?.profileChanges?.length > 0,
    profile.body
  );

  const forged = await request(
    "/fortnite/api/game/v2/profile/some-account/client/QueryProfile?profileId=athena&rvn=-1",
    {
      method: "POST",
      headers: { Authorization: "Bearer eg1~forged.token.value" },
      body: JSON.stringify({}),
    }
  );
  check("forged game token is rejected", forged.status === 401, forged.body);

  console.log("\nArena");
  const season = await request("/api/v1/arena/season");
  check("active season loads", season.status === 200 && season.body?.season?.slug, season.body);
  check("season publishes a ruleset", Array.isArray(season.body?.rules?.divisions), season.body);

  const arenaBefore = await request("/api/v1/arena/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  check("arena profile starts at zero", arenaBefore.status === 200 && arenaBefore.body?.profile?.points === 0, arenaBefore.body);

  const matchId = `test-${suffix}-1`;
  const match1 = await request("/api/v1/arena/matches", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ placement: 1, eliminations: 5, playlist: "playlist_defaultsolo", clientMatchId: matchId }),
  });
  check("victory scores 20 placement + 5 elimination", match1.status === 201 && match1.body?.match?.pointsAfter === 25, match1.body);
  check("victory counts as a win", match1.body?.profile?.wins === 1, match1.body);

  const replayMatch = await request("/api/v1/arena/matches", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ placement: 1, eliminations: 5, playlist: "playlist_defaultsolo", clientMatchId: matchId }),
  });
  check("duplicate match id is idempotent", replayMatch.status === 200 && replayMatch.body?.duplicate === true, replayMatch.body);
  check("duplicate match does not award points twice", replayMatch.body?.profile?.points === 25, replayMatch.body);

  const match2 = await request("/api/v1/arena/matches", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ placement: 2, eliminations: 2, playlist: "playlist_defaultsolo" }),
  });
  check("second place adds 16 + 2 points", match2.status === 201 && match2.body?.profile?.points === 43, match2.body);

  const arenaAfter = await request("/api/v1/arena/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  check("arena profile persists points", arenaAfter.body?.profile?.points === 43, arenaAfter.body);
  check("arena match history is stored", arenaAfter.body?.recentMatches?.length === 2, arenaAfter.body?.recentMatches);
  check("career stats update", arenaAfter.body?.profile?.kills === 7, arenaAfter.body);

  const board = await request("/api/v1/leaderboards/arena?limit=50");
  const entry = (board.body?.entries || []).find((item) => item.username === user.username);
  check("leaderboard lists the player", Boolean(entry) && entry.points === 43, board.body?.entries?.slice(0, 3));

  const player = await request(`/api/v1/players/${encodeURIComponent(user.username)}`);
  check("public player profile loads", player.status === 200 && player.body?.player?.username === user.username, player.body);
  check("public profile includes arena data", player.body?.arena?.profile?.points === 43, player.body?.arena);

  const serviceReport = await request("/api/v1/arena/matches", {
    method: "POST",
    headers: { "X-OGFN-Service-Key": SERVICE_KEY },
    body: JSON.stringify({
      accountId: verify.body.account_id,
      placement: 10,
      eliminations: 1,
      playlist: "playlist_defaultsolo",
    }),
  });
  check("trusted game service can report a match", serviceReport.status === 201 && serviceReport.body?.match?.pointsAfter === 49, serviceReport.body);

  console.log("\nAdmin");
  const adminLogin = await request("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  check("bootstrap administrator can sign in", adminLogin.status === 200 && adminLogin.body?.user?.role === "admin", adminLogin.body);
  const adminToken = adminLogin.body?.accessToken;

  const forbidden = await request("/api/v1/admin/overview", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  check("players cannot access admin API", forbidden.status === 403, forbidden.body);

  const overview = await request("/api/v1/admin/overview", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  check("admin overview loads", overview.status === 200 && overview.body?.users >= 2, overview.body);

  const news = await request("/api/v1/admin/news", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      title: `Integration test ${suffix}`,
      excerpt: "Created by the automated test.",
      body_md: "# Test\n\nThis post is created and removed by the test suite.",
      category: "test",
    }),
  });
  check("admin can publish news", news.status === 201 && news.body?.post?.slug, news.body);

  const publicNews = await request(`/api/v1/news/${news.body.post.slug}`);
  check("published news is public", publicNews.status === 200 && publicNews.body?.post?.title?.includes(suffix), publicNews.body);

  const updated = await request(`/api/v1/admin/news/${news.body.post.id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ isPublished: false }),
  });
  check("admin can unpublish news", updated.status === 200 && updated.body?.post?.is_published === false, updated.body);

  const hidden = await request(`/api/v1/news/${news.body.post.slug}`);
  check("unpublished news is hidden", hidden.status === 404, hidden.body);

  const deleted = await request(`/api/v1/admin/news/${news.body.post.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  check("admin can delete news", deleted.status === 200, deleted.body);

  const ban = await request(`/api/v1/admin/users/${me.body.user.id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ banned: true, banReason: "automated test" }),
  });
  check("admin can ban a player", ban.status === 200 && ban.body?.user?.banned === true, ban.body);

  const bannedLogin = await request("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  check("banned player cannot sign in", bannedLogin.status === 403, bannedLogin.body);

  const unban = await request(`/api/v1/admin/users/${me.body.user.id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ banned: false }),
  });
  check("admin can unban a player", unban.status === 200 && unban.body?.user?.banned === false, unban.body);

  console.log("\nLauncher and operations");
  const launcherConfig = await request("/api/v1/launcher/config");
  check("launcher config loads", launcherConfig.status === 200 && launcherConfig.body?.gameBuild?.cl === "9380822", launcherConfig.body);
  check("launcher config publishes public endpoints", Boolean(launcherConfig.body?.apiBase), launcherConfig.body);

  const launcherLogin = await request("/api/v1/auth/login", {
    method: "POST",
    headers: { "X-OGFN-Client": "launcher" },
    body: JSON.stringify({ email: user.email, password: user.password, remember: true, client: "launcher" }),
  });
  check("launcher login returns a refresh token", launcherLogin.status === 200 && launcherLogin.body?.refreshToken, launcherLogin.body);

  const launcherToken = launcherLogin.body.accessToken;
  const heartbeat = await request("/api/v1/launcher/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${launcherToken}` },
    body: JSON.stringify({
      sessionKey: `listen-${suffix}`,
      name: "Test session",
      playlist: "playlist_defaultsolo",
      region: "NAE",
      players: 1,
      maxPlayers: 100,
      address: "127.0.0.1",
      port: 7777,
    }),
  });
  check("launcher session heartbeat is stored", heartbeat.status === 200 && heartbeat.body?.session?.session_key, heartbeat.body);

  const servers = await request("/api/v1/servers");
  check("server list shows the live session", (servers.body?.servers || []).some((s) => s.session_key === `listen-${suffix}`), servers.body);

  const errorReport = await request("/api/v1/launcher/errors", {
    method: "POST",
    headers: { Authorization: `Bearer ${launcherToken}` },
    body: JSON.stringify({
      message: "Automated test error report",
      stack: "Error: test\n  at test",
      appVersion: "1.0.0",
      source: "launcher",
      metadata: { test: true },
    }),
  });
  check("launcher error report is stored", errorReport.status === 201 && errorReport.body?.report?.id, errorReport.body);

  const errors = await request("/api/v1/admin/errors", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  check("admin sees error reports", errors.status === 200 && (errors.body?.reports || []).length >= 1, errors.body);

  const status = await request("/api/v1/status");
  check("status endpoint reports online", status.status === 200 && status.body?.status === "online", status.body);
  check("status counts registered players", status.body?.registeredPlayers >= 2, status.body);

  console.log("\nFriends and parties");
  const friendRequest = await request("/api/v1/friends/request", {
    method: "POST",
    headers: { Authorization: `Bearer ${launcherToken}` },
    body: JSON.stringify({ username: "Admin" }),
  });
  check("friend request is accepted by the API", [201, 409].includes(friendRequest.status), friendRequest.body);

  const friends = await request("/api/v1/friends", {
    headers: { Authorization: `Bearer ${launcherToken}` },
  });
  check(
    "friend graph loads",
    friends.status === 200 && (friends.body?.outgoing?.length > 0 || friends.body?.accepted?.length > 0),
    friends.body
  );

  const party = await request("/api/v1/parties", {
    method: "POST",
    headers: { Authorization: `Bearer ${launcherToken}` },
    body: JSON.stringify({ playlist: "playlist_defaultsolo", region: "NAE", maxSize: 4 }),
  });
  check("party can be created", party.status === 201 && party.body?.party?.code, party.body);

  const partyMe = await request("/api/v1/parties/me", {
    headers: { Authorization: `Bearer ${launcherToken}` },
  });
  check("party membership persists", partyMe.body?.party?.code === party.body.party.code, partyMe.body);

  console.log("\nArena season reset");
  const rotate = await request("/api/v1/admin/arena/rotate", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ slug: `season-x-${suffix}`, name: `Season X test ${suffix}` }),
  });
  check("admin can open a new season", rotate.status === 201 && rotate.body?.season?.is_active === true, rotate.body);

  const resetArena = await request("/api/v1/arena/me", {
    headers: { Authorization: `Bearer ${launcherToken}` },
  });
  check("new season starts players at zero", resetArena.body?.profile?.points === 0, resetArena.body);

  const archiveCheck = await request("/api/v1/leaderboards/arena?limit=5");
  check(
    "new season leaderboard has no scored matches",
    (archiveCheck.body?.entries || []).every((entry) => entry.points === 0),
    archiveCheck.body
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log("Failures:", failures.join(", "));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Test run crashed:", error);
  process.exitCode = 1;
});
