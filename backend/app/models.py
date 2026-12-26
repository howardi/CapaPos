from typing import Any, Literal

from pydantic import BaseModel, Field

EntityType = Literal["sale", "serialized_unit", "stock_ledger", "product", "customer", "settings"]
SyncAction = Literal["create", "update", "adjust"]
Role = Literal["cashier", "store_manager", "owner_admin"]


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class SyncEventIn(BaseModel):
    client_event_id: str = Field(min_length=8, max_length=64)
    entity_type: EntityType
    action: SyncAction
    payload: dict[str, Any]
    created_at: str


class SyncPushIn(BaseModel):
    events: list[SyncEventIn] = Field(default_factory=list, max_length=500)


class SyncPushResult(BaseModel):
    client_event_id: str
    status: Literal["applied", "duplicate", "conflict"]
    message: str = ""


class SyncPushOut(BaseModel):
    results: list[SyncPushResult]
    server_time: str


class UserCreate(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    display_name: str = Field(min_length=1, max_length=128)
    role: Role
    password: str = Field(min_length=6, max_length=128)
    pin: str = Field(min_length=4, max_length=6)


class UserUpdate(BaseModel):
    display_name: str | None = None
    role: Role | None = None
    password: str | None = Field(default=None, min_length=6, max_length=128)
    pin: str | None = Field(default=None, min_length=4, max_length=6)
    active: bool | None = None


class StoreSettings(BaseModel):
    store_name: str = Field(default="My Store", max_length=128)
    logo: str = Field(default="", max_length=500_000)
    address: str = Field(default="", max_length=256)
    phone: str = Field(default="", max_length=64)
    currency_symbol: str = Field(default="₦", max_length=8)
    receipt_footer: str = Field(default="", max_length=512)
    warranty_terms: str = Field(default="", max_length=512)
    branch_name: str = Field(default="Main Branch", max_length=128)
    branch_id: str = Field(default="MAIN", max_length=32)
