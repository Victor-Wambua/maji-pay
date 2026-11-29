import { actorId, actorLabel, type Actor, type Ctx } from './context.ts';
import { sha256Hex } from './crypto.ts';

const GENESIS = '0'.repeat(64);

/**
 * Appends one line to the audit log. Each line carries the hash of the one before it, so an edit made behind the
 * application's back (straight in the database file) breaks the chain and `verifyAuditChain` says where.
 * Details hold ids and amounts, never a phone number, a PIN or a token.
 */
export function audit(
  ctx: Ctx,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: number | null,
  detail: Record<string, unknown> = {},
): void {
  const prev =
    ctx.db.one<{ hash: string }>('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1')?.hash ?? GENESIS;
  const at = ctx.clock.now();
  const json = JSON.stringify(detail);
  const hash = sha256Hex([prev, at, actorLabel(actor), action, entityType, entityId ?? '', json].join('|'));
  ctx.db.run(
    `INSERT INTO audit_log (at, actor_kind, actor_id, actor_name, action, entity_type, entity_id, detail, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    at,
    actor.kind,
    actorId(actor),
    actor.name,
    action,
    entityType,
    entityId,
    json,
    prev,
    hash,
  );
}

/** Recomputes the chain. Returns the id of the first line that does not match, or null when it is intact. */
export function verifyAuditChain(ctx: Ctx): number | null {
  let prev = GENESIS;
  const rows = ctx.db.all<{
    id: number;
    at: number;
    actor_kind: string;
    actor_name: string;
    action: string;
    entity_type: string;
    entity_id: number | null;
    detail: string;
    prev_hash: string;
    hash: string;
  }>('SELECT * FROM audit_log ORDER BY id');
  for (const r of rows) {
    const label = r.actor_kind === 'system' ? 'system' : `${r.actor_kind}:${r.actor_name}`;
    const expect = sha256Hex(
      [prev, r.at, label, r.action, r.entity_type, r.entity_id ?? '', r.detail].join('|'),
    );
    if (r.prev_hash !== prev || r.hash !== expect) return r.id;
    prev = r.hash;
  }
  return null;
}
