import hashlib
import re
from typing import Callable, List, Sequence, Tuple
from app.core.config import settings
from app.schemas.document import (
    BlockType,
    ChildChunkSchema,
    DocumentMetadata,
    NormalizedDocument,
    ParentChunkSchema,
)

# 适合逻辑合并的典型短章节标题
_MERGEABLE_SHORT_TITLES = ("总则", "适用范围", "术语定义", "定义", "附则", "目的")
# 按“第X条”切分条款语义单元
_ARTICLE_SPLIT_RE = re.compile(r"(?=\n?第[一二三四五六七八九十百零\d]+条[\s　：:])")


class RecursiveTextSplitter:
    """
    轻量纯 Python 递归字符切分器（零第三方框架依赖）：
    按分隔符优先级逐级切分长文本，并在相邻块之间保留 chunk_overlap 字符重叠。
    """

    def __init__(
        self,
        chunk_size: int = 400,
        chunk_overlap: int = 60,
        separators: Sequence[str] = ("\n\n", "\n", "。", "；", "，", " ", ""),
        length_function: Callable[[str], int] = len,
    ):
        if chunk_size <= 0:
            raise ValueError("chunk_size 必须大于 0")
        if chunk_overlap < 0 or chunk_overlap >= chunk_size:
            raise ValueError("chunk_overlap 必须满足 0 <= chunk_overlap < chunk_size")
        self.chunk_size = chunk_size
        self.chunk_overlap = chunk_overlap
        self.separators = tuple(separators)
        self.length_function = length_function

    def split_text(self, text: str) -> List[str]:
        """将输入文本递归切分为不超过 chunk_size 的片段列表"""
        return self._split_recursive(text, self.separators)

    def _split_recursive(self, text: str, separators: Sequence[str]) -> List[str]:
        if not text:
            return []
        if self.length_function(text) <= self.chunk_size:
            stripped = text.strip()
            return [stripped] if stripped else []

        # 选择当前文本中命中的最高优先级分隔符
        separator = separators[-1] if separators else ""
        next_separators: Sequence[str] = ()
        for idx, sep in enumerate(separators):
            if sep == "":
                separator = ""
                next_separators = ()
                break
            if sep in text:
                separator = sep
                next_separators = separators[idx + 1 :]
                break

        splits = text.split(separator) if separator else list(text)
        final_chunks: List[str] = []
        good_splits: List[str] = []

        for part in splits:
            if self.length_function(part) <= self.chunk_size:
                good_splits.append(part)
            else:
                if good_splits:
                    final_chunks.extend(self._merge_splits(good_splits, separator))
                    good_splits = []
                if not next_separators:
                    final_chunks.extend(self._hard_split(part))
                else:
                    final_chunks.extend(self._split_recursive(part, next_separators))

        if good_splits:
            final_chunks.extend(self._merge_splits(good_splits, separator))

        return final_chunks

    def _hard_split(self, text: str) -> List[str]:
        """无可用分隔符时按固定步长硬切分，保证不超长且保留重叠"""
        step = self.chunk_size - self.chunk_overlap
        chunks: List[str] = []
        for start in range(0, len(text), step):
            piece = text[start : start + self.chunk_size].strip()
            if piece:
                chunks.append(piece)
            if start + self.chunk_size >= len(text):
                break
        return chunks

    def _merge_splits(self, splits: List[str], separator: str) -> List[str]:
        """按 chunk_size 与 chunk_overlap 滑动合并细碎片段"""
        sep_len = self.length_function(separator)
        docs: List[str] = []
        current_parts: List[str] = []
        total_len = 0

        for part in splits:
            part_len = self.length_function(part)
            added_len = part_len + (sep_len if current_parts else 0)

            if current_parts and total_len + added_len > self.chunk_size:
                merged = separator.join(current_parts).strip()
                if merged:
                    docs.append(merged)

                # 收缩窗口至不超过 chunk_overlap，同时确保放入新片段后不超限
                while current_parts and (
                    total_len > self.chunk_overlap
                    or (total_len + part_len + sep_len > self.chunk_size and total_len > 0)
                ):
                    removed = current_parts.pop(0)
                    total_len -= self.length_function(removed) + (sep_len if current_parts else 0)

            current_parts.append(part)
            total_len += part_len + (sep_len if len(current_parts) > 1 else 0)

        if current_parts:
            merged = separator.join(current_parts).strip()
            if merged:
                docs.append(merged)

        return docs


class ParentChildChunker:
    """
    制度文档父子切片器：
    1. Parent Chunk：按“章”边界切分，短章节（如总则/适用范围/附则）逻辑合并，保留完整制度上下文（存 PG）；
    2. Child Chunk：在父块内部按“条/款”语义单元 + 递归切分（300~500 字，overlap 50~80 字），
       并在头部注入 [制度标题 | 版本 | 章节路径 | 关键词] 上下文前缀（存 ES 8.x）。
    """

    def __init__(
        self,
        child_chunk_size: int = settings.CHILD_CHUNK_SIZE,
        child_chunk_overlap: int = settings.CHILD_CHUNK_OVERLAP,
        short_section_threshold: int = settings.SHORT_SECTION_MERGE_THRESHOLD,
    ):
        self.child_chunk_size = child_chunk_size
        self.child_chunk_overlap = child_chunk_overlap
        self.short_section_threshold = short_section_threshold
        self.recursive_splitter = RecursiveTextSplitter(
            chunk_size=self.child_chunk_size,
            chunk_overlap=self.child_chunk_overlap,
            separators=("\n\n", "\n", "。", "；", "，", " ", ""),
            length_function=len,
        )

    @staticmethod
    def _make_id(prefix: str, seed: str) -> str:
        return f"{prefix}_{hashlib.sha256(seed.encode('utf-8')).hexdigest()[:20]}"

    def _group_into_raw_sections(self, doc: NormalizedDocument) -> List[dict]:
        """按一级标题（章）将归一化块聚合为原始章节"""
        sections: List[dict] = []
        current = {
            "section_title": "前言/正文",
            "sub_heading": "",
            "pages": [],
            "texts": [],
        }

        for block in doc.blocks:
            if block.type == BlockType.HEADING and block.level == 1:
                if current["texts"]:
                    sections.append(current)
                current = {
                    "section_title": block.content.strip(),
                    "sub_heading": "",
                    "pages": [block.page],
                    "texts": [block.content.strip()],
                }
            elif block.type == BlockType.HEADING and block.level >= 2:
                current["sub_heading"] = block.content.strip()
                current["pages"].append(block.page)
                current["texts"].append(block.content.strip())
            else:
                current["pages"].append(block.page)
                current["texts"].append(block.content.strip())

        if current["texts"]:
            sections.append(current)
        return sections

    def _merge_short_sections(self, raw_sections: List[dict]) -> List[dict]:
        """对过短的章节（尤其是总则、适用范围、附则等）执行逻辑合并，减少碎片父块"""
        if len(raw_sections) <= 1:
            return raw_sections

        merged: List[dict] = []
        for sec in raw_sections:
            sec_text = "\n".join(sec["texts"])
            is_short = len(sec_text) < self.short_section_threshold
            is_mergeable_title = any(t in sec["section_title"] for t in _MERGEABLE_SHORT_TITLES)

            if merged and (is_short or is_mergeable_title):
                prev_text = "\n".join(merged[-1]["texts"])
                # 合并后控制单父块不超过 6000 字，防止单章过长
                if len(prev_text) + len(sec_text) <= 6000:
                    merged[-1]["section_title"] = f"{merged[-1]['section_title']} / {sec['section_title']}"
                    merged[-1]["pages"].extend(sec["pages"])
                    merged[-1]["texts"].extend(sec["texts"])
                    continue

            merged.append(sec)
        return merged

    def _split_into_child_texts(self, parent_content: str) -> List[str]:
        """在父块内部先按条款语义单元切分，再对超长条款递归细分"""
        raw_units = [u.strip() for u in _ARTICLE_SPLIT_RE.split(parent_content) if u.strip()]
        if not raw_units:
            raw_units = [parent_content.strip()]

        child_texts: List[str] = []
        buffer = ""

        for unit in raw_units:
            if len(unit) > self.child_chunk_size:
                if buffer:
                    child_texts.append(buffer.strip())
                    buffer = ""
                child_texts.extend(self.recursive_splitter.split_text(unit))
            else:
                # 相邻短条款合并至接近 child_chunk_size，避免过碎
                if buffer and len(buffer) + len(unit) + 1 <= self.child_chunk_size:
                    buffer = f"{buffer}\n{unit}"
                else:
                    if buffer:
                        child_texts.append(buffer.strip())
                    buffer = unit

        if buffer:
            child_texts.append(buffer.strip())

        return [t for t in child_texts if t.strip()]

    def chunk(
        self,
        doc: NormalizedDocument,
        meta: DocumentMetadata,
    ) -> Tuple[List[ParentChunkSchema], List[ChildChunkSchema]]:
        """执行父子双层切片，返回 (ParentChunkSchema 列表, ChildChunkSchema 列表)"""
        raw_sections = self._group_into_raw_sections(doc)
        merged_sections = self._merge_short_sections(raw_sections)

        parents: List[ParentChunkSchema] = []
        children: List[ChildChunkSchema] = []
        kw_str = "、".join(meta.keywords[:5])

        for p_idx, sec in enumerate(merged_sections):
            section_path = sec["section_title"]
            pages = sec["pages"] or [1]
            page_start = min(pages)
            page_end = max(pages)
            parent_content = "\n".join(sec["texts"]).strip()
            if not parent_content:
                continue

            parent_id = self._make_id("p", f"{meta.doc_id}:{p_idx}:{section_path}")
            parent = ParentChunkSchema(
                parent_id=parent_id,
                doc_id=meta.doc_id,
                org_id=meta.org_id,
                parent_index=p_idx,
                section_path=section_path,
                page_start=page_start,
                page_end=page_end,
                content=parent_content,
                metadata={
                    "title": meta.title,
                    "doc_group_id": meta.doc_group_id or meta.doc_id,
                    "filename": meta.filename,
                    "version": meta.version,
                    "revision_seq": meta.revision_seq,
                    "effective_date": meta.effective_date,
                    "status": meta.status,
                    "keywords": meta.keywords,
                },
            )
            parents.append(parent)

            # 切分子块并在头部注入上下文信息（解决片段孤岛）
            child_texts = self._split_into_child_texts(parent_content)
            for c_idx, raw_child in enumerate(child_texts):
                header_prefix = (
                    f"[制度: {meta.title} | 版本: {meta.version} | 章节: {section_path}"
                    + (f" | 关键词: {kw_str}" if kw_str else "")
                    + "]\n"
                )
                enriched_content = f"{header_prefix}{raw_child}"
                child_id = self._make_id("c", f"{parent_id}:{c_idx}:{raw_child[:40]}")

                children.append(
                    ChildChunkSchema(
                        child_id=child_id,
                        parent_id=parent_id,
                        doc_id=meta.doc_id,
                        doc_group_id=meta.doc_group_id or meta.doc_id,
                        org_id=meta.org_id,
                        parent_index=p_idx,
                        child_index=c_idx,
                        title=meta.title,
                        filename=meta.filename,
                        version=meta.version,
                        revision_seq=meta.revision_seq,
                        status=meta.status,
                        section_path=section_path,
                        page=page_start,
                        summary=meta.summary,
                        keywords=meta.keywords,
                        content=enriched_content,
                        raw_content=raw_child,
                    )
                )

        return parents, children
