package workspace

// Retained for compatibility with older workspace migrations. Live grants are
// never loaded from the database.
const agentAccessSchema = `
CREATE TABLE agent_access (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
INSERT INTO agent_access VALUES (1, 0);
PRAGMA user_version = 6;
`
