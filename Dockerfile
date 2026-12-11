# Builds the plugin for linux/amd64 on the same Debian release as the
# CLIProxyAPI image (bookworm), so the glibc it links against exists there.
#
#   docker build --platform linux/amd64 --output dist .        # the .so file
#   docker build --platform linux/amd64 --target installer .   # the installer image
FROM golang:1.26.10-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN go test ./...
RUN version=$(sed -n 's/^const Version = "\(.*\)"$/\1/p' gateway/plugin.go) \
    && CGO_ENABLED=1 go build -trimpath -buildmode=c-shared -ldflags='-s -w' \
       -o "/out/secretguard-v${version}.so" ./cmd/secretguard \
    && rm -f /out/*.h \
    && cd /out && sha256sum *.so > SHA256SUMS

# The installer copies the plugin into a CLIProxyAPI plugin directory. home0 runs
# it as an init container, so a restart never needs the network.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec AS installer
COPY --from=build /out/ /plugin/
COPY install.sh /install.sh
ENTRYPOINT ["/install.sh"]

FROM scratch AS dist
COPY --from=build /out/ /
