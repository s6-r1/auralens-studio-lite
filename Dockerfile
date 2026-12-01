FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libheif-examples \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app

EXPOSE 8000
ENV PORT=8000

CMD ["python3", "-u", "server.py", "--host", "0.0.0.0", "--no-browser"]
