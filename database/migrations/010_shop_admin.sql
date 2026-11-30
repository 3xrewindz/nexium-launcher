-- Admin-managed item shop. The game backend reads the single published
-- rotation, so changing a price here changes the in-game catalog.
CREATE TABLE IF NOT EXISTS shop_rotations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL DEFAULT 'Nexium Item Shop',
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  revision        integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  notes           text NOT NULL DEFAULT '',
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  published_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS shop_rotations_one_published
  ON shop_rotations(status) WHERE status = 'published';

CREATE UNIQUE INDEX IF NOT EXISTS shop_rotations_one_draft
  ON shop_rotations(status) WHERE status = 'draft';

CREATE TABLE IF NOT EXISTS shop_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rotation_id     uuid NOT NULL REFERENCES shop_rotations(id) ON DELETE CASCADE,
  template_id     text NOT NULL CHECK (template_id ~ '^Athena(Character|Backpack|Pickaxe|Glider|Dance|ItemWrap):[A-Za-z0-9_]+$'),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  item_type       text NOT NULL,
  rarity          text NOT NULL DEFAULT 'common',
  section         text NOT NULL CHECK (section IN ('daily', 'weekly')),
  price           integer NOT NULL CHECK (price >= 0 AND price <= 1000000),
  sort_order      integer NOT NULL DEFAULT 0,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rotation_id, template_id)
);

CREATE INDEX IF NOT EXISTS shop_items_rotation_order
  ON shop_items(rotation_id, section, sort_order, name);

CREATE TABLE IF NOT EXISTS shop_rotation_events (
  id              bigserial PRIMARY KEY,
  rotation_id     uuid REFERENCES shop_rotations(id) ON DELETE SET NULL,
  actor_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  action          text NOT NULL,
  details         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Start with the catalog that was already live, so publishing the first
-- draft never empties the in-game shop.
DO $$
DECLARE
  rotation_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM shop_rotations) THEN
    INSERT INTO shop_rotations (title, status, revision, notes, published_at)
    VALUES ('Nexium Item Shop', 'published', 1, 'Seeded from the live 12.50 catalog', now())
    RETURNING id INTO rotation_id;

    INSERT INTO shop_items (rotation_id, template_id, name, item_type, rarity, section, price, sort_order, metadata)
    VALUES
      (rotation_id, 'AthenaCharacter:CID_465_Athena_Commando_M_PuffyVest', 'Gage', 'outfit', 'uncommon', 'weekly', 800, 1, '{"offerId":"wl7pm4axf9b","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_CID_465_Athena_Commando_M_PuffyVest.DA_Featured_CID_465_Athena_Commando_M_PuffyVest","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaPickaxe:Pickaxe_ID_108_PumpkinSlice', 'Carver', 'pickaxe', 'rare', 'weekly', 800, 2, '{"offerId":"1xof8t0l1us","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_Pickaxe_ID_108_PumpkinSlice.DA_Featured_Pickaxe_ID_108_PumpkinSlice","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaCharacter:CID_331_Athena_Commando_M_Taxi', 'Cabbie', 'outfit', 'uncommon', 'weekly', 800, 3, '{"offerId":"b4k7obt6aks","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_CID_331_Athena_Commando_M_Taxi.DA_Featured_CID_331_Athena_Commando_M_Taxi","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaCharacter:CID_310_Athena_Commando_F_StreetGoth', 'Lace', 'outfit', 'epic', 'weekly', 1500, 4, '{"offerId":"k5a2s3b05mq","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_CID_310_Athena_Commando_F_StreetGoth.DA_Featured_CID_310_Athena_Commando_F_StreetGoth","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaDance:EID_Intensity', 'Intensity', 'emote', 'epic', 'weekly', 800, 5, '{"offerId":"drcrbel290e","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_EID_Intensity.DA_Featured_EID_Intensity","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaPickaxe:Pickaxe_ID_082_SushiChef', 'Filet Axe', 'pickaxe', 'rare', 'daily', 800, 1, '{"offerId":"7ohqcs3elts","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_Pickaxe_ID_082_SushiChef.DA_Featured_Pickaxe_ID_082_SushiChef","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaDance:EID_TapShuffle', 'Hootenanny', 'emote', 'rare', 'daily', 500, 2, '{"offerId":"54u95gyd24g","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_EID_TapShuffle.DA_Featured_EID_TapShuffle","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaDance:EID_RockGuitar', 'Rock Out', 'emote', 'epic', 'daily', 800, 3, '{"offerId":"bdfiwsbmbyu","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_EID_RockGuitar.DA_Featured_EID_RockGuitar","metaInfo":[{"key":"SectionId","value":"Featured"},{"key":"TileSize","value":"Normal"}]}'),
      (rotation_id, 'AthenaGlider:Glider_ID_111_MilitaryFashion', 'Diverge', 'glider', 'rare', 'daily', 800, 4, '{"offerId":"c9ontk3pkxc","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_Glider_ID_111_MilitaryFashion.DA_Featured_Glider_ID_111_MilitaryFashion","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaGlider:Glider_ID_020_Fighter', 'Fighter Kite', 'glider', 'uncommon', 'daily', 500, 5, '{"offerId":"6c73run06rh","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_Glider_ID_020_Fighter.DA_Featured_Glider_ID_020_Fighter","metaInfo":[{"key":"SectionId","value":"Daily"},{"key":"TileSize","value":"Small"}]}'),
      (rotation_id, 'AthenaGlider:Glider_ID_016_Tactical', 'Carbon', 'glider', 'uncommon', 'daily', 500, 6, '{"offerId":"m8l4ytzsn8","displayAssetPath":"/Game/Catalog/DisplayAssets/DA_Featured_Glider_ID_016_Tactical.DA_Featured_Glider_ID_016_Tactical","metaInfo":[]}');

    INSERT INTO shop_rotation_events (rotation_id, action, details)
    VALUES (rotation_id, 'seeded', '{"source":"shop.json","items":11}'::jsonb);
  END IF;
END $$;
