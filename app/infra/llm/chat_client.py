from typing import AsyncIterator, List, Optional
from app.core.config import settings


class ChatModelClient:
    """
    统一对话模型客户端（基于 LangChain ChatOpenAI 兼容接口）：
    - 主生成模型：默认 Qwen2.5-72B（用于强约束问答与抽取式压缩）
    - 轻量改写模型：默认 Qwen2.5-7B-Instruct（用于多轮 Query Rewrite）
    """

    def __init__(self):
        # 延迟导入 langchain_openai，避免 uvicorn reloader 父进程与服务冷启动加载庞大的 OpenAI/LangChain Schema
        from langchain_openai import ChatOpenAI

        self.generator = ChatOpenAI(
            model=settings.LLM_MODEL_NAME,
            api_key=settings.LLM_API_KEY or "placeholder",
            base_url=settings.LLM_API_BASE.rstrip("/"),
            temperature=settings.LLM_TEMPERATURE,
            max_tokens=settings.LLM_MAX_TOKENS,
            streaming=True,
        )
        self.rewriter = ChatOpenAI(
            model=settings.REWRITE_MODEL_NAME,
            api_key=settings.effective_rewrite_key or "placeholder",
            base_url=settings.effective_rewrite_base,
            temperature=0.0,
            max_tokens=256,
            streaming=False,
        )

    async def astream_answer(
        self,
        system_prompt: str,
        user_prompt: str,
    ) -> AsyncIterator[str]:
        """流式生成制度问答结果"""
        from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage

        messages: List[BaseMessage] = [
            SystemMessage(content=system_prompt),
            HumanMessage(content=user_prompt),
        ]
        async for chunk in self.generator.astream(messages):
            if chunk.content:
                yield str(chunk.content)

    async def ainvoke_text(
        self,
        system_prompt: str,
        user_prompt: str,
        use_rewriter: bool = False,
    ) -> str:
        """非流式文本调用（用于改写、元数据提取或抽取式上下文压缩）"""
        from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage

        model = self.rewriter if use_rewriter else self.generator
        messages: List[BaseMessage] = [
            SystemMessage(content=system_prompt),
            HumanMessage(content=user_prompt),
        ]
        resp = await model.ainvoke(messages)
        return str(resp.content).strip()
