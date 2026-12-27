BEGIN;

CREATE TABLE public.predictions (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES public.users (id),
    match_id text NOT NULL REFERENCES public.matches (id),
    cycle_id integer NOT NULL CHECK (cycle_id > 0),
    innings integer NOT NULL CHECK (innings > 0),
    over_number integer NOT NULL CHECK (over_number >= 0),
    bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
    actual_runs integer CHECK (actual_runs >= 0),
    actual_bucket text CHECK (actual_bucket IN ('0-5', '6-10', '11+')),
    points smallint CHECK (points IN (0, 3, 10)),
    status text NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL DEFAULT now(),
    settled_at timestamptz,

    CONSTRAINT predictions_one_per_over UNIQUE (match_id, cycle_id, innings, over_number, user_id),
    CONSTRAINT predictions_settlement_fields CHECK (
        (status = 'pending' AND actual_runs IS NULL AND actual_bucket IS NULL
            AND points IS NULL AND settled_at IS NULL)
        OR
        (status = 'settled' AND actual_runs IS NOT NULL AND actual_bucket IS NOT NULL
            AND points IS NOT NULL AND settled_at IS NOT NULL)
    )
);

CREATE INDEX predictions_user_match_cycle_idx ON public.predictions (user_id, match_id, cycle_id);
CREATE INDEX balls_match_over_idx ON public.balls (match_id, cycle_id, innings, over_number);

-- The Express backend authorizes access using its existing direct database connection.
ALTER TABLE public.predictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.predictions FROM PUBLIC, anon, authenticated;

COMMIT;
