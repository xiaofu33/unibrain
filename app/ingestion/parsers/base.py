from abc import ABC, abstractmethod
from app.schemas.document import NormalizedDocument


class BaseParser(ABC):
    """文档解析器抽象基类（新接入 Docling / 本地 MinerU CLI 只需继承此类）"""

    name: str = "base"

    @abstractmethod
    async def parse(self, file_path: str, filename: str) -> NormalizedDocument:
        """将原始文件解析为统一的 NormalizedDocument 中间表示"""
