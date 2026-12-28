FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 VISUAL_HOST=0.0.0.0
WORKDIR /opt/visual
COPY requirements.lock .
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements.lock \
 && python -m pip check \
 && python -c "import cv2, imagehash, uvicorn; assert hasattr(cv2, 'img_hash')"
COPY matcher.py vision.py service.py ./
USER 65532:65532
EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s CMD ["python", "-c", "import os,urllib.request as u; r=u.Request('http://127.0.0.1:'+os.getenv('VISUAL_PORT','8099')+'/ready',headers={'Authorization':'Bearer '+os.environ['VISUAL_TOKEN']}); u.build_opener(u.ProxyHandler({})).open(r,timeout=3).close()"]
CMD ["python", "service.py"]
