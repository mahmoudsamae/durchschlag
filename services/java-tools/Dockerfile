# Validation services of Durchschlag (ADR-0009): one image, started as two containers.
#   kosit:   KoSIT validator in daemon mode with the official XRechnung configuration (port 8081)
#   mustang: Mustang validation wrapper, one warm JVM (port 8082)
# Every downloaded artifact is pinned by exact release and verified by SHA-256. All releases are at least 14 days
# old (2026-12-14): KoSIT 1.6.3 (2026-08-20), XRechnung configuration v2026-08-31 (2026-09-02),
# Mustang 2.26.0 (2026-08-25), Temurin 21.0.13+9 (2026-11-20).

ARG JDK_IMAGE=eclipse-temurin:21.0.13_9-jdk-noble@sha256:bc12ebd88ffa6dda0092940e179365b05aef8d813b867f9df5a1f168c9a44feb
ARG JRE_IMAGE=eclipse-temurin:21.0.13_9-jre-noble@sha256:b4f9d2a0bc273417cf5219b7b832bbf0493ed500b7b57d5001d9f83374659060

# ---------------------------------------------------------------------------------------------------------------
FROM ${JDK_IMAGE} AS build

ARG KOSIT_VERSION=1.6.3
ARG KOSIT_SHA256=799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9
ARG XR_CONFIG_TAG=v2026-08-31
ARG XR_CONFIG_FILE=xrechnung-3.0.2-validator-configuration-2026-08-31.zip
ARG XR_CONFIG_SHA256=2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8
ARG MUSTANG_VERSION=2.26.0
ARG MUSTANG_SHA256=42d7868cb68264874a7b8cab4c3587b03b23ccc7cd72373da917f66758bb9736

# Download tools exist only in this stage; the runtime image gets none of them.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl unzip ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN curl -fsSL -o validator.jar \
      "https://github.com/itplr-kosit/validator/releases/download/v${KOSIT_VERSION}/validator-${KOSIT_VERSION}-standalone.jar" \
 && echo "${KOSIT_SHA256}  validator.jar" | sha256sum -c - \
 && curl -fsSL -o xr-config.zip \
      "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/${XR_CONFIG_TAG}/${XR_CONFIG_FILE}" \
 && echo "${XR_CONFIG_SHA256}  xr-config.zip" | sha256sum -c - \
 && unzip -q xr-config.zip -d xrechnung-config \
 && curl -fsSL -o mustang-cli.jar \
      "https://github.com/ZUGFeRD/mustangproject/releases/download/core-${MUSTANG_VERSION}/Mustang-CLI-${MUSTANG_VERSION}.jar" \
 && echo "${MUSTANG_SHA256}  mustang-cli.jar" | sha256sum -c -

# The wrapper is compiled against the Mustang jar itself: no build tool, no extra dependencies to pin.
COPY wrapper/src /build/src
RUN javac --release 21 -Xlint:all -Werror -cp mustang-cli.jar -d classes $(find src -name '*.java') \
 && jar --create --file wrapper.jar -C classes .

# ---------------------------------------------------------------------------------------------------------------
FROM ${JRE_IMAGE}

# Non-root, no login shell, no home. Nothing is installed on top of the JRE image.
RUN groupadd --system --gid 10001 tools \
 && useradd --system --uid 10001 --gid tools --no-create-home --shell /usr/sbin/nologin tools

COPY --from=build /build/validator.jar /build/mustang-cli.jar /build/wrapper.jar /opt/tools/
COPY --from=build /build/xrechnung-config /opt/tools/xrechnung-config

USER 10001:10001
WORKDIR /tmp
EXPOSE 8081 8082

# The containers choose what to run (compose.yaml, CI). Without a command the image only prints the Java version.
CMD ["java", "-version"]
