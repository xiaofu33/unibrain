from typing import Any, Dict
from app.core.config import settings


def build_child_chunk_index_body() -> Dict[str, Any]:
    """
    构建制度子块索引的显式 Mapping：
    - 向量字段：dense_vector + HNSW + 余弦相似度（支持 1024 维 Qwen3-Embedding-8B）
    - 全文检索字段：配置中文分词器（若 ES 已装 IK 插件，在 .env 指定 ik_max_word/ik_smart）
    - 过滤与标识字段：显式声明 keyword，支撑 org_id IN 前置权限过滤与 child_id 去重
    """
    index_analyzer = settings.ES_INDEX_ANALYZER
    search_analyzer = settings.ES_SEARCH_ANALYZER

    return {
        "settings": {
            "number_of_shards": 1,
            "number_of_replicas": 0,
        },
        "mappings": {
            "properties": {
                "child_id": {"type": "keyword"},
                "parent_id": {"type": "keyword"},
                "doc_id": {"type": "keyword"},
                "doc_group_id": {"type": "keyword"},
                "org_id": {"type": "keyword"},
                "parent_index": {"type": "integer"},
                "child_index": {"type": "integer"},
                "filename": {"type": "keyword"},
                "version": {"type": "keyword"},
                "revision_seq": {"type": "integer"},
                "status": {"type": "keyword"},
                "page": {"type": "integer"},
                "title": {
                    "type": "text",
                    "analyzer": index_analyzer,
                    "search_analyzer": search_analyzer,
                    "fields": {"keyword": {"type": "keyword"}},
                },
                "section_path": {
                    "type": "text",
                    "analyzer": index_analyzer,
                    "search_analyzer": search_analyzer,
                    "fields": {"keyword": {"type": "keyword"}},
                },
                "summary": {
                    "type": "text",
                    "analyzer": index_analyzer,
                    "search_analyzer": search_analyzer,
                },
                "keywords": {
                    "type": "text",
                    "analyzer": index_analyzer,
                    "search_analyzer": search_analyzer,
                    "fields": {"keyword": {"type": "keyword"}},
                },
                "content": {
                    "type": "text",
                    "analyzer": index_analyzer,
                    "search_analyzer": search_analyzer,
                },
                "raw_content": {"type": "text", "index": False},
                "embedding": {
                    "type": "dense_vector",
                    "dims": settings.EMBEDDING_DIM,
                    "index": True,
                    "similarity": "cosine",
                    "index_options": {
                        "type": "hnsw",
                        "m": 16,
                        "ef_construction": 100,
                    },
                },
            }
        },
    }
