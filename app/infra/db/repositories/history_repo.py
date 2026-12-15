import uuid
from typing import Dict, List
from sqlalchemy import select
from app.infra.db.models import Conversation, Message
from app.infra.db.session import AsyncSessionLocal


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

            # 首条用户提问自动更新默认会话标题
            if sender == "user":
                conv = await session.get(Conversation, conversation_id)
                if conv and conv.title == "新对话":
                    conv.title = content[:15] + "..." if len(content) > 15 else content

            await session.commit()
