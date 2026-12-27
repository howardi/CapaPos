import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import get_settings
from .db import connect, disconnect, ensure_indexes, get_db, init_client
from .routes import auth, billing, integrations, inventory, reports, super_admin, sync, users, verify
from .security import now_iso
from .seed import seed_on_startup

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger("capapos")


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        await connect()
        if settings.ensure_indexes_on_boot:
            await ensure_indexes()
        # Last step of boot, inside the same guard: an unconfigured or failing seed
        # must never keep the API from starting and serving /api/health.
        await seed_on_startup()
    except Exception:  # noqa: BLE001 - boot without DB so /api/health can report status
        logger.exception("MongoDB unavailable at startup; /api/health will report database status")
    yield
    await disconnect()


settings = get_settings()
init_client()

app = FastAPI(
    title="UchPOS API",
    version="1.0.0",
    lifespan=lifespan,
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None if settings.is_production else "/redoc",
    openapi_url=None if settings.is_production else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_origin_regex=settings.cors_origin_regex or None,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
logger.info(
    "CORS origins=%s regex=%s environment=%s",
    settings.cors_origin_list,
    settings.cors_origin_regex or "disabled",
    settings.environment,
)

app.include_router(auth.router)
app.include_router(users.router)
app.include_router(sync.router)
app.include_router(inventory.router)
app.include_router(reports.router)
app.include_router(integrations.router)
app.include_router(billing.router)
app.include_router(super_admin.router)
app.include_router(verify.router)


@app.get("/")
async def root() -> dict:
    """Makes the bare API hostname answerable when someone pastes it into a browser."""
    return {"service": "UchPOS API", "version": app.version, "health": "/api/health"}


@app.get("/api/health")
async def health() -> dict:
    # Only the exception class name is reported: enough to tell "cluster unreachable"
    # from "bad URI" without publishing connection-string details to an open endpoint.
    try:
        db = get_db()
        await db.command("ping")
        database, reason = "connected", ""
    except Exception as exc:  # noqa: BLE001
        database, reason = "unavailable", type(exc).__name__
    return {"status": "ok", "database": database, "database_error": reason, "time": now_iso()}
