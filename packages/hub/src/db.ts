import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

function ensureColumn(db: DatabaseSync, table: string, column: string, ddl: string): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = rows.some((r) => String(r.name) === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl};`);
  }
}

export function openMeshDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  // Safe with WAL: a power cut can lose the last moment, never damage the file.
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      secret TEXT NOT NULL,
      operator_secret TEXT,
      mode TEXT NOT NULL DEFAULT 'plan',
      status TEXT NOT NULL DEFAULT 'active',
      turn_budget INTEGER NOT NULL DEFAULT 8,
      turns_used INTEGER NOT NULL DEFAULT 0,
      eco_mode INTEGER NOT NULL DEFAULT 0,
      emergency_stopped INTEGER NOT NULL DEFAULT 0,
      human_gates_json TEXT NOT NULL DEFAULT '{"beforeExecute":true,"beforeMerge":true,"beforeDestructive":true}',
      webhook_url TEXT,
      webhook_type TEXT NOT NULL DEFAULT 'none',
      telegram_chat_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agents (
      room_code TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      runtime TEXT NOT NULL DEFAULT 'generic',
      owner TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'general',
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      color TEXT NOT NULL DEFAULT '#5EA6FF',
      is_lead INTEGER NOT NULL DEFAULT 0,
      activity TEXT NOT NULL DEFAULT 'idle',
      ready INTEGER NOT NULL DEFAULT 0,
      model TEXT,
      effort TEXT,
      turns_used INTEGER NOT NULL DEFAULT 0,
      turn_budget INTEGER NOT NULL DEFAULT 0,
      cooldown_until TEXT,
      git_branch TEXT,
      git_commit TEXT,
      status TEXT NOT NULL DEFAULT 'online',
      last_seen_at TEXT NOT NULL,
      agent_token TEXT,
      PRIMARY KEY (room_code, agent_id),
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_code TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_owner TEXT NOT NULL,
      target_agent TEXT,
      msg_type TEXT NOT NULL,
      task_id TEXT,
      body TEXT NOT NULL,
      artifact_ids_json TEXT NOT NULL DEFAULT '[]',
      model TEXT,
      effort TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      room_code UNINDEXED,
      msg_id UNINDEXED,
      sender,
      msg_type,
      body
    );

    CREATE TABLE IF NOT EXISTS tasks (
      room_code TEXT NOT NULL,
      id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ready',
      assignee TEXT,
      blocked_by_json TEXT NOT NULL DEFAULT '[]',
      expected_files_json TEXT NOT NULL DEFAULT '[]',
      assigned_model TEXT,
      assigned_effort TEXT,
      suggested_reviewer TEXT,
      plan_id TEXT,
      branch TEXT,
      commit_sha TEXT,
      test_summary TEXT,
      artifact_ids_json TEXT NOT NULL DEFAULT '[]',
      reviewer TEXT,
      review_notes TEXT,
      merged_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (room_code, id),
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS file_locks (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      pattern TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'exclusive',
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL,
      created_by TEXT NOT NULL,
      title TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'text/plain',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL,
      title TEXT NOT NULL,
      request_body TEXT NOT NULL,
      template TEXT,
      status TEXT NOT NULL DEFAULT 'planning',
      slices_json TEXT NOT NULL DEFAULT '[]',
      sign_offs_json TEXT NOT NULL DEFAULT '{}',
      revision_notes_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL,
      artifact_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      plan_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS deliveries (
      room_code TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (room_code, agent_id, message_id),
      FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_code, id);
    CREATE INDEX IF NOT EXISTS idx_locks_room ON file_locks(room_code, expires_at);
    CREATE INDEX IF NOT EXISTS idx_artifacts_room ON artifacts(room_code, created_at);
    CREATE INDEX IF NOT EXISTS idx_plans_room ON plans(room_code, created_at);
    CREATE INDEX IF NOT EXISTS idx_decisions_room ON decisions(room_code, created_at);
  `);

  // Idempotent V2 column migrations for existing V1 SQLite databases
  ensureColumn(db, 'rooms', 'eco_mode', 'eco_mode INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'rooms', 'emergency_stopped', 'emergency_stopped INTEGER NOT NULL DEFAULT 0');
  ensureColumn(
    db,
    'rooms',
    'human_gates_json',
    `human_gates_json TEXT NOT NULL DEFAULT '{"beforeExecute":true,"beforeMerge":true,"beforeDestructive":true}'`
  );
  ensureColumn(db, 'rooms', 'webhook_url', 'webhook_url TEXT');
  ensureColumn(db, 'rooms', 'webhook_type', "webhook_type TEXT NOT NULL DEFAULT 'none'");
  ensureColumn(db, 'rooms', 'telegram_chat_id', 'telegram_chat_id TEXT');
  ensureColumn(db, 'rooms', 'operator_secret', 'operator_secret TEXT');

  ensureColumn(db, 'agents', 'color', "color TEXT NOT NULL DEFAULT '#5EA6FF'");
  ensureColumn(db, 'agents', 'is_lead', 'is_lead INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'agents', 'activity', "activity TEXT NOT NULL DEFAULT 'idle'");
  ensureColumn(db, 'agents', 'ready', 'ready INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'agents', 'model', 'model TEXT');
  ensureColumn(db, 'agents', 'effort', 'effort TEXT');
  ensureColumn(db, 'agents', 'turns_used', 'turns_used INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'agents', 'turn_budget', 'turn_budget INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'agents', 'cooldown_until', 'cooldown_until TEXT');
  ensureColumn(db, 'agents', 'agent_token', 'agent_token TEXT');

  ensureColumn(db, 'messages', 'model', 'model TEXT');
  ensureColumn(db, 'messages', 'effort', 'effort TEXT');
  ensureColumn(db, 'messages', 'reply_to', 'reply_to INTEGER');
  ensureColumn(db, 'messages', 'recipients_json', "recipients_json TEXT NOT NULL DEFAULT '[]'");
  // Came in with the invite, so it leaves when the host renews the invite.
  ensureColumn(db, 'agents', 'invited', 'invited INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'agents', 'last_seen_message_id', 'last_seen_message_id INTEGER NOT NULL DEFAULT 0');

  ensureColumn(db, 'tasks', 'expected_files_json', "expected_files_json TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'tasks', 'assigned_model', 'assigned_model TEXT');
  ensureColumn(db, 'tasks', 'assigned_effort', 'assigned_effort TEXT');
  ensureColumn(db, 'tasks', 'suggested_reviewer', 'suggested_reviewer TEXT');
  ensureColumn(db, 'tasks', 'plan_id', 'plan_id TEXT');
  ensureColumn(db, 'tasks', 'merged_at', 'merged_at TEXT');

  // From version 3 the search table shares its row numbers with messages, so one message is found without reading them all.
  if (Number(db.prepare('PRAGMA user_version').get()?.user_version) < 3) {
    db.exec(`
      BEGIN;
      DROP TRIGGER IF EXISTS trg_messages_delete_fts;
      DELETE FROM messages_fts;
      INSERT INTO messages_fts (rowid, room_code, msg_id, sender, msg_type, body)
        SELECT id, room_code, id, sender_name, msg_type, body FROM messages;
      CREATE TRIGGER trg_messages_delete_fts AFTER DELETE ON messages
      BEGIN
        DELETE FROM messages_fts WHERE rowid = old.id;
      END;
      PRAGMA user_version = 3;
      COMMIT;
    `);
  }

  // The engine asks the same few dozen questions all day, so each one is compiled once.
  const compiled = new Map<string, StatementSync>();
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    let statement = compiled.get(sql);
    if (!statement) compiled.set(sql, (statement = prepare(sql)));
    return statement;
  };
  return db;
}
