from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    environment: str = "development"
    mongo_uri: str = "mongodb://localhost:27017"
    mongo_db: str = "uchpos"
    jwt_secret: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 1440
    # A cached offline session uses this to mint a new access token silently, so it has to
    # outlive a shop's typical stretch without connectivity.
    refresh_token_expire_days: int = 30
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    # Alias so a deployer can set either CORS_ORIGINS or CORS_ALLOWED_ORIGINS.
    cors_allowed_origins: str = ""
    # Vercel preview URLs get random hostnames, so they are matched by pattern.
    cors_origin_regex: str = r"^https://[a-z0-9-]+\.vercel\.app$"
    # Public origin of the customer-facing app. A signing link is built here because the API
    # hostname does not serve /#/sign/<token>. Left blank, the route uses the caller's own
    # Origin header — the frontend origin for every real browser — so a preview deploy links
    # to its own preview instead of production.
    frontend_origin: str = ""

    # Bootstrap owner for a private single-store install (see app/seed.py). Left blank
    # on purpose: a shared beta database must not gain a guessable owner account.
    admin_username: str = "admin"
    admin_password: str = ""
    admin_pin: str = ""

    # Same account, spelled the way an operator reaching for an env file would expect.
    # BOOTSTRAP_ADMIN_* wins over the legacy ADMIN_* names.
    bootstrap_admin_username: str = ""
    bootstrap_admin_email: str = ""
    bootstrap_admin_password: str = ""
    bootstrap_admin_pin: str = ""
    bootstrap_admin_store_name: str = ""
    bootstrap_admin_currency_code: str = "NGN"
    # Grants platform-level super admin, not just ownership of the seeded store.
    bootstrap_admin_super_admin: bool = False
    # A seed check on boot costs one Atlas read and only does anything when a bootstrap
    # password is set, so hosting the first login from the web process stays cheap.
    bootstrap_on_startup: bool = True

    # Each create_index is a round trip; on a serverless cold start that dominates
    # latency, so index builds run once from a shell instead of on every boot.
    ensure_indexes_on_boot: bool = True

    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = "http://localhost:8000/api/integrations/google-sheets/oauth-callback"

    paystack_secret_key: str = ""
    paystack_public_key: str = ""
    flutterwave_secret_key: str = ""
    # Comma-separated usernames granted platform-level super-admin access.
    super_admin_usernames: str = ""

    @property
    def is_production(self) -> bool:
        return self.environment.strip().lower() in {"production", "prod"}

    @property
    def cors_origin_list(self) -> list[str]:
        raw = ",".join([self.cors_origins, self.cors_allowed_origins])
        return [o.strip() for o in raw.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if settings.is_production and settings.jwt_secret in {"", "change-me-in-production"}:
        raise RuntimeError(
            "JWT_SECRET must be set to a long random value before production. "
            "Generate one with: python -c \"import secrets; print(secrets.token_hex(32))\""
        )
    return settings
