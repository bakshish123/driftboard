import { randomUUID } from 'node:crypto';
import type { Registers } from '@driftboard/core';
import pg from 'pg';

export interface StoredShape {
  id: string;
  registers: Registers;
  rev: number;
}

export interface StoredBoard {
  /** Identifies this copy of the board. Revisions only mean something within one epoch. */
  epoch: string;
  shapes: StoredShape[];
}

export interface Storage {
  load(board: string): Promise<StoredBoard>;
  save(board: string, shapes: StoredShape[]): Promise<void>;
  close(): Promise<void>;
}

/**
 * Used without DATABASE_URL. Boards vanish on restart, but each browser keeps its own copy:
 * the new epoch makes returning clients send theirs, and the board is back.
 */
export class MemoryStorage implements Storage {
  private readonly boards = new Map<string, { epoch: string; shapes: Map<string, StoredShape> }>();

  async load(id: string): Promise<StoredBoard> {
    let board = this.boards.get(id);
    if (!board) this.boards.set(id, (board = { epoch: randomUUID(), shapes: new Map() }));
    return { epoch: board.epoch, shapes: [...board.shapes.values()] };
  }

  async save(id: string, shapes: StoredShape[]): Promise<void> {
    const board = this.boards.get(id);
    for (const shape of shapes) board?.shapes.set(shape.id, shape);
  }

  async close(): Promise<void> {}
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS boards (
  id         TEXT PRIMARY KEY,
  epoch      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shapes (
  board     TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
  id        TEXT NOT NULL,
  registers JSONB NOT NULL,
  rev       BIGINT NOT NULL,
  PRIMARY KEY (board, id)
);`;

export class PostgresStorage implements Storage {
  private constructor(private readonly pool: pg.Pool) {}

  static async open(url: string): Promise<PostgresStorage> {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    pool.on('error', (error) => console.error('Idle database connection failed', error));
    await pool.query(SCHEMA);
    return new PostgresStorage(pool);
  }

  async load(id: string): Promise<StoredBoard> {
    // The no-op update makes RETURNING give the existing row when there is one.
    const board = await this.pool.query<{ epoch: string }>(
      `INSERT INTO boards (id, epoch) VALUES ($1, $2)
       ON CONFLICT (id) DO UPDATE SET id = excluded.id RETURNING epoch`,
      [id, randomUUID()],
    );
    const shapes = await this.pool.query<{ id: string; registers: Registers; rev: string }>(
      'SELECT id, registers, rev FROM shapes WHERE board = $1',
      [id],
    );
    return { epoch: board.rows[0]!.epoch, shapes: shapes.rows.map((s) => ({ ...s, rev: Number(s.rev) })) };
  }

  async save(board: string, shapes: StoredShape[]): Promise<void> {
    await this.pool.query(
      `INSERT INTO shapes (board, id, registers, rev)
       SELECT $1, s.id, s.registers, s.rev
       FROM jsonb_to_recordset($2::jsonb) AS s (id TEXT, registers JSONB, rev BIGINT)
       ON CONFLICT (board, id) DO UPDATE SET registers = excluded.registers, rev = excluded.rev`,
      [board, JSON.stringify(shapes)],
    );
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
