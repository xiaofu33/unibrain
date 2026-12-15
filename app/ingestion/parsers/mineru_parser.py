import asyncio
import base64
import io
import json
import time
import zipfile
from typing import Any, Dict, List, Optional, Tuple
import httpx
from app.core.config import settings
from app.core.exceptions import DocumentParseError
from app.core.logging import get_logger
from app.ingestion.parsers.base import BaseParser
from app.ingestion.parsers.normalizer import normalize_markdown, normalize_mineru_blocks
from app.schemas.document import NormalizedDocument

logger = get_logger(__name__)


class MinerUParser(BaseParser):
    """
    MinerU 官方 v4 精准解析 API 适配器（model_version="pipeline"）：
    1. POST /api/v4/file-urls/batch 申请预签名上传链接与 batch_id；
    2. PUT 直传本地 PDF 字节至对象存储（不附带 Content-Type 防止签名校验失败）；
    3. 轮询 GET /api/v4/extract-results/batch/{batch_id} 等待解析完成；
    4. 下载结果 ZIP 包，读取 content_list.json、full.md 并将裁剪图表图片编码为 base64
       挂载到对应 block，供下游 Qwen-VL 做图表与合并单元格语义增强。
    """

    name = "mineru"

    def __init__(
        self,
        api_url: Optional[str] = None,
        api_token: Optional[str] = None,
        timeout: Optional[int] = None,
        poll_interval: float = 3.0,
    ):
        raw_url = (api_url or settings.MINERU_API_URL).strip().rstrip("/")
        # 若用户填了包含 /api/v4 或 /api/v1 的路径，自动提取根域名
        for marker in ("/api/v4", "/api/v1"):
            if marker in raw_url:
                raw_url = raw_url.split(marker, 1)[0].rstrip("/")
        self.base_url = raw_url
        self.api_token = (api_token or settings.MINERU_API_TOKEN).strip()
        self.timeout = timeout or settings.MINERU_TIMEOUT_SECONDS
        self.poll_interval = poll_interval

    @property
    def is_configured(self) -> bool:
        return bool(
            self.base_url
            and self.base_url.startswith(("http://", "https://"))
            and self.api_token
        )

    @staticmethod
    def extract_from_result_zip(
        zip_bytes: bytes,
    ) -> Tuple[List[Dict[str, Any]], str]:
        """
        从 MinerU 返回的结果 ZIP 包中提取 content_list.json 与 full.md，
        并将每个 table/image 块引用的裁剪图自动转为 base64 挂载到 item["image_base64"]。
        """
        content_list: List[Dict[str, Any]] = []
        raw_markdown = ""
        image_bytes_map: Dict[str, bytes] = {}

        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            names = zf.namelist()
            for name in names:
                lower = name.lower()
                if lower.endswith("_content_list.json") or lower.endswith("/content_list.json") or lower == "content_list.json":
                    content_list = json.loads(zf.read(name).decode("utf-8"))
                elif lower.endswith(".md") and not raw_markdown:
                    raw_markdown = zf.read(name).decode("utf-8", errors="ignore")
                elif lower.endswith((".png", ".jpg", ".jpeg", ".webp")):
                    data = zf.read(name)
                    # 同时按完整路径和相对后缀建索引，兼容 images/xxx.jpg 与 xxx.jpg
                    image_bytes_map[name] = data
                    parts = name.split("images/", 1)
                    if len(parts) == 2:
                        image_bytes_map[f"images/{parts[1]}"] = data
                        image_bytes_map[parts[1]] = data

        # 将裁剪图 base64 绑定到对应 table/image 块，供 Qwen-VL 做精准语义增强
        for item in content_list:
            img_path = str(item.get("img_path") or "").lstrip("./")
            if img_path and img_path in image_bytes_map:
                item["image_base64"] = base64.b64encode(image_bytes_map[img_path]).decode("utf-8")

        return content_list, raw_markdown

    async def parse(self, file_path: str, filename: str) -> NormalizedDocument:
        if not self.is_configured:
            raise DocumentParseError(
                "未正确配置 MINERU_API_URL（需以 http/https 开头）或 MINERU_API_TOKEN"
            )

        auth_headers = {
            "Authorization": f"Bearer {self.api_token}",
            "Content-Type": "application/json",
        }
        batch_url = f"{self.base_url}/api/v4/file-urls/batch"

        with open(file_path, "rb") as f:
            file_bytes = f.read()

        try:
            async with httpx.AsyncClient(trust_env=False, timeout=60.0) as client:
                # 1. 申请预签名上传链接（使用 pipeline 纯版面解析，图表语义交给 Qwen-VL）
                create_resp = await client.post(
                    batch_url,
                    headers=auth_headers,
                    json={
                        "files": [{"name": filename, "data_id": f"doc_{int(time.time())}"}],
                        "model_version": "pipeline",
                        "enable_table": True,
                        "enable_formula": True,
                    },
                )
                create_resp.raise_for_status()
                create_data = create_resp.json()
                if create_data.get("code") != 0:
                    raise DocumentParseError(f"申请上传链接失败: {create_data.get('msg')}")

                batch_id = create_data["data"]["batch_id"]
                file_urls = create_data["data"]["file_urls"]
                if not file_urls:
                    raise DocumentParseError("MinerU 未返回有效的上传 URL")

                # 2. PUT 直传本地 PDF（注意：不可设置 Content-Type，否则 OSS 预签名校验失败）
                put_resp = await client.put(file_urls[0], content=file_bytes)
                put_resp.raise_for_status()
                logger.info("MinerU 文件已上传，开始轮询解析: batch_id=%s, file=%s", batch_id, filename)

                # 3. 轮询解析结果
                result_url = f"{self.base_url}/api/v4/extract-results/batch/{batch_id}"
                deadline = time.monotonic() + self.timeout
                full_zip_url = ""

                while time.monotonic() < deadline:
                    await asyncio.sleep(self.poll_interval)
                    poll_resp = await client.get(result_url, headers=auth_headers)
                    poll_resp.raise_for_status()
                    poll_data = poll_resp.json()
                    if poll_data.get("code") != 0:
                        raise DocumentParseError(f"查询解析状态失败: {poll_data.get('msg')}")

                    extract_results = poll_data.get("data", {}).get("extract_result", [])
                    if not extract_results:
                        continue

                    item = extract_results[0]
                    state = str(item.get("state", "")).lower()
                    if state == "done":
                        full_zip_url = item.get("full_zip_url", "")
                        break
                    if state == "failed":
                        raise DocumentParseError(
                            f"MinerU 解析失败: {item.get('err_msg', '未知错误')}"
                        )

                if not full_zip_url:
                    raise DocumentParseError(f"MinerU 解析超时（>{self.timeout}s）")

                # 4. 下载解析结果 ZIP 包并提取 content_list + 裁剪图
                zip_resp = await client.get(full_zip_url, timeout=60.0)
                zip_resp.raise_for_status()
                content_list, raw_md = self.extract_from_result_zip(zip_resp.content)

        except DocumentParseError:
            raise
        except Exception as e:
            raise DocumentParseError(f"MinerU v4 API 调用异常: {e}") from e

        if content_list:
            logger.info("MinerU v4 解析完成（blocks=%d）: %s", len(content_list), filename)
            return normalize_mineru_blocks(filename, content_list, raw_markdown=raw_md)
        if raw_md:
            logger.info("MinerU v4 解析完成（Markdown=%d 字符）: %s", len(raw_md), filename)
            return normalize_markdown(filename, raw_md, parser_name="mineru")

        raise DocumentParseError("MinerU 结果包中未找到有效的 content_list.json 或 Markdown")
