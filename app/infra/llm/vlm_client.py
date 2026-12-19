import base64
import io
from typing import Optional
import httpx
from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger(__name__)

# VLM 输入图片最大边长，兼顾表格文字清晰度与 visual tokens 成本
_MAX_IMAGE_SIDE = 1024


def _compress_image_base64(image_base64: str, max_side: int = _MAX_IMAGE_SIDE) -> tuple[str, str]:
    """
    将超大分辨率图片等比缩放到 max_side 以内并转 JPEG，
    大幅降低 visual prompt_tokens 与首字延迟，同时保持制度文字清晰可读。
    返回 (处理后的 base64, mime_type)。
    """
    try:
        # 延迟导入 Pillow，仅在实际压缩 VLM 图片时加载图像解码库
        from PIL import Image

        raw_bytes = base64.b64decode(image_base64)
        with Image.open(io.BytesIO(raw_bytes)) as img:
            w, h = img.size
            if max(w, h) > max_side:
                scale = max_side / float(max(w, h))
                new_size = (max(1, int(w * scale)), max(1, int(h * scale)))
                img = img.resize(new_size, Image.Resampling.LANCZOS)

            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=85, optimize=True)
            return base64.b64encode(buf.getvalue()).decode("utf-8"), "image/jpeg"
    except Exception:
        return image_base64, "image/png"


class VLMClient:
    """
    多模态视觉大模型客户端（默认 Qwen3-VL / Qwen2.5-VL，OpenAI 兼容接口）：
    仅用于对 MinerU 检出的复杂合并单元格表格与流程图/架构图生成语义摘要。
    """

    def __init__(
        self,
        api_base: Optional[str] = None,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
    ):
        self.api_base = (api_base or settings.effective_vlm_base).rstrip("/")
        self.api_key = api_key or settings.effective_vlm_key
        self.model = model or settings.VLM_MODEL_NAME

    async def describe_image(self, image_base64: str, prompt: str) -> str:
        """将制度中的流程图、组织架构图或复杂表格截图转写为结构化文本描述"""
        if not self.api_key:
            logger.warning("未配置 VLM_API_KEY，跳过图片语义增强")
            return ""

        compressed_b64, mime_type = _compress_image_base64(image_base64)
        url = f"{self.api_base}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "temperature": 0.1,
            "max_tokens": 512,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{mime_type};base64,{compressed_b64}"},
                        },
                    ],
                }
            ],
        }
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=90.0) as client:
                resp = await client.post(url, headers=headers, json=payload)
                resp.raise_for_status()
                data = resp.json()
                return data["choices"][0]["message"]["content"].strip()
        except Exception as e:
            logger.warning(
                "VLM 图片语义增强失败，降级保留原文: %s(%r)",
                type(e).__name__,
                str(e),
            )
            return ""

    async def describe_table_text(self, table_text: str, prompt: str) -> str:
        """针对无截图但存在合并单元格/缺失结构的 Markdown/HTML 表格生成自然语言规则描述"""
        if not self.api_key or not table_text.strip():
            return ""

        url = f"{self.api_base}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "temperature": 0.1,
            "max_tokens": 512,
            "messages": [
                {"role": "system", "content": prompt},
                {"role": "user", "content": table_text},
            ],
        }
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=90.0) as client:
                resp = await client.post(url, headers=headers, json=payload)
                resp.raise_for_status()
                data = resp.json()
                return data["choices"][0]["message"]["content"].strip()
        except Exception as e:
            logger.warning(
                "VLM 表格语义增强失败，降级保留原表: %s(%r)",
                type(e).__name__,
                str(e),
            )
            return ""
