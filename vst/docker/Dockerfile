# Build environment matching the Maschine+ (glibc 2.35, GCC 11): Ubuntu 22.04.
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build pkg-config ca-certificates \
      libasound2-dev libfreetype-dev libfontconfig1-dev \
      libx11-dev libxrandr-dev libxinerama-dev libxcursor-dev libxext-dev libxcomposite-dev \
      binutils \
    && rm -rf /var/lib/apt/lists/*
