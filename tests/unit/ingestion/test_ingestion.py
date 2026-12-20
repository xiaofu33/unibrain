from app.ingestion.chunker import ParentChildChunker
from app.ingestion.cleaner import DocumentCleaner
from app.ingestion.metadata_extractor import MetadataExtractor
from app.ingestion.parsers.normalizer import normalize_mineru_blocks
from app.schemas.document import BlockType


def test_mineru_normalizer_and_cleaner():
    """验证 MinerU content_list 归一化与页码/水印清洗逻辑"""
    raw_blocks = [
        {"type": "title", "text": "第一章 总则", "text_level": 1, "page_idx": 0},
        {"type": "text", "text": "第一条 为规范员工休假管理，制定本办法。", "page_idx": 0},
        {"type": "text", "text": "第 1 页 共 5 页", "page_idx": 0},
        {"type": "text", "text": "内部资料", "page_idx": 0},
        {"type": "table", "table_body": "| 职级 | 年假 |\n| 员工 | 5天 |", "page_idx": 1},
    ]
    doc = normalize_mineru_blocks("测试休假办法.pdf", raw_blocks)
    assert doc.parser_name == "mineru"
    assert doc.total_pages == 2
    assert any(b.type == BlockType.TABLE for b in doc.blocks)

    cleaned = DocumentCleaner().clean(doc)
    texts = [b.content for b in cleaned.blocks]
    assert all("第 1 页" not in t for t in texts)
    assert all(t != "内部资料" for t in texts)


def test_metadata_extractor_extracts_title_and_version():
    """验证从制度文件名提取《标题》与文号版本号"""
    raw_blocks = [
        {"type": "title", "text": "第一章 总则", "text_level": 1, "page_idx": 0},
        {"type": "text", "text": "本办法适用于全体在职员工的职级晋升与年度绩效考核。", "page_idx": 0},
    ]
    doc = normalize_mineru_blocks(
        "14.关于印发《招商金科员工职级体系管理办法（2024版）》的通知-招商金科字﹝2024﹞21号.pdf",
        raw_blocks,
    )
    meta = MetadataExtractor().extract(doc, org_id="org_001")
    assert meta.org_id == "org_001"
    assert "招商金科员工职级体系管理办法" in meta.title
    assert "2024" in meta.version
    assert "职级" in meta.keywords


def test_parent_child_chunker_merges_short_sections_and_injects_context():
    """验证父子切片：短章节逻辑合并、子块绑定 parent_id 并注入头部上下文"""
    raw_blocks = [
        {"type": "title", "text": "第一章 总则", "text_level": 1, "page_idx": 0},
        {"type": "text", "text": "第一条 本制度用于规范休假管理。", "page_idx": 0},
        {"type": "title", "text": "第二章 年假标准", "text_level": 1, "page_idx": 0},
        {"type": "text", "text": "第二条 " + "员工工作满一年不满十年的，享有年休假5天。" * 25, "page_idx": 0},
        {"type": "text", "text": "第三条 " + "员工工作满十年不满二十年的，享有年休假10天。" * 25, "page_idx": 1},
    ]
    doc = DocumentCleaner().clean(
        normalize_mineru_blocks("《员工休假管理办法》2024版.pdf", raw_blocks)
    )
    meta = MetadataExtractor().extract(doc, org_id="org_a")
    chunker = ParentChildChunker(
        child_chunk_size=350,
        child_chunk_overlap=50,
        short_section_threshold=200,
    )
    parents, children = chunker.chunk(doc, meta)

    assert len(parents) >= 1
    assert len(children) >= 2
    parent_ids = {p.parent_id for p in parents}
    for child in children:
        assert child.parent_id in parent_ids
        assert child.org_id == "org_a"
        assert "[制度: 员工休假管理办法" in child.content
        assert "章节:" in child.content


def test_mineru_zip_extraction_attaches_image_base64():
    """验证 MinerU v4 结果 ZIP 包解压并自动把裁剪图片挂载为 image_base64"""
    import io
    import json
    import zipfile
    from app.ingestion.parsers.mineru_parser import MinerUParser

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "demo_content_list.json",
            json.dumps(
                [
                    {"type": "title", "text": "第一章 审批流程", "text_level": 1, "page_idx": 0},
                    {"type": "image", "img_path": "images/flow_1.png", "page_idx": 0},
                ],
                ensure_ascii=False,
            ),
        )
        zf.writestr("full.md", "# 第一章 审批流程\n")
        zf.writestr("images/flow_1.png", b"\x89PNG\r\n\x1a\nfake")

    content_list, raw_md = MinerUParser.extract_from_result_zip(buf.getvalue())
    assert len(content_list) == 2
    assert content_list[1].get("image_base64")
    assert "审批流程" in raw_md


def test_recursive_text_splitter_respects_size_and_overlap():
    """验证自研递归切分器在中文标点切分、重叠保留与无标点硬切分下的边界行为"""
    from app.ingestion.chunker import RecursiveTextSplitter

    splitter = RecursiveTextSplitter(chunk_size=30, chunk_overlap=8)

    # 1. 中文句子按句号切分并保留重叠
    text = "第一条差旅住宿需提前审批。第二条超标部分原则上由个人承担。第三条特殊情况经分管领导批准。"
    chunks = splitter.split_text(text)
    assert len(chunks) >= 2
    assert all(len(c) <= 30 for c in chunks)

    # 2. 无标点连续长文本触发字符级硬切分，并保持重叠
    dense = "甲" * 15 + "乙" * 15 + "丙" * 15 + "丁" * 15
    dense_chunks = splitter.split_text(dense)
    assert len(dense_chunks) >= 2
    assert all(len(c) <= 30 for c in dense_chunks)
    assert dense_chunks[0][-8:] == dense_chunks[1][:8]
