import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.logging import setup_logging
from app.infra.db.session import close_db_engine, init_db_tables
from app.infra.search.es_client import close_es_client
from app.ingestion.pipeline import IngestionPipeline


async def main(input_dir: str, org_id: str) -> None:
    setup_logging()
    await init_db_tables()
    pipeline = IngestionPipeline()

    directory = Path(input_dir)
    pdf_files = sorted(directory.glob("*.pdf"))
    if not pdf_files:
        print(f"目录 {directory} 下未找到 PDF 文件。")
        return

    print(f"共发现 {len(pdf_files)} 份制度 PDF，开始批量入库 (org_id={org_id})...")
    for idx, pdf_path in enumerate(pdf_files, start=1):
        try:
            res = await pipeline.ingest_file(
                file_path=str(pdf_path),
                filename=pdf_path.name,
                org_id=org_id,
            )
            print(
                f"[{idx}/{len(pdf_files)}] 成功: {pdf_path.name} "
                f"(parents={res['parent_chunks']}, children={res['child_chunks']})"
            )
        except Exception as e:
            print(f"[{idx}/{len(pdf_files)}] 失败: {pdf_path.name} -> {e}")

    await close_es_client()
    await close_db_engine()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="批量导入目录下的制度 PDF 文档")
    parser.add_argument("--dir", default="static/uploads", help="制度 PDF 所在目录")
    parser.add_argument("--org-id", default="default", help="所属单位 org_id")
    args = parser.parse_args()
    asyncio.run(main(input_dir=args.dir, org_id=args.org_id))
