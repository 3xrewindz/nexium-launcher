-- Season X matchmaking only accepts playlists that exist in the Servers
-- collection. OGFN runs in listen-server mode: the game client hosts the match
-- locally while every service call goes to this backend. 127.0.0.1 is therefore
-- the correct game-server address for each client, not an exposed public host.
-- A real dedicated server would be registered with its public address instead
-- (see documentation/LIMITATIONS.md).

BEGIN;

INSERT INTO game_documents (collection, id, data)
SELECT
  'Servers',
  'listen-' || region || '-' || playlist,
  jsonb_build_object(
    '_id', 'listen-' || region || '-' || playlist,
    'sessionId', 'listen-' || region || '-' || playlist,
    'serverAddress', '127.0.0.1',
    'serverPort', '7777',
    'buildId', '++Fortnite+Release-10.40-CL-9380822-Windows',
    'isMatchJoinable', true,
    'region', region,
    'playlist', playlist,
    'playerCount', 0,
    'maxPlayerAmount', 100,
    'customKey', 'NONE'
  )
FROM (VALUES ('NAE'), ('EU')) AS regions(region)
CROSS JOIN (
  VALUES
    ('playlist_defaultsolo'),
    ('playlist_defaultduo'),
    ('playlist_defaultsquad'),
    ('playlist_showdownalt_solo'),
    ('playlist_showdownalt_duo'),
    ('playlist_showdownalt_squad')
) AS playlists(playlist)
ON CONFLICT (collection, id) DO NOTHING;

COMMIT;
