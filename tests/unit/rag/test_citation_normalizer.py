import pytest
from app.rag.citation_normalizer import (
    normalize_book_titles,
    normalize_book_titles_stream,
)


def test_normalize_typo_and_abbreviation():
    titles = [
        "招商局金融科技有限公司绩效管理规定",
        "招商金融科技市场化项目奖励办法（试行）",
    ]
    text = (
        "根据《招商金科绩效管理规定》和《招商金融科技市场化业务奖励办法（试行）》，"
        "以及原文提到的《离职申请表》执行。"
    )
    context = "依据原文规定，员工须填写《离职申请表》。"

    fixed = normalize_book_titles(text, canonical_titles=titles, context_text=context)

    assert "《招商局金融科技有限公司绩效管理规定》" in fixed
    assert "《招商金融科技市场化项目奖励办法（试行）》" in fixed
    # 上下文原文已存在的表单书名号必须原样保留
    assert "《离职申请表》" in fixed


def test_does_not_mask_hallucinated_title():
    titles = ["招商局金融科技有限公司绩效管理规定"]
    text = "根据《不存在的员工福利补贴管理办法》，可以报销。"

    fixed = normalize_book_titles(text, canonical_titles=titles, context_text="")

    # 编造制度名不得被误替换，保留交由护栏拦截
    assert "《不存在的员工福利补贴管理办法》" in fixed


@pytest.mark.asyncio
async def test_normalize_stream_across_chunks():
    titles = ["招商金融科技市场化项目奖励办法（试行）"]
    chunks = ["依据《招商金融科技", "市场化业务", "奖励办法（试行）》第四条执行。"]

    async def _gen():
        for c in chunks:
            yield c

    out_parts = []
    async for piece in normalize_book_titles_stream(_gen(), canonical_titles=titles):
        out_parts.append(piece)

    assert "".join(out_parts) == "依据《招商金融科技市场化项目奖励办法（试行）》第四条执行。"
