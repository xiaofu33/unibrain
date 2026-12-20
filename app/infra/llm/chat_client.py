from typing import AsyncIterator, Optional
from openai import AsyncOpenAI, DefaultAsyncHttpxClient
from app.core.config import settings


class ChatModelClient:
    """
    统一对话模型客户端（基于官方 OpenAI 兼容异步 SDK）：
    - 主生成模型：默认 Qwen2.5-72B（用于强约束问答与抽取式压缩）
    - 轻量改写模型：默认 Qwen2.5-7B-Instruct（用于多轮 Query Rewrite）
    """

    def __init__(self):
        self.generator_model = settings.LLM_MODEL_NAME
        self.rewriter_model = settings.REWRITE_MODEL_NAME

        self.generator = AsyncOpenAI(
            api_key=settings.LLM_API_KEY or "placeholder",
            base_url=settings.LLM_API_BASE.rstrip("/"),
            http_client=DefaultAsyncHttpxClient(trust_env=False),
        )
        self.rewriter = AsyncOpenAI(
            api_key=settings.effective_rewrite_key or "placeholder",
            base_url=settings.effective_rewrite_base.rstrip("/"),
            http_client=DefaultAsyncHttpxClient(trust_env=False),
        )

    async def astream_answer(
        self,
        system_prompt: str,
        user_prompt: str,
    ) -> AsyncIterator[str]:
        """流式生成制度问答结果"""
        stream = await self.generator.chat.completions.create(
            model=self.generator_model,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            temperature=settings.LLM_TEMPERATURE,
            max_tokens=settings.LLM_MAX_TOKENS,
            stream=True,
        )
        async for chunk in stream:
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta
            if delta and delta.content:
                yield str(delta.content)

    async def ainvoke_text(
        self,
        system_prompt: str,
        user_prompt: str,
        use_rewriter: bool = False,
    ) -> str:
        """非流式文本调用（用于改写、元数据提取或抽取式上下文压缩）"""
        client = self.rewriter if use_rewriter else self.generator
        model = self.rewriter_model if use_rewriter else self.generator_model
        temperature = 0.0 if use_rewriter else settings.LLM_TEMPERATURE
        max_tokens = 256 if use_rewriter else settings.LLM_MAX_TOKENS

        resp = await client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            temperature=temperature,
            max_tokens=max_tokens,
            stream=False,
        )
        content: Optional[str] = resp.choices[0].message.content if resp.choices else ""
        return (content or "").strip()

    async def aclose(self) -> None:
        """释放底层异步 HTTP 连接池"""
        await self.generator.close()
        await self.rewriter.close()
