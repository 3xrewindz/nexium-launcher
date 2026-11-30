-- The schema originally seeded a 1.0.0 launcher release with no download URL
-- or digest. A release without a verified artifact cannot be published, so the
-- placeholder is removed; an administrator publishes the real installer from
-- the dashboard after hosting it.

DELETE FROM launcher_releases
WHERE version = '1.0.0' AND download_url = '' AND sha256 = '';
