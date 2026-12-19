import base64
from pathlib import Path
from typing import List
from app.core.logging import get_logger
from app.ingestion.parsers.base import BaseParser
from app.ingestion.parsers.normalizer import infer_heading_level, normalize_markdown
from app.schemas.document import BlockType, DocumentBlock, NormalizedDocument

logger = get_logger(__name__)


class FallbackDocumentParser(BaseParser):
    """
    本地兜底解析器：
    - PDF 使用 PyMuPDF 逐页提取文本块、检测表格与内嵌图片（供 VLM 增强）；
    - Markdown / TXT 直接归一化。
    确保在未启动 MinerU 服务时本地也能完整跑通离线入库管道。
    """

    name = "pymupdf_fallback"

    async def parse(self, file_path: str, filename: str) -> NormalizedDocument:
        ext = Path(filename).suffix.lower()
        if ext == ".pdf":
            return self._parse_pdf(file_path, filename)

        text = Path(file_path).read_text(encoding="utf-8", errors="ignore")
        return normalize_markdown(filename, text, parser_name="text_fallback")

    def _parse_pdf(self, file_path: str, filename: str) -> NormalizedDocument:
        # 延迟导入 PyMuPDF，避免 API 服务启动和常规问答时常驻占用大量内存
        import fitz

        blocks: List[DocumentBlock] = []
        raw_pages: List[str] = []

        with fitz.open(file_path) as doc:
            total_pages = len(doc)
            for page_idx, page in enumerate(doc, start=1):
                page_text = page.get_text("text") or ""
                raw_pages.append(page_text)

                # 1. 尝试识别页面中的结构化表格
                table_bboxes = []
                try:
                    tables = page.find_tables()
                    for tbl in tables.tables:
                        md_table = tbl.to_markdown()
                        if md_table and md_table.strip():
                            table_bboxes.append(tbl.bbox)
                            # 截取表格区域图片，便于 VLM 识别合并单元格
                            clip = fitz.Rect(tbl.bbox)
                            pix = page.get_pixmap(clip=clip, dpi=150)
                            img_b64 = base64.b64encode(pix.tobytes("png")).decode("utf-8")
                            blocks.append(
                                DocumentBlock(
                                    type=BlockType.TABLE,
                                    content=md_table.strip(),
                                    page=page_idx,
                                    bbox=list(tbl.bbox),
                                    image_base64=img_b64,
                                )
                            )
                except Exception:
                    pass

                # 2. 提取常规文本行并识别章节标题
                for line in page_text.splitlines():
                    stripped = line.strip()
                    if not stripped:
                        continue
                    level = infer_heading_level(stripped)
                    if level in (1, 2):
                        blocks.append(
                            DocumentBlock(
                                type=BlockType.HEADING,
                                content=stripped,
                                level=level,
                                page=page_idx,
                            )
                        )
                    else:
                        blocks.append(
                            DocumentBlock(
                                type=BlockType.PARAGRAPH,
                                content=stripped,
                                page=page_idx,
                            )
                        )

                # 3. 检测页面大尺寸图片（流程图/组织架构图）供 VLM 转写
                for img_info in page.get_images(full=True):
                    xref = img_info[0]
                    try:
                        base_img = doc.extract_image(xref)
                        width = base_img.get("width", 0)
                        height = base_img.get("height", 0)
                        # 过滤页眉 Logo/小图标，仅保留有业务语义的大图
                        if width >= 200 and height >= 150:
                            img_b64 = base64.b64encode(base_img["image"]).decode("utf-8")
                            blocks.append(
                                DocumentBlock(
                                    type=BlockType.IMAGE,
                                    content="",
                                    page=page_idx,
                                    image_base64=img_b64,
                                )
                            )
                    except Exception:
                        continue

        logger.info(
            "PyMuPDF 兜底解析完成: %s (共 %d 页, %d 块)",
            filename,
            total_pages,
            len(blocks),
        )
        return NormalizedDocument(
            filename=filename,
            parser_name=self.name,
            total_pages=total_pages,
            blocks=blocks,
            raw_markdown="\n\n".join(raw_pages),
        )
