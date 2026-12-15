from fastapi import APIRouter
from app.api.v1 import chat, conversations, documents

api_router = APIRouter()
api_router.include_router(documents.router, tags=["Documents"])
api_router.include_router(chat.router, tags=["Chat"])
api_router.include_router(conversations.router, tags=["Conversations"])
