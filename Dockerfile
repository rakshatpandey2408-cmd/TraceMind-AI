FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd -m appuser
COPY tracemind ./tracemind
USER appuser
EXPOSE 8000
CMD ["uvicorn", "tracemind.api:app", "--host", "0.0.0.0", "--port", "8000"]
