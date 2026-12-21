CREATE TABLE IF NOT EXISTS aps_board (
    name text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    model jsonb NOT NULL,
    published jsonb
);

CREATE TABLE IF NOT EXISTS aps_proposal (
    id uuid PRIMARY KEY,
    board text NOT NULL REFERENCES aps_board(name),
    basis bigint NOT NULL,
    actor text NOT NULL,
    parameters jsonb NOT NULL,
    solution jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE IF NOT EXISTS aps_history (
    board text NOT NULL REFERENCES aps_board(name),
    revision bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('calendar','publish')),
    actor text NOT NULL,
    reason text NOT NULL,
    proposal uuid REFERENCES aps_proposal(id),
    stops jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT current_timestamp,
    PRIMARY KEY (board, revision),
    UNIQUE (proposal)
);

-- Append-only manufacturing journal. Each revision is a single accepted command.
CREATE TABLE IF NOT EXISTS aps_workshop (
    name text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
INSERT INTO aps_workshop(name) VALUES ('demo'),('ready'),('blank'),('line'),('service'),('cutting'),('cutcost'),('mrp'),('delivery'),('dispatch'),('staff'),('workforce'),('revisions'),('lifecycle') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS aps_event (
    workshop text NOT NULL REFERENCES aps_workshop(name),
    revision bigint NOT NULL CHECK (revision > 0),
    request_id uuid NOT NULL,
    actor text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    command jsonb NOT NULL,
    PRIMARY KEY (workshop, revision),
    UNIQUE (workshop, request_id)
);

-- Bind new baseline decisions to the calculation that actually accepted them.
-- Existing event payloads, including idempotent request comparisons, stay intact.
CREATE TABLE IF NOT EXISTS aps_issue_calculation (
    workshop text NOT NULL,
    revision bigint NOT NULL,
    calculation jsonb NOT NULL,
    PRIMARY KEY (workshop, revision),
    FOREIGN KEY (workshop, revision) REFERENCES aps_event(workshop, revision)
);
