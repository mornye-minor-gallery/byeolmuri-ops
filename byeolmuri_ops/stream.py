from redis import Redis
from redis.exceptions import RedisError

from .store import Store


def connect_redis(url: str) -> Redis:
    return Redis.from_url(
        url, decode_responses=True, socket_connect_timeout=3, socket_timeout=5
    )


def publish_pending(store: Store, redis: Redis, stream: str, limit: int = 100) -> int:
    published = 0
    for event in store.pending_events(limit):
        try:
            # A restart between XADD and the SQLite write can publish again.
            # Consumers use the stable event_id, independent of the Redis ID.
            redis_id = redis.xadd(
                stream,
                {
                    "event_id": event["id"],
                    "kind": event["kind"],
                    "payload": event["payload"],
                },
            )
        except RedisError as exc:
            store.record_publish_error(event["id"], type(exc).__name__)
            raise
        published += store.record_published(event["id"], redis_id)
    return published
