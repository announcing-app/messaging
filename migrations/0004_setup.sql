ALTER TABLE rooms ADD COLUMN setup_hash TEXT;
CREATE UNIQUE INDEX rooms_setup ON rooms (setup_hash) WHERE setup_hash IS NOT NULL;
