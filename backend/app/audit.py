from typing import Any

from .security import new_id, now_iso


async def log_audit(
    db,
    actor: dict[str, Any] | None,
    action: str,
    entity_type: str,
    entity_id: str = "",
    before: Any = None,
    after: Any = None,
    reason: str = "",
    tenant_id: str = "",
) -> str:
    """Append an immutable audit entry. Audit log rows are never updated or deleted."""
    doc_id = new_id()
    doc = {
        "_id": doc_id,
        "id": doc_id,
        # Without a tenant stamp the audit trail would be one shared, unscoped pool.
        "tenant_id": tenant_id or (actor or {}).get("tenant_id") or "",
        "actor_id": actor.get("id") if actor else "system",
        "actor_name": (
            (actor.get("display_name") or actor.get("username") or "system") if actor else "system"
        ),
        "action": action,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "before": before,
        "after": after,
        "reason": reason,
        "created_at": now_iso(),
    }
    await db.audit_logs.insert_one(doc)
    return doc_id
