from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    mongo_uri: str = "mongodb://localhost:27017"
    mongo_db: str = "capapos"
    jwt_secret: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 1440
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    admin_username: str = "admin"
    admin_password: str = "ChangeMe123!"
    admin_pin: str = "1234"

    # Platform super admin (tenant-less). Used by seed.py; optional.
    super_admin_username: str = "superadmin"
    super_admin_password: str = "SuperAdmin123!"
    super_admin_pin: str = "0000"

    # The seed tenant that owns the default "admin" account.
    seed_tenant_business_name: str = "Main Store"
    seed_tenant_slug: str = "main"

    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = "http://localhost:8000/api/integrations/google-sheets/oauth-callback"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
