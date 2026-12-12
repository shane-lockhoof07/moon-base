# Base images pinned by digest (multi-arch index): a rebuild gets the same
# bytes on amd64 and the Pi's arm64. Bump deliberately.
ARG GO_IMAGE=golang:1.27-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1
ARG RUN_IMAGE=gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab

# Build: a static binary, standard library only.
FROM ${GO_IMAGE} AS build
WORKDIR /src
COPY go.mod ./
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/moon-base-api .

# Run: no shell, no package manager, non-root, nothing to write.
FROM ${RUN_IMAGE}
COPY --from=build /out/moon-base-api /moon-base-api
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/moon-base-api"]
