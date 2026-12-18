import hashlib
import re
from pathlib import Path
from typing import List, Optional
from app.schemas.document import DocumentMetadata, NormalizedDocument

# 提取《制度名称》
_BOOK_TITLE_RE = re.compile(r"《([^》]+)》")
# 提取文号或年份版本（例如：招商金科字﹝2024﹞21号、2024版、2025）
_DOC_NO_RE = re.compile(r"([\u4e00-\u9fa5]{2,12}字[〔﹝\[\(]?\d{4}[〕﹞\]\)]?\s*\d+\s*号)")
_YEAR_VER_RE = re.compile(r"(20\d{2}\s*版|20\d{2})")
_DATE_RE = re.compile(r"(20\d{2}[-年./]\d{1,2}[-月./]\d{1,2}日?)")
# 提取中式制度高频业务关键词（无需 LLM 也能稳定提取基础关键词）
_KEYWORD_HINTS = [
    "考勤", "休假", "年假", "病假", "事假", "打卡", "绩效", "职级", "晋升",
    "培训", "讲师", "内部推荐", "入职", "离职", "报销", "差旅", "奖励",
    "科技成果", "云打印", "IT", "审批", "薪酬", "试用期", "加班",
]


class MetadataExtractor:
    """
    制度文档元数据提取器：
    补充 doc_id、org_id、title、version、effective_date、summary、keywords 等结构化与语义元数据。
    """

    @staticmethod
    def build_doc_id(filename: str, org_id: str) -> str:
        """基于 org_id + filename 生成稳定幂等的 doc_id"""
        raw = f"{org_id}::{filename}".encode("utf-8")
        return hashlib.sha256(raw).hexdigest()[:24]

    def extract(
        self,
        doc: NormalizedDocument,
        org_id: str = "default",
        version: Optional[str] = None,
        effective_date: Optional[str] = None,
        status: str = "active",
        doc_id: Optional[str] = None,
        doc_group_id: Optional[str] = None,
        revision_seq: int = 1,
        content_hash: str = "",
        supersedes_doc_id: Optional[str] = None,
        storage_path: str = "",
    ) -> DocumentMetadata:
        filename = doc.filename
        stem = Path(filename).stem
        head_text = "\n".join(b.content for b in doc.blocks[:8])[:1500]

        # 1. 提取制度标题
        title_match = _BOOK_TITLE_RE.search(filename) or _BOOK_TITLE_RE.search(head_text)
        title = title_match.group(1).strip() if title_match else stem

        # 2. 提取版本或文号
        resolved_version = (version or "").strip()
        if not resolved_version:
            no_match = _DOC_NO_RE.search(filename) or _DOC_NO_RE.search(head_text)
            if no_match:
                resolved_version = re.sub(r"\s+", "", no_match.group(1))
            else:
                ver_match = _YEAR_VER_RE.search(filename) or _YEAR_VER_RE.search(head_text)
                resolved_version = ver_match.group(1).replace(" ", "") if ver_match else "v1"

        # 3. 提取生效日期
        resolved_date = (effective_date or "").strip()
        if not resolved_date:
            date_match = _DATE_RE.search(head_text)
            if date_match:
                resolved_date = date_match.group(1)

        # 4. 生成文档级摘要与关键词
        summary = re.sub(r"\s+", " ", head_text)[:220].strip()
        combined_for_kw = f"{title} {head_text}"
        keywords: List[str] = [kw for kw in _KEYWORD_HINTS if kw in combined_for_kw]
        if not keywords:
            keywords = [title[:12]]

        resolved_doc_id = (doc_id or "").strip() or self.build_doc_id(filename, org_id)
        resolved_group_id = (doc_group_id or "").strip() or resolved_doc_id

        return DocumentMetadata(
            doc_id=resolved_doc_id,
            doc_group_id=resolved_group_id,
            org_id=org_id,
            title=title,
            filename=filename,
            version=resolved_version,
            revision_seq=revision_seq,
            effective_date=resolved_date,
            status=status,
            content_hash=content_hash,
            supersedes_doc_id=supersedes_doc_id,
            storage_path=storage_path or filename,
            summary=summary,
            keywords=keywords[:8],
        )
