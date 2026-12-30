-- Planning only. A selection does not reserve a price, budget or dates.
-- An empty selection retains its revision so another device cannot replay a stale edit.
CREATE TABLE campaign_selections (
  campaign_id integer PRIMARY KEY REFERENCES campaigns ON DELETE CASCADE,
  owner_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items)<=20)
);
