import re
from typing import Any, Dict, List
from app.schemas.document import BlockType, DocumentBlock, NormalizedDocument

# 匹配 Markdown 标题行（# / ## / ###）
_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+)$")
# 匹配典型中式制度文档层级标题（章 / 节 / 条）
_CHAPTER_RE = re.compile(r"^第[一二三四五六七八九十百零\d]+章[\s　：:]*.*$")
_SECTION_RE = re.compile(r"^第[一二三四五六七八九十百零\d]+节[\s　：:]*.*$")
_ARTICLE_RE = re.compile(r"^第[一二三四五六七八九十百零\d]+条[\s　：:]*.*$")


def infer_heading_level(text: str) -> int:
    """根据中式制度公文惯例推断标题层级：1=章, 2=节, 3=条, 0=正文"""
    stripped = text.strip()
    if not stripped or len(stripped) > 80:
        return 0
    if _CHAPTER_RE.match(stripped):
        return 1
    if _SECTION_RE.match(stripped):
        return 2
    if _ARTICLE_RE.match(stripped):
        return 3
    return 0


def normalize_mineru_blocks(
    filename: str,
    content_list: List[Dict[str, Any]],
    raw_markdown: str = "",
) -> NormalizedDocument:
    """
    Document Normalization 适配器：
    将 MinerU 输出的 content_list JSON（type: title/text/table/image/equation）
    映射为系统统一的 DocumentBlock（heading/paragraph/table/image）。
    """
    blocks: List[DocumentBlock] = []
    max_page = 1

    for item in content_list:
        raw_type = str(item.get("type", "text")).lower()
        page = int(item.get("page_idx", item.get("page", 0))) + (
            1 if "page_idx" in item else 0
        )
        page = max(page, 1)
        max_page = max(max_page, page)
        bbox = item.get("bbox")

        if raw_type in ("title", "heading", "header"):
            text = str(item.get("text", item.get("content", ""))).strip()
            if not text:
                continue
            level = int(item.get("text_level", 0)) or infer_heading_level(text) or 1
            blocks.append(
                DocumentBlock(
                    type=BlockType.HEADING,
                    content=text,
                    level=min(max(level, 1), 3),
                    page=page,
                    bbox=bbox,
                )
            )
        elif raw_type == "table":
            table_body = str(
                item.get("table_body") or item.get("text") or item.get("content") or ""
            ).strip()
            caption = " ".join(item.get("table_caption", [])) if isinstance(item.get("table_caption"), list) else str(item.get("table_caption", ""))
            combined = f"{caption}\n{table_body}".strip()
            blocks.append(
                DocumentBlock(
                    type=BlockType.TABLE,
                    content=combined,
                    page=page,
                    bbox=bbox,
                    image_base64=item.get("image_base64"),
                )
            )
        elif raw_type in ("image", "figure"):
            caption = " ".join(item.get("img_caption", [])) if isinstance(item.get("img_caption"), list) else str(item.get("img_caption", ""))
            blocks.append(
                DocumentBlock(
                    type=BlockType.IMAGE,
                    content=caption.strip(),
                    page=page,
                    bbox=bbox,
                    image_base64=item.get("image_base64"),
                    extra={"img_path": item.get("img_path", "")},
                )
            )
        else:
            text = str(item.get("text", item.get("content", ""))).strip()
            if not text:
                continue
            inferred = infer_heading_level(text)
            if inferred > 0:
                blocks.append(
                    DocumentBlock(
                        type=BlockType.HEADING,
                        content=text,
                        level=inferred,
                        page=page,
                        bbox=bbox,
                    )
                )
            else:
                blocks.append(
                    DocumentBlock(
                        type=BlockType.PARAGRAPH,
                        content=text,
                        page=page,
                        bbox=bbox,
                    )
                )

    if not blocks and raw_markdown:
        return normalize_markdown(filename, raw_markdown, parser_name="mineru")

    return NormalizedDocument(
        filename=filename,
        parser_name="mineru",
        total_pages=max_page,
        blocks=blocks,
        raw_markdown=raw_markdown,
    )


def normalize_markdown(
    filename: str,
    markdown_text: str,
    parser_name: str = "markdown",
) -> NormalizedDocument:
    """将 Markdown 或纯文本归一化为统一的 NormalizedDocument"""
    blocks: List[DocumentBlock] = []
    current_para: List[str] = []
    current_table: List[str] = []

    def flush_para() -> None:
        if current_para:
            text = "\n".join(current_para).strip()
            if text:
                blocks.append(DocumentBlock(type=BlockType.PARAGRAPH, content=text, page=1))
            current_para.clear()

    def flush_table() -> None:
        if current_table:
            text = "\n".join(current_table).strip()
            if text:
                blocks.append(DocumentBlock(type=BlockType.TABLE, content=text, page=1))
            current_table.clear()

    for raw_line in markdown_text.splitlines():
        line = raw_line.strip()
        if not line:
            flush_para()
            flush_table()
            continue

        # 检测 Markdown 表格行
        if line.startswith("|") and line.endswith("|"):
            flush_para()
            current_table.append(line)
            continue
        flush_table()

        # 检测 Markdown 标题行
        md_match = _MD_HEADING_RE.match(line)
        if md_match:
            flush_para()
            level = min(len(md_match.group(1)), 3)
            blocks.append(
                DocumentBlock(
                    type=BlockType.HEADING,
                    content=md_match.group(2).strip(),
                    level=level,
                    page=1,
                )
            )
            continue

        # 检测中式制度“第X章/第X节”标题行
        inferred = infer_heading_level(line)
        if inferred in (1, 2):
            flush_para()
            blocks.append(
                DocumentBlock(
                    type=BlockType.HEADING,
                    content=line,
                    level=inferred,
                    page=1,
                )
            )
            continue

        current_para.append(line)

    flush_para()
    flush_table()

    return NormalizedDocument(
        filename=filename,
        parser_name=parser_name,
        total_pages=1,
        blocks=blocks,
        raw_markdown=markdown_text,
    )
