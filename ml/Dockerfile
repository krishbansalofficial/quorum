# Forecast API. Build from ml/ after training (models/forecaster.joblib must exist):
#   docker build -t quorum-forecaster . && docker run -p 8000:8000 quorum-forecaster
FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.10 /uv /bin/uv
# LightGBM needs OpenMP at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pyproject.toml uv.lock ./
# Serving dependencies only: no MLflow, matplotlib or pytest in the image.
RUN uv sync --frozen --no-default-groups --no-install-project
COPY ingest ingest
COPY features features
COPY serve serve
COPY models models
RUN useradd --create-home app
USER app
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "serve.app:app", "--host", "0.0.0.0", "--port", "8000"]
