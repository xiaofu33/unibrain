from typing import List, Optional, Sequence
from app.schemas.retrieval import RetrievedChild
from eval.schemas import DocSpec, EvalCase, RetrievalEvalOutcome


def doc_spec_matches_child(
    child: RetrievedChild,
    spec: DocSpec,
    check_keywords: bool = True,
) -> bool:
    """判断单个检索子块是否匹配文档规范（标题/文件名 + 可选版本 + 可选关键词）"""
    haystack = f"{child.title} {child.filename}".lower()
    if spec.title.lower() not in haystack:
        return False
    if spec.version and child.version.strip().lower() != spec.version.strip().lower():
        return False
    if check_keywords and spec.keywords:
        clause_text = f"{child.section_path} {child.content}".lower()
        if not any(kw.lower() in clause_text for kw in spec.keywords):
            return False
    return True


def evaluate_retrieval(
    case: EvalCase,
    candidates: Sequence[RetrievedChild],
    k: int = 5,
) -> RetrievalEvalOutcome:
    """
    评估单条用例在 Top-K 召回上的表现：
    1. 计算首个命中期望文档的排名 first_hit_rank；
    2. 校验 expected_docs 全部关联文档是否完整覆盖（支撑 cross_ref 多文档联动）；
    3. 校验 forbidden_docs（无权限、废止旧版、被覆盖上位条款）零召回。
    """
    top_k = candidates[:k]

    # 1. 禁止文档零召回校验
    forbidden_hits: List[str] = []
    for child in top_k:
        for fdoc in case.forbidden_docs:
            if doc_spec_matches_child(child, fdoc, check_keywords=False):
                label = f"{child.title or child.filename}({child.version})"
                if label not in forbidden_hits:
                    forbidden_hits.append(label)

    # 2. 期望文档首次命中排名
    first_rank: Optional[int] = None
    if case.expected_docs:
        for rank, child in enumerate(top_k, start=1):
            if any(doc_spec_matches_child(child, edoc, check_keywords=True) for edoc in case.expected_docs):
                first_rank = rank
                break

    # 3. 多文档完整覆盖校验（特别是 cross_ref）
    missing_titles: List[str] = []
    for edoc in case.expected_docs:
        matched = any(doc_spec_matches_child(child, edoc, check_keywords=True) for child in top_k)
        if not matched:
            missing_titles.append(f"{edoc.title}({edoc.version})" if edoc.version else edoc.title)

    return RetrievalEvalOutcome(
        first_hit_rank=first_rank,
        all_expected_covered=len(missing_titles) == 0,
        missing_expected_titles=missing_titles,
        forbidden_hits=forbidden_hits,
    )
