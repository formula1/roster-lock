-- ============================================
-- Admin Users Table
-- Stores admin credentials for relay-server management
-- ============================================
CREATE TABLE IF NOT EXISTS admins (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_expires_at TEXT,  -- NULL means no expiration
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_admins_username ON admins(username);

-- Auto-update timestamp trigger
CREATE TRIGGER IF NOT EXISTS update_admin_timestamp
AFTER UPDATE ON admins
BEGIN
  UPDATE admins
  SET updated_at = datetime('now')
  WHERE id = NEW.id;
END;

-- ============================================
-- Matchmakers Table
-- Stores registered matchmaking services
-- ============================================
CREATE TABLE IF NOT EXISTS matchmakers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' 
    CHECK(status IN ('active', 'suspended')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_matchmakers_status ON matchmakers(status);
CREATE INDEX IF NOT EXISTS idx_matchmakers_name ON matchmakers(name);
CREATE INDEX IF NOT EXISTS idx_matchmakers_public_key ON matchmakers(public_key);

-- Auto-update timestamp trigger
CREATE TRIGGER IF NOT EXISTS update_matchmaker_timestamp 
AFTER UPDATE ON matchmakers
BEGIN
  UPDATE matchmakers 
  SET updated_at = datetime('now') 
  WHERE id = NEW.id;
END;

-- ============================================
-- Room Statistics Table
-- Historical record of all rooms
-- ============================================
CREATE TABLE IF NOT EXISTS room_stats (
  room_id TEXT PRIMARY KEY,
  matchmaker_id TEXT NOT NULL,

  full_config_hash TEXT NOT NULL,
  engine_id TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  roster_hash TEXT NOT NULL,
  

  machine_ids TEXT NOT NULL,  -- JSON: ["machine1", "machine2", "machine3"]
  machine_count INTEGER NOT NULL,

  -- The webhook URLs of the game coordinator the room's matchmaker
  -- delegated to (coordinators aren't registered with the relay - see
  -- RoomCoordinator). Recorded for stats only; never the webhook secret.
  -- coordinator_success_url NULL means the matchmaker explicitly opted out
  -- of a game coordinator (coordinator: false) - not "unset"/unknown.
  -- coordinator_failure_url is also NULL for a coordinator that has no
  -- failure webhook.
  coordinator_success_url TEXT,
  coordinator_failure_url TEXT,

  -- Timestamps
  created_at TEXT NOT NULL,
  finished_at TEXT,      -- When all machines finished

  -- Status tracking
  status TEXT NOT NULL
    CHECK(status IN ('active', 'completed', 'failed')),
  failed_reason TEXT,     -- If room failed/errored
  failed_machine TEXT,    -- If room failed, which machine caused it

  -- Metrics
  message_count INTEGER,

  FOREIGN KEY (matchmaker_id) REFERENCES matchmakers(id)
);

CREATE INDEX IF NOT EXISTS idx_room_stats_matchmaker ON room_stats(matchmaker_id);
CREATE INDEX IF NOT EXISTS idx_room_stats_engine ON room_stats(engine_id);
CREATE INDEX IF NOT EXISTS idx_room_stats_status ON room_stats(status);
CREATE INDEX IF NOT EXISTS idx_room_stats_created ON room_stats(created_at);
CREATE INDEX IF NOT EXISTS idx_room_stats_completed ON room_stats(finished_at);

-- ============================================
-- Example Queries
-- ============================================

-- Get active rooms count
-- SELECT COUNT(*) FROM room_stats WHERE status = 'active';

-- Get matchmaker performance
-- SELECT 
--   matchmaker_id,
--   COUNT(*) as total_rooms,
--   AVG(CASE 
--     WHEN completed_at IS NOT NULL 
--     THEN (julianday(completed_at) - julianday(created_at)) * 86400
--   END) as avg_lifetime_seconds
-- FROM room_stats
-- GROUP BY matchmaker_id;

-- Get recent successful rooms
-- SELECT * FROM room_stats 
-- WHERE status = 'completed' 
-- ORDER BY completed_at DESC 
-- LIMIT 10;

-- Example query to get machine stats:
-- SELECT
--   machine_id,
--   COUNT(*) as total_games,
--   SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_games,
--   AVG(message_count) as avg_messages
-- FROM room_stats, json_each(machine_ids)
-- WHERE json_each.value = 'target_machine_id'
-- GROUP BY machine_id;
