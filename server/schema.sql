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
