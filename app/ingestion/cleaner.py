import re
from typing import List
from app.schemas.document import BlockType, DocumentBlock, NormalizedDocument

# 常见页脚页码与保密水印正则
_NOISE_PATTERNS = [
    re.compile(r"^第\s*\d+\s*页(\s*[/／共]\s*\d+\s*页)?$"),
    re.compile(r"^-?\s*\d+\s*-$"),
    re.compile(r"^\d+\s*/\s*\d+$"),
    re.compile(r"^(内部资料|非密普通|普通商密|核心商密|机密|秘密|绝密|严禁外传|仅供内部参考)$"),
]


def _normalize_whitespace_and_width(text: str) -> str:
    """全角数字/空格规范化，并压缩多余空白行"""
    # 全角空格转半角空格
    text = text.replace("\u3000", " ").replace("\xa0", " ")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
    cleaned_lines: List[str] = []
    for line in lines:
        if not line:
            continue
        if any(p.match(line) for p in _NOISE_PATTERNS):
            continue
        cleaned_lines.append(line)
    return "\n".join(cleaned_lines).strip()


class DocumentCleaner:
    """
    制度文档清洗与结构规范化器：
    1. 剔除页眉页脚页码、水印噪声；
    2. 规范全角/半角空白；
    3. 合并同一页/跨页的连续普通段落，保持表格与图表语义摘要完整。
    """

    def clean(self, doc: NormalizedDocument) -> NormalizedDocument:
        cleaned_blocks: List[DocumentBlock] = []

        for block in doc.blocks:
            # 优先保留 VLM 增强后的语义摘要与原始表格文本
            if block.type in (BlockType.TABLE, BlockType.IMAGE):
                parts = []
                if block.content:
                    parts.append(_normalize_whitespace_and_width(block.content))
                if block.enhanced_text:
                    parts.append(block.enhanced_text.strip())
                merged = "\n".join(p for p in parts if p).strip()
                if not merged:
                    continue
                cleaned_blocks.append(
                    block.model_copy(update={"content": merged, "image_base64": None})
                )
                continue

            cleaned_text = _normalize_whitespace_and_width(block.content)
            if not cleaned_text:
                continue

            # 合并相邻普通段落，减少单行碎片
            if (
                block.type == BlockType.PARAGRAPH
                and cleaned_blocks
                and cleaned_blocks[-1].type == BlockType.PARAGRAPH
                and cleaned_blocks[-1].page == block.page
            ):
                cleaned_blocks[-1].content = f"{cleaned_blocks[-1].content}\n{cleaned_text}"
            else:
                cleaned_blocks.append(block.model_copy(update={"content": cleaned_text}))

        return doc.model_copy(update={"blocks": cleaned_blocks})
