SHELL := /bin/bash

.PHONY: dev test lint

dev:
	@test -x web/node_modules/.bin/vite || npm --prefix web ci
	cargo build --locked
	@set -e; \
	: "$${QUYA_JWT_SECRET:=replace-with-a-random-string-at-least-32-characters}"; export QUYA_JWT_SECRET; \
	cargo run --locked & api=$$!; \
	(cd web && exec ./node_modules/.bin/vite) & web=$$!; \
	trap 'kill "$$api" "$$web" 2>/dev/null || true; wait' EXIT; \
	trap 'exit 130' INT TERM; \
	wait -n "$$api" "$$web"

test:
	cargo check --workspace --locked
	cargo test --workspace --locked
	npm --prefix web test
	npm --prefix web run build

lint:
	cargo fmt --all --check
	cargo clippy --workspace --all-targets --locked -- -D warnings
	npm --prefix web run lint
