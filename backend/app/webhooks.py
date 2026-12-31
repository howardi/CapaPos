"""Store-owned webhook for the receipt events a till never sees.

A customer signs or downloads their receipt on a public page, days after the counter closed, and
the shop's own automation — a Sheet, a Slack channel, Zapier — wants to hear about it at that
moment rather than on the next sync. Two rules make that safe to offer. The URL is a store setting,
which means it is user input: this server refuses to dial anything but a public https address, so
the setting cannot be aimed at the function's own network. And every failure is swallowed, because
a dead endpoint must never cost a customer their receipt.
"""
import ipaddress
import logging
from typing import Any
from urllib.parse import urlparse

import httpx

from .security import now_iso

logger = logging.getLogger("uchpos.webhooks")

# Long enough for a healthy receiver to answer, short enough that a wedged one cannot hold an
# open request hostage. There is deliberately no retry: the customer's action already succeeded.
WEBHOOK_TIMEOUT_SECONDS = 3.0

# The whole body is public-shaped and small; the cap only bounds what some other caller could
# hand this module if it ever grows a second event.
_MAX_FIELD_CHARS = 160

# Names that resolve inside whatever private zone the function happens to run in.
_REFUSED_SUFFIXES = (".local", ".internal", ".localhost", ".localdomain")

RECEIPT_SIGNED = "receipt.signed"
RECEIPT_DOWNLOADED = "receipt.downloaded"


def webhook_target(url: Any) -> str | None:
    """The address this server may dial, or None when the setting is blank, absent or unsafe.

    https only, everywhere: the body leaves the cluster, and a shop that wants a LAN receiver can
    put TLS in front of it. A literal address must be globally routable and a hostname must be
    dotted, which together keep loopback, private, link-local and the cloud metadata endpoint out.
    """
    parsed = urlparse(str(url or "").strip())
    if parsed.scheme != "https" or not parsed.netloc:
        return None
    host = (parsed.hostname or "").strip("[]").lower()
    if not host or host.endswith(_REFUSED_SUFFIXES):
        return None
    try:
        if not ipaddress.ip_address(host).is_global:
            return None
    except ValueError:
        pass
    if "." not in host:
        return None
    return parsed.geturl()


def receipt_event(
    settings_doc: dict[str, Any],
    event: str,
    receipt_no: str,
    *,
    download_count: int,
    signed_name: str = "",
) -> dict[str, Any]:
    """The JSON body a store receives.

    Six keys and nothing else: no customer contact details, no cost prices or margins, no sale or
    tenant ids. A store that needs more than this already syncs the whole sale document.
    """
    return {
        "event": event,
        "receipt_no": str(receipt_no or "")[:_MAX_FIELD_CHARS],
        "branch_name": str(settings_doc.get("branch_name") or settings_doc.get("store_name") or "")[:_MAX_FIELD_CHARS],
        "timestamp": now_iso(),
        "download_count": int(download_count or 0),
        "signed_name": str(signed_name or "")[:_MAX_FIELD_CHARS],
    }


async def fire_receipt_event(
    settings_doc: dict[str, Any],
    event: str,
    receipt_no: str,
    *,
    download_count: int,
    signed_name: str = "",
) -> None:
    """Post one receipt event to the store's own endpoint, if it configured one.

    Awaiting rather than backgrounding is the honest choice on a serverless host — a task left
    running after the response is returned may simply never be scheduled — so the cost is bounded
    to the timeout above instead, and paid only by a store that opted in.
    """
    target = webhook_target(settings_doc.get("webhook_url"))
    if not target:
        return
    payload = receipt_event(
        settings_doc, event, receipt_no, download_count=download_count, signed_name=signed_name
    )
    try:
        async with httpx.AsyncClient(
            # No redirects: the guard above checked the *configured* URL, and following a hop to an
            # internal address is exactly how that check gets routed around.
            timeout=WEBHOOK_TIMEOUT_SECONDS,
            follow_redirects=False,
            trust_env=False,
        ) as client:
            response = await client.post(target, json=payload)
        if response.status_code >= 400:
            logger.warning("Receipt webhook for %s answered %s", event, response.status_code)
    except Exception as exc:  # noqa: BLE001 - a store's broken endpoint is not the customer's problem
        logger.warning("Receipt webhook for %s failed: %s", event, exc)
