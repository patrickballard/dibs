-- Friend challenges: a second human takes the opponent's seat.
-- In a friend match, `address` is the host, `friend` the guest, and bot_picks holds the guest's picks.
-- `opponent` is 'friend'. Each side signs its own lock transaction.

ALTER TABLE matches ADD COLUMN friend TEXT;
ALTER TABLE matches ADD COLUMN friend_lock_sig TEXT;
ALTER TABLE matches ADD COLUMN friend_locked_at INTEGER;
ALTER TABLE matches ADD COLUMN friend_score REAL;
CREATE INDEX matches_by_friend ON matches(friend, created_at);
