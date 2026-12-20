"""回答正文书名号引用归一化工具（修复模型对召回制度全称的轻微简称/笔误，同时绝不掩盖编造制度名）"""

from difflib import SequenceMatcher
import re
from typing import AsyncIterator, List, Optional, Sequence

_BOOK_TITLE_RE = re.compile(r"《([^《》\n]{2,80})》")
_MAX_BUFFER_LEN = 84


def _normalize(text: str) -> str:
    cleaned = re.sub(r"\.(pdf|docx?|md|txt)$", "", text.strip(), flags=re.IGNORECASE)
    return re.sub(r"\s+", "", cleaned).lower()


def _is_ordered_subsequence(short: str, full: str) -> bool:
    """判断 short 是否为 full 的有序子序列（典型中文机构简称，如 招商金科 -> 招商局金融科技有限公司）"""
    if len(short) < 4 or len(short) >= len(full):
        return False
    it = iter(full)
    return all(ch in it for ch in short)


def _find_canonical_title(
    raw_mention: str,
    canonical_titles: Sequence[str],
    normalized_context: str,
) -> Optional[str]:
    """
    若书名号提及内容未在召回全称或上下文原文中精确出现，
    且与某份召回文档全称唯一高置信匹配（高编辑相似度或合法有序简称），则返回规范全称；
    否则返回 None（保持原样，不掩盖真正的幻觉引用）。
    """
    norm_mention = _normalize(raw_mention)
    if not norm_mention:
        return None

    # 已精确匹配召回标题或上下文原文（含交叉引用表单/外部制度）时，原样保留
    if norm_mention in normalized_context:
        return None

    norm_candidates = [(t, _normalize(t)) for t in canonical_titles if t and t.strip()]
    for _, norm_t in norm_candidates:
        if norm_mention == norm_t or norm_mention in norm_t or norm_t in norm_mention:
            return None

    best_title: Optional[str] = None
    best_score = 0.0
    second_score = 0.0

    for orig_t, norm_t in norm_candidates:
        ratio = SequenceMatcher(None, norm_mention, norm_t).ratio()
        # 合法有序简称判定：须为完整有序子序列，且占全称至少 50% 字符并共享尾部制度类型词（至少 4 字）
        is_abbrev = (
            _is_ordered_subsequence(norm_mention, norm_t)
            and len(norm_mention) / max(len(norm_t), 1) >= 0.50
            and norm_mention[-4:] == norm_t[-4:]
        )
        score = max(ratio, 0.85 if is_abbrev else 0.0)
        if score > best_score:
            second_score = best_score
            best_score = score
            best_title = orig_t
        elif score > second_score:
            second_score = score

    # 仅在置信度足够高且与次优候选存在明确区分度时执行归一化
    if best_title and best_score >= 0.78 and (best_score - second_score) >= 0.08:
        return best_title
    return None


def normalize_book_titles(
    text: str,
    canonical_titles: Sequence[str],
    context_text: str = "",
) -> str:
    """非流式全文书名号归一化"""
    if not text or not canonical_titles or "《" not in text:
        return text
    unique_titles = list(dict.fromkeys(t.strip() for t in canonical_titles if t and t.strip()))
    if not unique_titles:
        return text
    normalized_context = _normalize(context_text) if context_text else ""

    def _replace(match: re.Match[str]) -> str:
        raw = match.group(1)
        canonical = _find_canonical_title(raw, unique_titles, normalized_context)
        return f"《{canonical}》" if canonical else match.group(0)

    return _BOOK_TITLE_RE.sub(_replace, text)


async def normalize_book_titles_stream(
    stream: AsyncIterator[str],
    canonical_titles: Sequence[str],
    context_text: str = "",
) -> AsyncIterator[str]:
    """流式书名号归一化：仅在遇到 `《` 后短暂缓冲至配对 `》`，其余文本零延迟直出"""
    unique_titles = list(dict.fromkeys(t.strip() for t in canonical_titles if t and t.strip()))
    if not unique_titles:
        async for chunk in stream:
            yield chunk
        return

    normalized_context = _normalize(context_text) if context_text else ""
    buf = ""

    async for chunk in stream:
        if not chunk:
            continue
        if not buf and "《" not in chunk:
            yield chunk
            continue

        buf += chunk
        while buf:
            start = buf.find("《")
            if start == -1:
                yield buf
                buf = ""
                break
            if start > 0:
                yield buf[:start]
                buf = buf[start:]

            end = buf.find("》", 1)
            newline = buf.find("\n", 1)
            # 若出现换行或超长仍未闭合，说明非标准书名号，直接放行
            if (newline != -1 and (end == -1 or newline < end)) or (
                end == -1 and len(buf) > _MAX_BUFFER_LEN
            ):
                yield buf[0]
                buf = buf[1:]
                continue

            if end == -1:
                # 等待后续分片闭合 `》`
                break

            raw_mention = buf[1:end]
            canonical = _find_canonical_title(raw_mention, unique_titles, normalized_context)
            yield f"《{canonical}》" if canonical else buf[: end + 1]
            buf = buf[end + 1 :]

    if buf:
        yield buf
