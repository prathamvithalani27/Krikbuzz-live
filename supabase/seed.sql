-- Safe to repeat. This leaves an existing demo's scores and cursor intact.
INSERT INTO public.matches (id, title, team_a, team_b)
VALUES ('demo', 'Demo Match', 'Team A', 'Team B')
ON CONFLICT (id) DO NOTHING;
