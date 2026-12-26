# Frontier on Hugging Face Spaces (Docker SDK, free CPU tier)
FROM python:3.11-slim

# Hugging Face runs the container as uid 1000; create a matching user.
RUN useradd -m -u 1000 user
ENV PYTHONUNBUFFERED=1 \
    DATA_MODE=cached \
    CACHE_DIR=/tmp/frontier-cache

WORKDIR /home/user/app

# Dependencies first, so this layer is cached across code changes.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=user . .
USER user
EXPOSE 7860

# One worker, so the price cache and its refresh schedule have a single owner.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "7860", "--workers", "1"]
