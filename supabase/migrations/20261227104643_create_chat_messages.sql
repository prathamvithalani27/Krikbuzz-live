BEGIN;

CREATE TABLE public.chat_messages (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    match_id text NOT NULL REFERENCES public.matches (id),
    user_id integer NOT NULL REFERENCES public.users (id),
    text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500 AND text ~ '[^[:space:]]'),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_messages_match_history_idx ON public.chat_messages (match_id, created_at DESC, id DESC);
CREATE INDEX chat_messages_user_idx ON public.chat_messages (user_id);

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.chat_messages FROM PUBLIC, anon, authenticated;

COMMIT;
