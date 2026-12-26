from typing import Any, Literal

from pydantic import BaseModel, Field

EntityType = Literal[
    "sale",
    "serialized_unit",
    "stock_ledger",
    "product",
    "customer",
    "settings",
    "transfer",
    "credit_account",
    "credit_payment",
    "audit_log",
]
SyncAction = Literal["create", "update", "adjust"]
Role = Literal["cashier", "store_manager", "owner_admin", "super_admin"]
TENANT_ROLES = ("cashier", "store_manager", "owner_admin")

PlanName = Literal["trial", "starter", "pro", "enterprise"]
TenantStatus = Literal["active", "suspended", "expired"]


class PlanLimits(BaseModel):
    max_branches: int = Field(default=2, ge=-1)
    max_users: int = Field(default=5, ge=-1)
    max_devices: int = Field(default=500, ge=-1)
    allow_google_sheets: bool = False
    allow_credit_sales: bool = True
    allow_audit_log: bool = True


class TenantPlan(BaseModel):
    plan_name: PlanName = "trial"
    status: TenantStatus = "active"
    limits: PlanLimits = Field(default_factory=PlanLimits)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)
    store_slug: str = Field(default="", max_length=64)


class RegisterRequest(BaseModel):
    business_name: str = Field(min_length=2, max_length=128)
    store_slug: str = Field(default="", max_length=64)
    owner_name: str = Field(min_length=2, max_length=128)
    email: str = Field(min_length=3, max_length=254)
    phone: str = Field(default="", max_length=32)
    password: str = Field(min_length=6, max_length=128)
    default_currency: str = Field(default="NGN", max_length=8)
    main_branch_name: str = Field(default="Main Branch", max_length=128)


class SyncEventIn(BaseModel):
    client_event_id: str = Field(min_length=8, max_length=64)
    entity_type: EntityType
    action: SyncAction
    payload: dict[str, Any]
    created_at: str
    tenant_id: str = Field(default="", max_length=64)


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


class BranchCreate(BaseModel):
    name: str = Field(min_length=2, max_length=128)


class TenantPlanUpdate(BaseModel):
    plan_name: PlanName | None = None
    status: TenantStatus | None = None
    limits: PlanLimits | None = None


class PrintSettings(BaseModel):
    format: Literal["thermal_58mm", "thermal_80mm", "invoice_a4"] = "thermal_58mm"
    auto_print: bool = False
    copies: int = Field(default=1, ge=1, le=5)
    show_logo: bool = True
    show_cashier_name: bool = True
    show_customer_info: bool = True
    show_imei_and_serial: bool = True
    show_warranty_terms: bool = True
    show_qr_code: bool = True
    show_trade_in_details: bool = True
    show_signature_line: bool = True
    margin_mm: int = Field(default=4, ge=0, le=20)
    font_scale: Literal["Compact", "Normal", "Large"] = "Normal"
    header_subtitle: str = Field(default="", max_length=128)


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
    google_sheet_id: str = Field(default="", max_length=256)
    print: PrintSettings = Field(default_factory=PrintSettings)
