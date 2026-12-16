# Builds the plugin for Linux on manylinux2014 (glibc 2.17), the baseline of
# the CLIProxyAPI Linux release, so the plugin loads wherever CLIProxyAPI runs.
#
#   docker build --platform linux/amd64 --output dist .        # the .so file
#   docker build --platform linux/arm64 --output dist .        # the .so file
#   docker build --platform linux/amd64 --target installer .   # the installer image
ARG TARGETARCH

FROM golang:1.26.10-bookworm@sha256:5de7c99eb78ca5e515a4c340235d0955ec5964a5071c492c15503d7c267da473 AS go
FROM quay.io/pypa/manylinux2014_x86_64@sha256:87d00d62fe5a878c2ac82a1b6dd025b930ff665db6204298eff11f5d13cd0c35 AS base-amd64
FROM quay.io/pypa/manylinux2014_aarch64@sha256:3f24d3bca8d61e80cd0fe38806b5f437115066c743d535629ab5c8fa81c4092c AS base-arm64

FROM base-${TARGETARCH} AS build
# The Go toolchain is static, so the copy from the Debian image runs here.
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH GOTOOLCHAIN=local CGO_ENABLED=1
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN version=$(sed -n 's/^const Version = "\(.*\)"$/\1/p' gateway/plugin.go) \
    && go build -trimpath -buildmode=c-shared -ldflags='-s -w' \
       -o "/out/secretguard-v${version}.so" ./cmd/secretguard \
    && rm -f /out/*.h \
    && newest=$(readelf --version-info "/out/secretguard-v${version}.so" \
       | sed -n 's/.*Name: GLIBC_\([0-9.]*\).*/\1/p' | sort -V | tail -n 1) \
    && echo "newest glibc symbol: ${newest}" \
    && test -n "${newest}" \
    && test "$(printf '2.17\n%s\n' "${newest}" | sort -V | tail -n 1)" = 2.17 \
    && cd /out && sha256sum ./*.so | sed 's# \./# #' > SHA256SUMS

# The installer copies the plugin into a CLIProxyAPI plugin directory. home0 runs
# it as an init container, so a restart never needs the network.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec AS installer
COPY --from=build /out/ /plugin/
COPY install.sh /install.sh
ENTRYPOINT ["/install.sh"]

FROM scratch AS dist
COPY --from=build /out/ /
