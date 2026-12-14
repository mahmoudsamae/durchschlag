# Java tools for the e-invoice spike: KoSIT validator (daemon) + Mustang CLI.
# Every artifact is pinned by exact release URL and verified by SHA-256.
FROM eclipse-temurin:21.0.13_9-jre-noble

ARG KOSIT_VERSION=1.6.3
ARG KOSIT_SHA256=799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9
ARG XR_CONFIG_TAG=v2026-08-31
ARG XR_CONFIG_FILE=xrechnung-3.0.2-validator-configuration-2026-08-31.zip
ARG XR_CONFIG_SHA256=2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8
ARG MUSTANG_VERSION=2.27.0
ARG MUSTANG_SHA256=731ec37f62048202ca28b0d05c4e66ec96363acd547ae0c39fec1d979a83bb70

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl unzip \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/tools

RUN curl -fsSL -o validator.jar \
      "https://github.com/itplr-kosit/validator/releases/download/v${KOSIT_VERSION}/validator-${KOSIT_VERSION}-standalone.jar" \
 && echo "${KOSIT_SHA256}  validator.jar" | sha256sum -c - \
 && curl -fsSL -o xr-config.zip \
      "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/${XR_CONFIG_TAG}/${XR_CONFIG_FILE}" \
 && echo "${XR_CONFIG_SHA256}  xr-config.zip" | sha256sum -c - \
 && unzip -q xr-config.zip -d xrechnung-config \
 && rm xr-config.zip \
 && curl -fsSL -o mustang-cli.jar \
      "https://github.com/ZUGFeRD/mustangproject/releases/download/core-${MUSTANG_VERSION}/Mustang-CLI-${MUSTANG_VERSION}.jar" \
 && echo "${MUSTANG_SHA256}  mustang-cli.jar" | sha256sum -c -

RUN useradd --system --uid 10001 tools && mkdir -p /work && chown tools /work
USER tools

EXPOSE 8081
# Daemon mode (-D), bound to all interfaces inside the container; the host
# publishes it on 127.0.0.1 only (see docker-compose.yml).
CMD ["java", "-jar", "/opt/tools/validator.jar", \
     "-s", "/opt/tools/xrechnung-config/scenarios.xml", \
     "-r", "/opt/tools/xrechnung-config", \
     "-D", "-H", "0.0.0.0", "-P", "8081"]
