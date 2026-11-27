CREATE TABLE IF NOT EXISTS shared_data_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS shared_data_chunks (
  id INTEGER NOT NULL DEFAULT 1,
  chunk_index INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (id, chunk_index),
  FOREIGN KEY (id) REFERENCES shared_data_meta(id) ON DELETE CASCADE
);