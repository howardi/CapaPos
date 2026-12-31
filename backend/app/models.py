from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

EntityType = Literal[
    "sale",
    "sale_signature",
    "sale_delivery",
    "serialized_unit",
    "stock_ledger",
    "product",
    "customer",
    "settings",
    "transfer",
    "credit_account",
    "credit_payment",
    "vendor_credit",
    "vendor_credit_payment",
    "creditor_payment",
    "audit_log",
    "repair_ticket",
    "supplier",
    "purchase_order",
    "expense",
    "cash_drawer_shift",
    "warranty_claim",
    "rider",
]
SyncAction = Literal["create", "update", "adjust"]
Role = Literal["cashier", "store_manager", "owner_admin"]

# How deep a sync payload may nest. Mongo itself stops at 100 levels; a sync record never
# needs more than a handful, and a bound here is what keeps a hostile body from turning the
# validator into a recursion cost.
_MAX_PAYLOAD_DEPTH = 12

# Rough byte budget for one event's payload, tallied during the same walk that looks for
# operators. Mongo refuses a document over 16 MB, and 500 events sharing no ceiling at all
# turns one batch into a reservation against server memory. The heaviest record the app
# genuinely sends is a sale carrying every line item and trade-in unit.
_MAX_PAYLOAD_UNITS = 200_000

# The pad compresses to 40KB before it is queued, so anything longer than the base64 of that is not a
# signature the app produced. Bounding it here is what stops a hostile client from parking megabytes of
# arbitrary image on every sale document. It lives beside the payload guards because the sync push and
# the public remote-signing page enforce the same ceiling — a customer signing on their own phone must
# never get a looser limit than a till.
MAX_SIGNATURE_CHARS = 45_000

# What the canvas actually draws. A bare `data:image/` test still admits SVG, which is markup rather
# than pixels, so a signature is accepted only as one of the raster types a browser can encode.
SIGNATURE_IMAGE_PREFIXES = ("data:image/png", "data:image/webp", "data:image/jpeg")


def already_signed(doc: dict[str, Any] | None) -> bool:
    """Whether a receipt carries an acceptance mark: a drawn image, or a typed name instead of one.

    Both public signing paths test this before writing, because the mark is evidence and the first
    one on file wins. It is also what the invoice payload publishes as `already_signed`, so the page
    that shows the pad and the route that accepts a mark cannot disagree about who is signed.
    """
    if not doc:
        return False
    signature = str(doc.get("customer_signature") or "").strip()
    typed = str(doc.get("customer_signed_name") or "").strip()
    return bool(signature or typed)


# Both public routes answer a second attempt with these words, so a customer never sees two versions
# of one situation — and the page can recognise the case by the 409 rather than by its phrasing.
ALREADY_SIGNED_DETAIL = "This receipt is already signed. Ask the store if that was not you."


def _reject_query_operators(value: Any, depth: int = 0) -> int:
    """Refuse any `$`-prefixed key, at any depth, before a payload value reaches a filter.

    Several sync handlers read an id out of the payload and drop it straight into a
    query (`{"_id": payload.get("id"), ...}`). A dict value there is not a typo:
    `{"$ne": None}` matches any record and `{"$regex": ...}` is a scan, so a payload
    must stay plain data for those lookups to mean what they say.

    Returns the size tally so the walk that is already visiting every node also bounds
    how much a caller may send.
    """
    if depth > _MAX_PAYLOAD_DEPTH:
        raise ValueError("payload is nested too deeply")
    if isinstance(value, dict):
        spent = len(value)
        for key, nested in value.items():
            if str(key).startswith("$"):
                raise ValueError("payload field names must not start with $")
            spent += len(str(key)) + _reject_query_operators(nested, depth + 1)
            if spent > _MAX_PAYLOAD_UNITS:
                raise ValueError("payload is too large")
        return spent
    if isinstance(value, list):
        spent = len(value)
        for nested in value:
            spent += _reject_query_operators(nested, depth + 1)
            if spent > _MAX_PAYLOAD_UNITS:
                raise ValueError("payload is too large")
        return spent
    return len(str(value))


class LoginRequest(BaseModel):
    # Carries either a username or an email: staff on a shared tablet rarely remember
    # which of the two the shop registered.
    username: str = Field(min_length=1, max_length=160)
    password: str = Field(min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=10, max_length=2048)


class RegisterRequest(BaseModel):
    business_name: str = Field(min_length=2, max_length=120)
    owner_name: str = Field(default="", max_length=120)
    email: str = Field(default="", max_length=160)
    phone: str = Field(default="", max_length=40)
    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    pin: str = Field(min_length=4, max_length=6)
    currency_code: str = Field(default="NGN", max_length=8)


class SyncEventIn(BaseModel):
    client_event_id: str = Field(min_length=8, max_length=64)
    entity_type: EntityType
    action: SyncAction
    payload: dict[str, Any]
    created_at: str = Field(max_length=64)

    @field_validator("payload")
    @classmethod
    def payload_holds_plain_values(cls, payload: dict[str, Any]) -> dict[str, Any]:
        _reject_query_operators(payload)
        return payload


class SyncPushIn(BaseModel):
    events: list[SyncEventIn] = Field(default_factory=list, max_length=500)


class SyncPushResult(BaseModel):
    client_event_id: str
    status: Literal["applied", "duplicate", "conflict"]
    message: str = ""
    # The server's own copy of the record, so a terminal can show the difference
    # instead of asking a human to guess what it conflicted with.
    server_doc: dict[str, Any] | None = None


class SyncPushOut(BaseModel):
    results: list[SyncPushResult]
    server_time: str


class SignatureSubmitIn(BaseModel):
    """One remote customer's acceptance mark: a drawn image, or a typed name instead of one.

    The length bounds sit far above what the route actually accepts, on purpose. Refusing here would
    answer a customer who just touched the screen with a validation dump; letting the value reach the
    route turns the same case into a sentence they can read. The ceiling is not removed — a body still
    has a maximum, and it is the same one every other write in this app carries.
    """

    customer_signature: str = Field(default="", max_length=_MAX_PAYLOAD_UNITS)
    customer_signed_name: str = Field(default="", max_length=1_000)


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


class UserPasswordReset(BaseModel):
    """The new password alone — an admin holds no copy of the old one."""

    password: str = Field(min_length=6, max_length=128)


class UserPinReset(BaseModel):
    pin: str = Field(min_length=4, max_length=6)


class UserStatusIn(BaseModel):
    active: bool


class ManagerPinVerifyIn(BaseModel):
    """A till asking the server to confirm that a named manager approved an override."""

    manager_id: str = Field(min_length=1, max_length=64)
    pin: str = Field(min_length=4, max_length=6)
    reason: str = Field(default="", max_length=300)


class ProfileUpdate(BaseModel):
    """Self-service edits to the signed-in account. Omitting a key leaves it untouched."""

    avatar_url: str | None = None


class PrintSettings(BaseModel):
    format: Literal["thermal_58mm", "thermal_80mm", "invoice_a4"] = "thermal_58mm"
    auto_print: bool = False
    copies: int = Field(default=1, ge=1, le=5)
    show_logo: bool = True
    show_tagline: bool = True
    show_address: bool = True
    show_phone: bool = True
    show_email: bool = True
    show_website_or_social: bool = True
    show_tax_reg_no: bool = True
    show_cashier_name: bool = True
    show_customer_info: bool = True
    show_imei_and_serial: bool = True
    show_warranty_terms: bool = True
    show_qr_code: bool = True
    show_trade_in_details: bool = True
    show_signature_line: bool = True
    show_bank_details_58: bool = False
    show_bank_details_80: bool = False
    show_bank_details_a4: bool = True
    show_bank_only_for_transfer_or_credit: bool = False
    margin_mm: int = Field(default=4, ge=0, le=20)
    font_scale: Literal["Compact", "Normal", "Large"] = "Normal"


class BankAccount(BaseModel):
    id: str
    bank_name: str = Field(default="", max_length=128)
    account_name: str = Field(default="", max_length=128)
    account_number: str = Field(default="", max_length=32)
    is_default: bool = False
    show_on_receipt: bool = False
    currency: Literal["NGN", "USD"] = "NGN"
    swift_code: str = Field(default="", max_length=32)


class CommissionRule(BaseModel):
    id: str
    staff_id: str = ""
    staff_name: str = Field(default="", max_length=128)
    repair_rate_pct: float = Field(default=0, ge=0, le=100)
    sale_rate_pct: float = Field(default=0, ge=0, le=100)
    active: bool = True


class ReceiptTemplate(BaseModel):
    id: str
    name: str = Field(default="Custom Template", max_length=128)
    paper_size: Literal["58mm", "80mm", "A4"] = "80mm"
    header_alignment: Literal["left", "center", "split"] = "left"
    font_style: Literal["sans", "mono", "serif"] = "sans"
    font_scale: Literal["Compact", "Normal", "Large"] = "Normal"
    margin_mm: int = Field(default=4, ge=0, le=20)
    accent_color: str = Field(default="#10b981", max_length=16)
    show_logo: bool = True
    show_tagline: bool = True
    show_address: bool = True
    show_phone: bool = True
    show_email: bool = True
    show_website_or_social: bool = True
    show_tax_reg_no: bool = True
    show_cashier_name: bool = True
    show_customer_info: bool = True
    show_imei_and_serial: bool = True
    show_trade_in_details: bool = True
    show_warranty_terms: bool = True
    show_bank_details: bool = True
    show_qr_code: bool = True
    show_signature_line: bool = True
    show_powered_by: bool = True
    top_notice: str = Field(default="", max_length=512)
    warranty_box: str = Field(default="", max_length=512)
    footer_note: str = Field(default="", max_length=512)
    is_default: bool = False
    built_in: bool | None = None
    created_at: str = ""
    updated_at: str = ""


class StoreSettings(BaseModel):
    store_name: str = Field(default="My Store", max_length=128)
    store_logo_url: str = Field(default="", max_length=500_000)
    tagline: str = Field(default="", max_length=128)
    address: str = Field(default="", max_length=256)
    phone: str = Field(default="", max_length=64)
    phone_secondary: str = Field(default="", max_length=64)
    email: str = Field(default="", max_length=128)
    website: str = Field(default="", max_length=128)
    tax_reg_no: str = Field(default="", max_length=64)
    currency_symbol: str = Field(default="₦", max_length=8)
    currency_code: str = Field(default="NGN", max_length=8)
    currency_decimal_places: int | None = None
    bank_accounts: list[BankAccount] = Field(default_factory=list)
    receipt_templates: list[ReceiptTemplate] = Field(default_factory=list)
    commission_rules: list[CommissionRule] = Field(default_factory=list)
    receipt_footer: str = Field(default="", max_length=512)
    warranty_terms: str = Field(default="", max_length=512)
    branch_name: str = Field(default="Main Branch", max_length=128)
    branch_id: str = Field(default="MAIN", max_length=32)
    google_sheet_id: str = Field(default="", max_length=256)
    # Where the store wants a ping when a buyer signs or downloads on the public receipt page.
    # `webhooks.py` re-checks this before every call and dials only a public https host, so saving
    # an internal address here is inert rather than a way in.
    webhook_url: str = Field(default="", max_length=512)
    print: PrintSettings = Field(default_factory=PrintSettings)


PlanId = Literal["trial", "starter", "pro", "enterprise"]
BillingCycle = Literal["monthly", "annual"]
SubscriptionStatus = Literal["trialing", "active", "past_due", "suspended", "cancelled"]


class PlanChangeIn(BaseModel):
    plan_id: PlanId
    billing_cycle: BillingCycle = "monthly"


class TrialExtendIn(BaseModel):
    days: int = Field(default=14, ge=1, le=90)


class TenantStatusIn(BaseModel):
    status: Literal["active", "suspended"]
