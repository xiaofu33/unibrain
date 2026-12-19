"""
UniBrain 制度 PDF 解析质量体检与幂等批量入库工具：
- 直接复用 app/ingestion/pipeline.py 的真实解析、VLM 增强、清洗、元数据提取、父子切片与双库入库链路；
- 支持 --mode parse-only（仅解析切片、导出 Markdown 与生成体检报告，不写 PG/ES）与 --mode ingest（幂等入库 + 索引口径对齐检查）。

用法示例：
    uv run python scripts/ingest_policies.py --mode parse-only
    uv run python scripts/ingest_policies.py --mode parse-only --only 职级
    uv run python scripts/ingest_policies.py --mode ingest
    uv run python scripts/ingest_policies.py --mode ingest --force --only 休假
"""

import argparse
import asyncio
import hashlib
import json
import re
import shutil
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Literal, Optional, Sequence
import fitz
from pydantic import BaseModel, Field

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.config import settings
from app.core.logging import setup_logging
from app.infra.db.session import close_db_engine, init_db_tables
from app.infra.search.es_client import close_es_client, get_es_client
from app.ingestion.metadata_extractor import MetadataExtractor
from app.ingestion.pipeline import IngestionPipeline
from app.schemas.document import BlockType, NormalizedDocument, ParentChunkSchema


class ManifestEntry(BaseModel):
    """manifest.json 单条制度元数据定义"""

    filename: str
    title: str
    version: str
    status: Literal["active", "deprecated"] = "active"
    org_ids: List[str] = Field(default_factory=lambda: ["default"])
    is_combined: bool = False
    notes: str = ""


@dataclass
class FileHealthStat:
    """单份 PDF 解析与入库体检统计"""

    filename: str
    manifest_title: str
    extracted_title: str = ""
    version: str = ""
    status: str = "active"
    org_ids: List[str] = field(default_factory=list)
    is_combined: bool = False
    pdf_pages: int = 0
    total_chars: int = 0
    chars_per_page: float = 0.0
    table_count: int = 0
    parent_chunks: int = 0
    child_chunks: int = 0
    parser_name: str = ""
    elapsed_sec: float = 0.0
    action: str = "parsed"  # parsed | ingested | skipped | error
    risk_flags: List[str] = field(default_factory=list)
    table_sample: str = ""
    combined_boundary_notes: List[str] = field(default_factory=list)
    error_message: str = ""
    doc_id: str = ""


def compute_sha256(file_path: Path) -> str:
    """计算本地文件 SHA256 摘要，用于幂等去重校验"""
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def get_pdf_page_count(file_path: Path) -> int:
    """通过 PyMuPDF 读取真实 PDF 页数"""
    try:
        with fitz.open(str(file_path)) as doc:
            return len(doc)
    except Exception:
        return 0


def render_clean_markdown(
    entry: ManifestEntry,
    cleaned_doc: NormalizedDocument,
    sha256: str,
) -> str:
    """将清洗与增强后的 NormalizedDocument 还原为带元数据头的完整 Markdown"""
    lines: List[str] = [
        "---",
        f'filename: "{entry.filename}"',
        f'title: "{entry.title}"',
        f'version: "{entry.version}"',
        f'status: "{entry.status}"',
        f"org_ids: {json.dumps(entry.org_ids, ensure_ascii=False)}",
        f"is_combined: {str(entry.is_combined).lower()}",
        f'parser: "{cleaned_doc.parser_name}"',
        f"total_pages: {cleaned_doc.total_pages}",
        f'sha256: "{sha256}"',
        "---",
        "",
    ]

    last_page = 0
    for block in cleaned_doc.blocks:
        if block.page and block.page != last_page:
            lines.append(f"<!-- Page {block.page} -->")
            last_page = block.page

        text = (block.enhanced_text or block.content or "").strip()
        if not text:
            continue

        if block.type == BlockType.HEADING:
            level = min(max(block.level or 1, 1), 4)
            lines.append(f"{'#' * level} {text}")
        else:
            lines.append(text)
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def extract_table_sample(cleaned_doc: NormalizedDocument, max_chars: int = 800) -> tuple[int, str]:
    """统计 Markdown 表格数量并提取首段典型表格样例"""
    table_blocks: List[str] = []
    for block in cleaned_doc.blocks:
        text = (block.enhanced_text or block.content or "").strip()
        if not text:
            continue
        is_md_table = ("|" in text and "---" in text) or ("<table" in text.lower())
        if block.type == BlockType.TABLE or is_md_table:
            table_blocks.append(text)

    sample = ""
    if table_blocks:
        raw = table_blocks[0]
        sample = raw[:max_chars] + ("\n...（已截断）" if len(raw) > max_chars else "")
    return len(table_blocks), sample


def inspect_combined_boundaries(
    entry: ManifestEntry,
    parents: Sequence[ParentChunkSchema],
) -> List[str]:
    """
    针对合订本检查是否存在跨制度串块：
    1. 检查单一父块内是否同时出现 2 个不同《制度名》或“第一章”重复出现；
    2. 定位“第一章 / 总则”第二次出现的父块位置，输出交界处前后父块路径预览。
    """
    if not entry.is_combined or not parents:
        return []

    notes: List[str] = []
    chapter_one_indices: List[int] = []

    for idx, p in enumerate(parents):
        sec = p.section_path or ""
        content = p.content or ""
        # 检测是否出现新一轮“第一章”
        if re.search(r"第一章", sec) or len(re.findall(r"第一章", content)) >= 1:
            chapter_one_indices.append(idx)
        # 检测单个父块内部是否包含两次“第一章”
        if len(re.findall(r"第一章", content)) >= 2:
            notes.append(
                f"⚠️ 父块 #{idx} (`{sec}`, P{p.page_start}-P{p.page_end}) 内部同时出现多个“第一章”，存在跨制度串块风险！"
            )

    if len(chapter_one_indices) >= 2:
        boundary = chapter_one_indices[1]
        prev_p = parents[boundary - 1] if boundary > 0 else None
        curr_p = parents[boundary]
        prev_info = (
            f"前块 #{boundary - 1} (`{prev_p.section_path}`, P{prev_p.page_start}-P{prev_p.page_end}, {len(prev_p.content)}字)"
            if prev_p
            else "无前块"
        )
        curr_info = (
            f"交界块 #{boundary} (`{curr_p.section_path}`, P{curr_p.page_start}-P{curr_p.page_end}, {len(curr_p.content)}字)"
        )
        notes.append(f"检测到第 2 部制度起始交界：{prev_info} ──▶ {curr_info}")
        # 检查前块尾部是否粘连了第 2 部制度标题
        if prev_p and re.search(r"附件\s*[2二]|管理办法|实施细则", prev_p.content[-180:]):
            tail_preview = prev_p.content[-120:].replace("\n", " ")
            notes.append(f"⚠️ 前块尾部疑似粘连下一制度标题/附件：`...{tail_preview}`")
    else:
        notes.append(
            f"未检测到明显的第二轮“第一章”切分点（共 {len(parents)} 个父块，第一章出现次数={len(chapter_one_indices)}），"
            "请结合导出的 Markdown 人工复核两部制度边界是否发生合并串块。"
        )
    return notes


def sanitize_md_filename(pdf_filename: str) -> str:
    """生成规范的 Markdown 导出文件名"""
    stem = Path(pdf_filename).stem.strip()
    return f"{stem}.md"


def _resolve_single_org_id(entry: ManifestEntry) -> tuple[str, List[str]]:
    """适配当前 app 存储侧单值 org_id 字段，若配置多个 org_ids 给出风险提示"""
    warnings: List[str] = []
    if not entry.org_ids:
        return settings.DEFAULT_ORG_ID, warnings
    if len(entry.org_ids) > 1:
        warnings.append(
            f"⚠️ 当前 PG/ES 仅支持单值 org_id，已取 org_ids[0]={entry.org_ids[0]}（忽略其余: {entry.org_ids[1:]}）"
        )
    return entry.org_ids[0].strip(), warnings


async def process_entry(
    pipeline: IngestionPipeline,
    entry: ManifestEntry,
    source_dir: Path,
    export_md_dir: Path,
    mode: Literal["parse-only", "ingest"],
    force: bool = False,
) -> FileHealthStat:
    """处理单份制度 PDF（复用 app 真实解析/切片/入库链路）"""
    pdf_path = source_dir / entry.filename
    org_id, org_warnings = _resolve_single_org_id(entry)
    stat = FileHealthStat(
        filename=entry.filename,
        manifest_title=entry.title,
        version=entry.version,
        status=entry.status,
        org_ids=entry.org_ids,
        is_combined=entry.is_combined,
        risk_flags=list(org_warnings),
    )

    if not pdf_path.exists():
        stat.action = "error"
        stat.error_message = f"文件不存在: {pdf_path}"
        stat.risk_flags.append("🔴 文件缺失")
        return stat

    t0 = time.perf_counter()
    stat.pdf_pages = get_pdf_page_count(pdf_path)
    sha256 = compute_sha256(pdf_path)
    doc_id = MetadataExtractor.build_doc_id(entry.filename, org_id)
    stat.doc_id = doc_id

    try:
        # ingest 模式下先执行同名历史异构 doc_id 清理与幂等检查
        if mode == "ingest":
            all_docs = await pipeline.doc_repo.list_all()
            for stale in all_docs:
                if stale.filename == entry.filename and stale.doc_id != doc_id:
                    await pipeline.es_store.delete_by_doc_id(stale.doc_id)
                    await pipeline.chunk_repo.delete_by_doc_id(stale.doc_id)
                    await pipeline.doc_repo.delete_by_id(stale.doc_id)

            existing = await pipeline.doc_repo.get_by_id(doc_id)
            if existing and not force:
                same_content = (existing.content_hash or "") == sha256
                same_meta = (
                    (existing.version or "") == entry.version
                    and (existing.status or "") == entry.status
                    and (existing.org_id or "") == org_id
                    and (existing.child_count or 0) > 0
                )
                if same_content and same_meta:
                    stat.action = "skipped"
                    stat.extracted_title = existing.title
                    stat.parent_chunks = existing.parent_count or 0
                    stat.child_chunks = existing.child_count or 0
                    stat.parser_name = "cached"
                    stat.elapsed_sec = round(time.perf_counter() - t0, 2)
                    return stat

            # --force 或内容/元数据变更时，先干净清理旧索引、旧父块与旧文档记录
            if existing:
                await pipeline.es_store.delete_by_doc_id(doc_id)
                await pipeline.chunk_repo.delete_by_doc_id(doc_id)
                await pipeline.doc_repo.delete_by_id(doc_id)

        # 复用 app/ingestion/pipeline.py 真实解析、VLM 增强、清洗、元数据提取与父子切片
        normalized_doc = await pipeline._parse_document(str(pdf_path), entry.filename)
        enhanced_doc = await pipeline.vlm_enhancer.enhance(normalized_doc)
        cleaned_doc = pipeline.cleaner.clean(enhanced_doc)

        if stat.pdf_pages == 0:
            stat.pdf_pages = cleaned_doc.total_pages

        # 导出完整 Markdown
        export_md_dir.mkdir(parents=True, exist_ok=True)
        md_text = render_clean_markdown(entry, cleaned_doc, sha256)
        (export_md_dir / sanitize_md_filename(entry.filename)).write_text(md_text, encoding="utf-8")

        # 计算字数、表格与切片统计
        body_chars = sum(len((b.enhanced_text or b.content or "").strip()) for b in cleaned_doc.blocks)
        stat.total_chars = body_chars
        stat.chars_per_page = round(body_chars / max(stat.pdf_pages, 1), 1)
        stat.parser_name = normalized_doc.parser_name
        stat.table_count, stat.table_sample = extract_table_sample(cleaned_doc)

        rel_storage_path = f"hr_20240703/{entry.filename}"
        meta = pipeline.metadata_extractor.extract(
            cleaned_doc,
            org_id=org_id,
            version=entry.version,
            status=entry.status,
            doc_id=doc_id,
            content_hash=sha256,
            storage_path=rel_storage_path,
        )
        stat.extracted_title = meta.title
        parents, children = pipeline.chunker.chunk(cleaned_doc, meta)
        stat.parent_chunks = len(parents)
        stat.child_chunks = len(children)

        # 风险自动检测
        if stat.total_chars == 0 or stat.chars_per_page < 50.0:
            stat.risk_flags.append(
                f"🔴 疑似纯图片扫描件或 OCR 异常（总字数={stat.total_chars}，页均={stat.chars_per_page}）"
            )
        if entry.is_combined:
            stat.combined_boundary_notes = inspect_combined_boundaries(entry, parents)
            if any("⚠️" in n for n in stat.combined_boundary_notes):
                stat.risk_flags.append("🟠 合订本存在疑似串块风险")

        if mode == "ingest":
            # 同步复制 PDF 到 static/uploads/hr_20240703/ 以确保前端溯源 PDF 预览可用
            upload_target = Path(settings.UPLOAD_DIR) / rel_storage_path
            upload_target.parent.mkdir(parents=True, exist_ok=True)
            if not upload_target.exists() or force:
                shutil.copy2(pdf_path, upload_target)

            # 复用真实向量化 + 幂等双库写入（PG + ES）
            if children:
                vectors = await pipeline.embedding_client.aembed_documents([c.content for c in children])
                for child, vec in zip(children, vectors):
                    child.embedding = vec

            await pipeline.es_store.delete_by_doc_id(meta.doc_id)
            await pipeline.chunk_repo.delete_by_doc_id(meta.doc_id)
            await pipeline.doc_repo.upsert(meta, parent_count=len(parents), child_count=len(children))
            await pipeline.chunk_repo.save_batch(parents)
            await pipeline.es_store.bulk_index_children(children)
            stat.action = "ingested"
        else:
            stat.action = "parsed"

    except Exception as exc:
        stat.action = "error"
        stat.error_message = str(exc)
        stat.risk_flags.append(f"🔴 执行异常: {exc}")

    stat.elapsed_sec = round(time.perf_counter() - t0, 2)
    return stat


async def fetch_alignment_samples(
    pipeline: IngestionPipeline,
    stats: Sequence[FileHealthStat],
) -> List[Dict[str, str]]:
    """ingest 模式下从 PG 与 ES 实际抽样读取落库字段，用于核对评测口径"""
    samples: List[Dict[str, str]] = []
    es = get_es_client()
    index_name = settings.ES_INDEX_NAME

    # 优先抽样：deprecated、exec_only、合订本、以及前 2 份普通文档
    picked: List[FileHealthStat] = []
    for s in stats:
        if s.action in ("ingested", "skipped") and (
            s.status == "deprecated" or "exec_only" in s.org_ids or s.is_combined
        ):
            picked.append(s)
    for s in stats:
        if s.action in ("ingested", "skipped") and s not in picked and len(picked) < 8:
            picked.append(s)

    for s in picked:
        pg_rec = await pipeline.doc_repo.get_by_id(s.doc_id)
        es_doc: Dict[str, object] = {}
        try:
            resp = await es.search(
                index=index_name,
                body={"size": 1, "query": {"term": {"doc_id": s.doc_id}}, "_source": ["title", "filename", "version", "status", "org_id"]},
            )
            hits = resp.get("hits", {}).get("hits", [])
            if hits:
                es_doc = hits[0].get("_source", {})
        except Exception:
            es_doc = {}

        samples.append(
            {
                "filename": s.filename,
                "pg_title": pg_rec.title if pg_rec else "N/A",
                "pg_version": pg_rec.version if pg_rec else "N/A",
                "pg_status": pg_rec.status if pg_rec else "N/A",
                "pg_org_id": pg_rec.org_id if pg_rec else "N/A",
                "es_title": str(es_doc.get("title", "N/A")),
                "es_version": str(es_doc.get("version", "N/A")),
                "es_status": str(es_doc.get("status", "N/A")),
                "es_org_id": str(es_doc.get("org_id", "N/A")),
            }
        )
    return samples


def render_health_report(
    mode: str,
    stats: Sequence[FileHealthStat],
    alignment_samples: Optional[Sequence[Dict[str, str]]] = None,
) -> str:
    """生成 Markdown 格式的解析质量体检与索引对齐报告"""
    total = len(stats)
    errors = [s for s in stats if s.action == "error"]
    ocr_risks = [s for s in stats if any("扫描件" in f for f in s.risk_flags)]
    combined_items = [s for s in stats if s.is_combined]
    table_heavy = [
        s
        for s in stats
        if s.table_sample and (s.table_count >= 2 or "职级" in s.filename or "薪酬" in s.filename)
    ]

    lines: List[str] = [
        f"# HR 制度文档解析质量体检报告（mode=`{mode}`）",
        "",
        f"- **处理文档数**：{total} 份（失败：{len(errors)} 份，疑似扫描件/OCR 异常：{len(ocr_risks)} 份）",
        f"- **总父块 / 总子块**：{sum(s.parent_chunks for s in stats)} / {sum(s.child_chunks for s in stats)}",
        f"- **总耗时**：{sum(s.elapsed_sec for s in stats):.1f}s",
        "",
        "## 1. 逐文件解析与切片汇总",
        "",
        "| 文件名 | status | org_ids | 页数 | 总字数 | 页均字数 | 表格数 | 父/子块 | 解析器 | 耗时(s) | 状态/风险 |",
        "| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- | ---: | :--- |",
    ]

    for s in stats:
        short_name = s.filename if len(s.filename) <= 46 else s.filename[:43] + "..."
        flag_text = "；".join(s.risk_flags) if s.risk_flags else f"✅ {s.action}"
        lines.append(
            f"| {short_name} | `{s.status}` | `{','.join(s.org_ids)}` | {s.pdf_pages} | "
            f"{s.total_chars} | {s.chars_per_page} | {s.table_count} | "
            f"{s.parent_chunks}/{s.child_chunks} | `{s.parser_name}` | {s.elapsed_sec} | {flag_text} |"
        )

    lines.extend(["", "## 2. 自动风险标红摘要", ""])
    if ocr_risks:
        for s in ocr_risks:
            lines.append(f"- 🔴 **`{s.filename}`**：总字数 `{s.total_chars}`，页均 `{s.chars_per_page}`，疑似纯图片扫描件或 OCR 失败。")
    else:
        lines.append("- ✅ 未检测到总字数为 0 或页均低于 50 字的扫描件/OCR 异常文档。")

    if errors:
        for s in errors:
            lines.append(f"- 🔴 **`{s.filename}`**：处理报错 `{s.error_message}`")

    lines.extend(["", "## 3. 表格密集文档解析样例抽检", ""])
    if table_heavy:
        for s in table_heavy[:4]:
            lines.extend([
                f"### {s.filename}（共识别 {s.table_count} 处表格）",
                "",
                "```markdown",
                s.table_sample,
                "```",
                "",
            ])
    else:
        lines.append("- 本次运行未识别到表格密集文档样例。")

    lines.extend(["", "## 4. 合订本跨制度边界核查", ""])
    if combined_items:
        for s in combined_items:
            lines.append(f"### `{s.filename}`")
            lines.append(f"- `MetadataExtractor` 提取的 `title`：`{s.extracted_title}`（注意：合订本默认仅提取首个《...》，第二部制度名保留在 `filename` 中）")
            for note in s.combined_boundary_notes:
                lines.append(f"- {note}")
            lines.append("")
    else:
        lines.append("- 本次运行未包含合订本。")

    if alignment_samples:
        lines.extend([
            "## 5. 索引字段与评测口径对齐检查（PG / ES 实测抽样）",
            "",
            "对照 `eval/evaluators/retrieval.py`：`DocSpec.title` 对 `f\"{child.title} {child.filename}\"` 做子串匹配，`DocSpec.version` 对 `child.version` 做**精确匹配**。",
            "",
            "| 文件名 | PG/ES `title` | PG/ES `version` | `status` | `org_id` | 建议 `DocSpec` 写法 |",
            "| :--- | :--- | :--- | :--- | :--- | :--- |",
        ])
        for row in alignment_samples:
            short = row["filename"][:32] + "..." if len(row["filename"]) > 35 else row["filename"]
            spec_hint = f'`{{"title": "{row["es_title"]}", "version": "{row["es_version"]}"}}`'
            lines.append(
                f"| {short} | {row['es_title']} | `{row['es_version']}` | `{row['es_status']}` | `{row['es_org_id']}` | {spec_hint} |"
            )

    return "\n".join(lines) + "\n"


def print_terminal_summary(stats: Sequence[FileHealthStat]) -> None:
    """在终端打印紧凑对齐的汇总表"""
    print("\n" + "=" * 116)
    print(f"{'文件名':<42} {'状态':<10} {'权限':<10} {'页':>3} {'字数':>6} {'页均':>6} {'表':>2} {'父/子':>7} {'耗时':>5} {'结果'}")
    print("-" * 116)
    for s in stats:
        name = s.filename if len(s.filename) <= 38 else s.filename[:35] + "..."
        flag = "RISK" if s.risk_flags else s.action.upper()
        print(
            f"{name:<42} {s.status:<10} {','.join(s.org_ids):<10} "
            f"{s.pdf_pages:>3} {s.total_chars:>6} {s.chars_per_page:>6.1f} "
            f"{s.table_count:>2} {f'{s.parent_chunks}/{s.child_chunks}':>7} {s.elapsed_sec:>5.1f} {flag}"
        )
    print("=" * 116)


async def run_batch(
    manifest_path: Path,
    mode: Literal["parse-only", "ingest"],
    export_md_dir: Path,
    force: bool,
    only: str,
) -> int:
    setup_logging()
    raw_items = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = [ManifestEntry.model_validate(item) for item in raw_items]
    if only:
        entries = [e for e in entries if only.lower() in e.filename.lower() or only.lower() in e.title.lower()]
        if not entries:
            print(f"[ERROR] --only '{only}' 未匹配到任何 manifest 条目", file=sys.stderr)
            return 2

    source_dir = manifest_path.parent
    report_path = source_dir / "parse_health_report.md"

    if mode == "ingest":
        await init_db_tables()

    pipeline = IngestionPipeline()
    stats: List[FileHealthStat] = []

    try:
        for idx, entry in enumerate(entries, start=1):
            print(f"[{idx}/{len(entries)}] ({mode}) 正在处理: {entry.filename} ...", flush=True)
            stat = await process_entry(
                pipeline=pipeline,
                entry=entry,
                source_dir=source_dir,
                export_md_dir=export_md_dir,
                mode=mode,
                force=force,
            )
            stats.append(stat)
            print(
                f"    -> {stat.action} | parser={stat.parser_name} | pages={stat.pdf_pages} | "
                f"chars={stat.total_chars} | tables={stat.table_count} | "
                f"chunks={stat.parent_chunks}/{stat.child_chunks} | {stat.elapsed_sec}s",
                flush=True,
            )

        alignment_samples = None
        if mode == "ingest":
            alignment_samples = await fetch_alignment_samples(pipeline, stats)

        print_terminal_summary(stats)
        md_report = render_health_report(mode=mode, stats=stats, alignment_samples=alignment_samples)
        report_path.write_text(md_report, encoding="utf-8")
        print(f"\n体检报告已落盘: {report_path}")
        print(f"Markdown 导出目录: {export_md_dir}")
        return 1 if any(s.action == "error" for s in stats) else 0
    finally:
        if mode == "ingest":
            await close_es_client()
            await close_db_engine()


def main() -> None:
    parser = argparse.ArgumentParser(description="HR 制度 PDF 解析体检与幂等批量入库工具")
    parser.add_argument(
        "--manifest",
        default="data/policies/hr_20240703/manifest.json",
        help="manifest.json 路径",
    )
    parser.add_argument(
        "--mode",
        choices=["parse-only", "ingest"],
        default="parse-only",
        help="parse-only（仅解析体检与导出 MD）或 ingest（幂等入库 + 索引口径核验）",
    )
    parser.add_argument(
        "--export-md-dir",
        default="data/policies/hr_20240703/parsed_md",
        help="导出解析后 Markdown 的目录",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="强制清理旧数据后重新入库（默认按 SHA256 与元数据幂等跳过）",
    )
    parser.add_argument(
        "--only",
        default="",
        help="按文件名或标题子串过滤，仅处理匹配文档",
    )
    args = parser.parse_args()

    code = asyncio.run(
        run_batch(
            manifest_path=Path(args.manifest),
            mode=args.mode,
            export_md_dir=Path(args.export_md_dir),
            force=args.force,
            only=args.only.strip(),
        )
    )
    sys.exit(code)


if __name__ == "__main__":
    main()
