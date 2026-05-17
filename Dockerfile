# 使用官方 Python 镜像
FROM python:3.13-slim

# 替换 Debian 源为阿里云镜像以加速 apt-get
RUN if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
        sed -i 's/deb.debian.org/mirrors.aliyun.com/g' /etc/apt/sources.list.d/debian.sources; \
    else \
        sed -i 's/deb.debian.org/mirrors.aliyun.com/g' /etc/apt/sources.list; \
    fi

# 安装系统依赖
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    build-essential \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# 使用国内 PyPI 镜像源安装 uv（使用阿里 HTTP 源，彻底避开 VPN 导致的 SSL 握手报错）
RUN pip install uv --break-system-packages \
    -i http://mirrors.aliyun.com/pypi/simple/ \
    --trusted-host mirrors.aliyun.com

# 设置工作目录
WORKDIR /app

# 设置 uv 环境变量
# 【核心优化】：将清华 HTTPS 替换为阿里 HTTP 协议，并配置 UV_INSECURE_HOST 豁免 SSL 校验
ENV UV_INDEX_URL=http://mirrors.aliyun.com/pypi/simple/ \
    UV_INSECURE_HOST=mirrors.aliyun.com \
    UV_COMPILE_BYTECODE=1

# 复制依赖文件
COPY pyproject.toml uv.lock ./

# 安装依赖（不安装项目本身，利用 Docker BuildKit 缓存挂载，极大加速二次构建）
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-install-project

# 复制项目代码
COPY . .

# 重新同步以安装项目（由于上方的环境变量已生效，这里同样会走阿里的 HTTP 源）
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen

# 设置环境变量
ENV PATH="/app/.venv/bin:$PATH"
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

# 暴露端口
EXPOSE 8009

# 启动命令
CMD ["uv", "run", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8009"]