-- The Arena season was seeded with the original Season X name. Keep the slug
-- (leaderboard rows reference it) but present the current season correctly.

UPDATE arena_seasons
   SET name = 'Chapter 2 Season 2'
 WHERE is_active = true
   AND name = 'Season X';

UPDATE news_posts
   SET title = replace(title, 'Season X', 'Chapter 2 Season 2'),
       excerpt = replace(excerpt, 'Season X', 'Chapter 2 Season 2'),
       body_md = replace(body_md, 'Season X', 'Chapter 2 Season 2')
 WHERE title ILIKE '%Season X%' OR excerpt ILIKE '%Season X%';