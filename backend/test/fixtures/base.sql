-- Fixture INSERTs can leave out delivery fields that are unrelated to the case.
ALTER TABLE public.balls
    ALTER COLUMN innings SET DEFAULT 1,
    ALTER COLUMN over_number SET DEFAULT 0,
    ALTER COLUMN ball_in_over SET DEFAULT 1,
    ALTER COLUMN batter SET DEFAULT 'Test batter',
    ALTER COLUMN bowler SET DEFAULT 'Test bowler';

-- Force selected transactions to fail at COMMIT to exercise rollback.
CREATE TABLE wicket_types (name text PRIMARY KEY);
INSERT INTO wicket_types VALUES ('bowled');
ALTER TABLE public.balls ADD CONSTRAINT fixture_wicket_type_fk
    FOREIGN KEY (wicket_type) REFERENCES wicket_types (name) DEFERRABLE INITIALLY DEFERRED;
