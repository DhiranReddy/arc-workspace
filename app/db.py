from motor.motor_asyncio import AsyncIOMotorClient

from .config import settings

client = AsyncIOMotorClient(settings.mongodb_url) if settings.mongodb_url else None
database = client[settings.mongodb_database] if client else None


async def ping_database() -> bool:
    if database is None:
        return False
    await database.command("ping")
    return True
