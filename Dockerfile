# Flight-tracking core (map / radar / airport charts / airspace).
# AI transcript + chat need a local Ollama + Whisper and are auto-hidden here.
FROM python:3.11-slim

# ffmpeg is only needed for transcription; harmless to include.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY frontend ./frontend

ENV HOST=0.0.0.0 PORT=8000 PREFER_FREE_SOURCES=true
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
