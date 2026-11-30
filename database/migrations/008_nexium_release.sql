-- Preserve the published Nexium 1.0.0 installer as the current stable release
-- when this schema is migrated to a fresh managed PostgreSQL database.
INSERT INTO launcher_releases
  (channel, version, notes, download_url, sha256, size_bytes, is_current, published_at)
VALUES (
  'stable',
  '1.0.0',
  'Nexium Launcher 1.0.0 for Windows. Discord sign-in, 12.50 build selection and the local Nexium stack.',
  'https://github.com/3xrewindz/nexium-launcher/releases/download/v1.0.0/Nexium-Setup-1.0.0.exe',
  'e7603308e662e53b5d448b6613fc7c059005f09e9ef0368741b3079b0386f8cf',
  149478313,
  true,
  '2026-11-30T01:21:11.212Z'
)
ON CONFLICT DO NOTHING;

UPDATE launcher_releases
   SET is_current = true
 WHERE channel = 'stable'
   AND version = '1.0.0';
