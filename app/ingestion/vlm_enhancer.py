import asyncio
from typing import Optional
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.llm.vlm_client import VLMClient
from app.schemas.document import BlockType, DocumentBlock, NormalizedDocument

logger = get_logger(__name__)

_TABLE_ENHANCE_PROMPT = (
    "你是企业制度文档分析专家。请将表格核心规则（含跨行/跨列合并单元格的对应关系）"
    "提炼为紧凑的中文条目，保留关键职级、数值、天数与适用条件，严格控制在 300 字以内，"
    "禁止输出客套话或编造内容。"
)

_IMAGE_ENHANCE_PROMPT = (
    "你是企业制度文档分析专家。若图片仅包含纯公文文字、红头、印章或无业务语义的装饰图，"
    "请只回复 NONE（不要输出其他任何字符）。"
    "若图片包含审批流程图、组织架构图或规则示意图，请用简洁的中文箭头步骤（如 A→B→C）"
    "描述核心节点与流转条件，严格控制在 300 字以内，严禁编造。"
)


def _is_empty_or_none(text: str) -> bool:
    cleaned = text.strip().strip("`'\".。").upper()
    return not cleaned or cleaned == "NONE" or cleaned.startswith("NONE\n")


class VLMEnhancer:
    """
    混合策略 VLM 语义增强器（支持并发控制与无效图早退）：
    常规文本页直接走 MinerU/文本提取，仅对 TABLE / IMAGE 块并发触发 VLM 转写，
    通过紧缩 Prompt 与 NONE 早退机制显著降低耗时并避免噪声写入知识库。
    """

    def __init__(
        self,
        vlm_client: Optional[VLMClient] = None,
        max_concurrency: int = 3,
    ):
        self.vlm_client = vlm_client or VLMClient()
        self.max_concurrency = max_concurrency

    async def enhance(self, doc: NormalizedDocument) -> NormalizedDocument:
        if not settings.ENABLE_VLM_ENHANCE:
            return doc

        sem = asyncio.Semaphore(self.max_concurrency)

        async def _enhance_block(block: DocumentBlock) -> bool:
            async with sem:
                if block.type == BlockType.TABLE:
                    if block.image_base64:
                        desc = await self.vlm_client.describe_image(
                            block.image_base64, _TABLE_ENHANCE_PROMPT
                        )
                    else:
                        desc = await self.vlm_client.describe_table_text(
                            block.content, _TABLE_ENHANCE_PROMPT
                        )
                    if desc and not _is_empty_or_none(desc):
                        block.enhanced_text = f"【表格语义摘要】\n{desc}"
                        return True
                elif block.type == BlockType.IMAGE and block.image_base64:
                    desc = await self.vlm_client.describe_image(
                        block.image_base64, _IMAGE_ENHANCE_PROMPT
                    )
                    if desc and not _is_empty_or_none(desc):
                        block.enhanced_text = f"【图表语义摘要】\n{desc}"
                        return True
                return False

        target_blocks = [
            b
            for b in doc.blocks
            if b.type == BlockType.TABLE or (b.type == BlockType.IMAGE and b.image_base64)
        ]
        if not target_blocks:
            return doc

        results = await asyncio.gather(*(_enhance_block(b) for b in target_blocks))
        enhanced_count = sum(1 for ok in results if ok)
        logger.info(
            "VLM 图表增强完成: %s (有效增强 %d / %d 个图表块)",
            doc.filename,
            enhanced_count,
            len(target_blocks),
        )
        return doc
