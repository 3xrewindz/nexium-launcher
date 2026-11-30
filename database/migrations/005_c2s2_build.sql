-- Nexium now targets Chapter 2 Season 2 (12.50 / CL-13137020).
-- The original seed rows were written for Season X 10.40; update installs that
-- already applied 001 so the launcher, website and session API agree.

UPDATE platform_settings
SET value = jsonb_build_object(
      'version', '12.50',
      'cl', '13137020',
      'season', 'Chapter 2 Season 2',
      'shippingExe', 'FortniteGame/Binaries/Win64/FortniteClient-Win64-Shipping.exe',
      'launchArgs', jsonb_build_array('-EpicPortal')
    ),
    updated_at = now()
WHERE key = 'game_build';

UPDATE platform_settings
SET value = jsonb_set(
      jsonb_set(value, '{tagline}', to_jsonb('Chapter 2 Season 2. 12.50. Rebuilt.'::text), true),
      '{name}', to_jsonb('Nexium'::text), true
    ),
    updated_at = now()
WHERE key = 'site';

UPDATE platform_settings
SET value = jsonb_set(
      value,
      '{gameBuildNote}',
      to_jsonb('You must supply your own legally obtained Fortnite 12.50 build. No game files are distributed.'::text),
      true
    ),
    updated_at = now()
WHERE key = 'downloads';

-- Matchmaking selects a Servers row by the client's build id. The rows seeded
-- by 002 carry the Season X build id, so a 12.50 client would find nothing.
UPDATE game_documents
SET data = jsonb_set(
      data,
      '{buildId}',
      to_jsonb('++Fortnite+Release-12.50-CL-13137020-Windows'::text),
      true
    )
WHERE collection = 'Servers';
