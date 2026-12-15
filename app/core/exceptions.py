class UnibrainError(Exception):
    """系统基础业务异常"""


class DocumentParseError(UnibrainError):
    """文档解析异常"""


class StorageError(UnibrainError):
    """数据库或搜索引擎存储异常"""


class ModelClientError(UnibrainError):
    """大模型 / Embedding / Rerank 调用异常"""
