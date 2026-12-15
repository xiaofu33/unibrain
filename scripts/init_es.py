import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.infra.search.es_client import close_es_client
from app.infra.search.es_store import ElasticsearchChildStore


async def main(recreate: bool = False) -> None:
    store = ElasticsearchChildStore()
    print(f"正在初始化 Elasticsearch 索引 '{store.index_name}' (recreate={recreate})...")
    await store.ensure_index(recreate=recreate)
    await close_es_client()
    print("Elasticsearch 索引初始化完成。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="初始化或重建 Elasticsearch 子块索引 Mapping")
    parser.add_argument("--recreate", action="store_true", help="强制删除旧索引并重建")
    args = parser.parse_args()
    asyncio.run(main(recreate=args.recreate))
