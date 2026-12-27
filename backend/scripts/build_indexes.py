"""Build every database index once, outside the request path.

Vercel sets ENSURE_INDEXES_ON_BOOT=false, because ~50 create_index round trips on each
cold start would dominate the first request. Run this after the first deploy instead:

    MONGO_URI=... MONGO_DB=uchpos python scripts/build_indexes.py
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.config import get_settings  # noqa: E402
from app.db import connect, disconnect, ensure_indexes, get_db  # noqa: E402


async def main() -> int:
    settings = get_settings()
    print(f"Building indexes on database: {settings.mongo_db}")
    await connect()
    await ensure_indexes()
    db = get_db()
    for name in sorted(await db.list_collection_names()):
        indexes = await db[name].index_information()
        print(f"{name}: {', '.join(sorted(indexes))}")
    await disconnect()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
