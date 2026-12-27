BEGIN;

CREATE TABLE public.users (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.matches (
    id text PRIMARY KEY,
    title text NOT NULL,
    team_a text NOT NULL,
    team_b text NOT NULL,
    status text NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
    cycle_id integer NOT NULL DEFAULT 1,
    last_seq integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.balls (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    match_id text NOT NULL REFERENCES public.matches (id),
    cycle_id integer NOT NULL,
    seq integer NOT NULL CHECK (seq > 0),
    innings integer NOT NULL CHECK (innings IN (1, 2)),
    over_number integer NOT NULL CHECK (over_number >= 0),
    ball_in_over integer NOT NULL CHECK (ball_in_over BETWEEN 1 AND 6),
    batter text NOT NULL,
    bowler text NOT NULL,
    runs_batter integer NOT NULL DEFAULT 0 CHECK (runs_batter >= 0),
    runs_extras integer NOT NULL DEFAULT 0 CHECK (runs_extras >= 0),
    extra_type text,
    is_legal boolean NOT NULL DEFAULT true,
    is_wicket boolean NOT NULL DEFAULT false,
    wicket_type text,
    dismissed_player text,
    commentary text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (match_id, seq)
);

CREATE INDEX idx_balls_match_cycle ON public.balls (match_id, cycle_id, innings);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.balls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.users, public.matches, public.balls FROM PUBLIC, anon, authenticated;

COMMIT;
