-- Nexium rebrand for databases created by the previous project name.
-- Only the untouched default branding is changed; operator customisations and
-- every user/account row are left alone.

BEGIN;

UPDATE platform_settings
   SET value = jsonb_set(value, '{name}', to_jsonb('Nexium Season X'::text), true),
       updated_at = now()
 WHERE key = 'site'
   AND value->>'name' = 'OGFN Season X';

UPDATE news_posts
   SET title = 'Welcome to Nexium Season X',
       excerpt = replace(excerpt, 'OGFN', 'Nexium'),
       body_md = replace(body_md, 'OGFN', 'Nexium')
 WHERE slug = 'welcome-to-ogfn-season-x'
   AND title = 'Welcome to OGFN Season X';

UPDATE news_posts
   SET body_md = replace(body_md, 'OGFN does not distribute Fortnite', 'Nexium does not distribute Fortnite')
 WHERE slug = 'launcher-security'
   AND body_md LIKE '%OGFN does not distribute Fortnite%';

COMMIT;
