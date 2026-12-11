# Builds the plugin for linux/amd64 on the same Debian release as the
# CLIProxyAPI image (bookworm), so the glibc it links against exists there.
#
#   docker build --platform linux/amd64 --output dist .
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

FROM scratch
COPY --from=build /out/ /
