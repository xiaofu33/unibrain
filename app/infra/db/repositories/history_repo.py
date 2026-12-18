import uuid
from typing import Dict, List, Optional
from sqlalchemy import delete, select
from app.infra.db.models import Conversation, Message
from app.infra.db.session import AsyncSessionLocal


MAX_CONVERSATION_TITLE_LENGTH = 255


def _format_conversation_title(content: str) -> str:
    """规范化会话标题，保留完整内容并按数据库字段长度做保护。"""
    normalized = " ".join(content.strip().split())
    return normalized[:MAX_CONVERSATION_TITLE_LENGTH]


class HistoryRepository:
    """多轮对话会话与消息仓储"""

    async def create_conversation(self, title: str = "新对话") -> str:
        async with AsyncSessionLocal() as session:
            new_id = str(uuid.uuid4())
            conv = Conversation(id=new_id, title=title)
            session.add(conv)
            await session.commit()
            return new_id

    async def list_conversations(self) -> List[Dict]:
        async with AsyncSessionLocal() as session:
            stmt = select(Conversation).order_by(Conversation.created_at.desc())
            result = await session.execute(stmt)
            convs = result.scalars().all()

            # 自动修复历史遗留的 15 字硬截断标题（title 形如 "<15字>..."）
            updated = False
            for conv in convs:
                if conv.title and len(conv.title) == 18 and conv.title.endswith("..."):
                    prefix = conv.title[:-3]
                    first_user_stmt = (
                        select(Message.content)
                        .where(
                            Message.conversation_id == conv.id,
                            Message.sender == "user",
                        )
                        .order_by(Message.created_at)
                        .limit(1)
                    )
                    first_content = (await session.execute(first_user_stmt)).scalar_one_or_none()
                    if first_content and first_content.startswith(prefix):
                        full_title = _format_conversation_title(first_content)
                        if full_title and full_title != conv.title:
                            conv.title = full_title
                            updated = True

            if updated:
                await session.commit()

            return [
                {"id": c.id, "title": c.title, "created_at": c.created_at}
                for c in convs
            ]

    async def get_messages(self, conversation_id: str) -> List[Dict]:
        async with AsyncSessionLocal() as session:
            stmt = (
                select(Message)
                .where(Message.conversation_id == conversation_id)
                .order_by(Message.created_at)
            )
            result = await session.execute(stmt)
            msgs = result.scalars().all()
            return [
                {
                    "id": m.id,
                    "sender": m.sender,
                    "content": m.content,
                    "created_at": m.created_at,
                }
                for m in msgs
            ]

    async def add_message(self, conversation_id: str, sender: str, content: str) -> None:
        async with AsyncSessionLocal() as session:
            msg = Message(
                id=str(uuid.uuid4()),
                conversation_id=conversation_id,
                sender=sender,
                content=content,
            )
            session.add(msg)

            # 首条用户提问自动更新默认会话标题（保留完整标题）
            if sender == "user":
                conv = await session.get(Conversation, conversation_id)
                if conv and conv.title == "新对话":
                    full_title = _format_conversation_title(content)
                    if full_title:
                        conv.title = full_title

            await session.commit()

    async def rename_conversation(self, conversation_id: str, title: str) -> Optional[Dict]:
        """重命名指定会话，不存在时返回 None。"""
        normalized = _format_conversation_title(title)
        if not normalized:
            return None
        async with AsyncSessionLocal() as session:
            conv = await session.get(Conversation, conversation_id)
            if not conv:
                return None
            conv.title = normalized
            await session.commit()
            return {"id": conv.id, "title": conv.title, "created_at": conv.created_at}

    async def delete_conversation(self, conversation_id: str) -> bool:
        """删除指定会话及其关联消息，不存在时返回 False。"""
        async with AsyncSessionLocal() as session:
            conv = await session.get(Conversation, conversation_id)
            if not conv:
                return False
            # 显式清理关联消息，兼容未开启外键级联的数据库环境
            await session.execute(
                delete(Message).where(Message.conversation_id == conversation_id)
            )
            await session.delete(conv)
            await session.commit()
            return True
