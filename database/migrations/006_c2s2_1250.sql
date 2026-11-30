-- Move existing installs from Fortnite 12.41 (CL-12905909) to the intended
-- 12.50 build (CL-13137020). 005 has already run on live databases, so this
-- brings the stored platform settings and matchmaking build id up to date.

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
      value,
      '{tagline}',
      to_jsonb('Chapter 2 Season 2. 12.50. Rebuilt.'::text),
      true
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

UPDATE game_documents
SET data = jsonb_set(
      data,
      '{buildId}',
      to_jsonb('++Fortnite+Release-12.50-CL-13137020-Windows'::text),
      true
    )
WHERE collection = 'Servers';
