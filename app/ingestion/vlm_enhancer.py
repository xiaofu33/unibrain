import asyncio
from typing import Optional
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.llm.vlm_client import VLMClient
from app.schemas.document import BlockType, DocumentBlock, NormalizedDocument

logger = get_logger(__name__)

_TABLE_ENHANCE_PROMPT = (
    "你是企业制度文档分析专家。请仔细分析该制度表格（特别注意跨行/跨列合并单元格的从属关系），"
    "将其完整、准确地改写为语义清晰、便于检索的中文条款描述，保留所有数值、职级、天数与适用条件，"
    "严禁遗漏或编造内容。"
)

_IMAGE_ENHANCE_PROMPT = (
    "你是企业制度文档分析专家。请将图片中的审批流程图、组织架构图或规则示意图，"
    "完整转写为结构化的中文步骤与节点关系描述，便于后续制度检索定位，严禁编造图中未出现的信息。"
)


class VLMEnhancer:
    """
    混合策略 VLM 语义增强器（支持并发控制）：
    常规文本页直接走 MinerU/文本提取，仅对 TABLE / IMAGE 块并发触发 VLM 转写，
    在控制成本和延迟的前提下解决合并单元格表格与流程图不可检索的问题。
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
                    if desc:
                        block.enhanced_text = f"【表格语义摘要】\n{desc}"
                        return True
                elif block.type == BlockType.IMAGE and block.image_base64:
                    desc = await self.vlm_client.describe_image(
                        block.image_base64, _IMAGE_ENHANCE_PROMPT
                    )
                    if desc:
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
        if enhanced_count:
            logger.info(
                "VLM 图表增强完成: %s (成功增强 %d / %d 个图表块)",
                doc.filename,
                enhanced_count,
                len(target_blocks),
            )
        return doc
