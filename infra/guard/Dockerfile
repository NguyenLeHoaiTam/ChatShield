# Chuyển trọng số CHÍNH THỨC của Qwen/Qwen3Guard-Gen-0.6B sang GGUF Q8_0 bằng công cụ của llama.cpp
# (DESIGN 9.4.5). Không tải bản GGUF do người khác build.
#
#   docker compose --profile guard run --rm guard-convert
#
# Kết quả: volume guard-models chứa /models/Qwen3Guard-Gen-0.6B-Q8_0.gguf (~0,8 GB). Chạy lại thì bỏ qua
# nếu file đã có (đặt FORCE=1 để làm lại).
FROM python:3.11-slim

# Ghim phiên bản: script chuyển đổi của llama.cpp và commit của model trên Hugging Face
ARG LLAMA_CPP_TAG=v1.1.1
ENV MODEL_REPO=Qwen/Qwen3Guard-Gen-0.6B \
    MODEL_REVISION=fada3b2f655b89601929198343c94cd2f64d93cc \
    OUT_NAME=Qwen3Guard-Gen-0.6B-Q8_0.gguf \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /opt
ADD https://github.com/ggml-org/llama.cpp/archive/refs/tags/${LLAMA_CPP_TAG}.tar.gz /tmp/llama.tgz
RUN tar xzf /tmp/llama.tgz -C /opt && mv /opt/llama.cpp-* /opt/llama.cpp && rm /tmp/llama.tgz \
 && pip install -r /opt/llama.cpp/requirements/requirements-convert_hf_to_gguf.txt \
 && pip install /opt/llama.cpp/gguf-py huggingface_hub

COPY convert.sh /opt/convert.sh
RUN chmod +x /opt/convert.sh
ENTRYPOINT ["/opt/convert.sh"]
