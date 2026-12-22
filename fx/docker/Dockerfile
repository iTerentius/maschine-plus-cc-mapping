# The CC Bridge build image (Ubuntu 22.04, glibc 2.35 like the Maschine+) plus the Faust compiler.
FROM mplus-vst-build:22.04
ARG FAUST=2.95.5
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://github.com/grame-cncm/faust/releases/download/$FAUST/faust-$FAUST.tar.gz | tar -xz -C /tmp \
    && make -C /tmp/faust-$FAUST compiler -j"$(nproc)" >/dev/null \
    && make -C /tmp/faust-$FAUST install >/dev/null \
    && rm -rf /tmp/faust-$FAUST && faust --version | head -n 1
