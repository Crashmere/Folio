GO := $(shell command -v go 2>/dev/null || echo $(HOME)/.goenv/shims/go)
VERSION ?= 0.1.0
LDFLAGS := -s -w -X main.version=$(VERSION)

.PHONY: build linux

build:
	npm --prefix web run build
	$(GO) build -trimpath -ldflags "$(LDFLAGS)" -o bin/folio ./cmd/folio

linux:
	npm --prefix web run build
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 $(GO) build -trimpath -ldflags "$(LDFLAGS)" -o bin/folio-linux-amd64 ./cmd/folio

DEPLOY := bash $(HOME)/agent-config/skills/server-operations/scripts/deploy.sh
.PHONY: deploy rollback portal nginx
deploy:
	$(DEPLOY) deploy
rollback:
	$(DEPLOY) rollback
portal:
	$(DEPLOY) portal
nginx:
	$(DEPLOY) nginx
