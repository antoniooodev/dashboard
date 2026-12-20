#!/usr/bin/env bash
set -euo pipefail

tag="$1"
assets="$2"
source_revision="$3"
prerelease="$4"
repository="antoniooodev/forma-desktop-releases"

if [[ -z "${GH_TOKEN:-}" ]]; then
  echo "::error::Configure DESKTOP_RELEASE_TOKEN with Contents write access to $repository."
  exit 1
fi

release=$(gh release view "$tag" --repo "$repository" --json isDraft,body,assets 2>/dev/null || true)
if [[ -n "$release" ]]; then
  jq -e --arg revision "$source_revision" '.body | contains($revision)' <<< "$release" >/dev/null
fi
if [[ -n "$release" && "$(jq -r '.isDraft' <<< "$release")" == "false" ]]; then
  # A published version is immutable. A rerun may acknowledge it, but not
  # replace the installer that existing clients could already be downloading.
  for asset in "$assets"/*; do
    jq -e --arg name "${asset##*/}" '.assets | any(.name == $name)' <<< "$release" >/dev/null
  done
  echo "Desktop release $tag is already published."
  exit 0
fi

options=()
if [[ "$prerelease" == "true" ]]; then options+=(--prerelease); fi
if [[ -z "$release" ]]; then
  gh release create "$tag" --repo "$repository" --target main --draft \
    --title "Forma Desktop $tag" \
    --notes "Forma Desktop installers and update metadata. Build revision: $source_revision." \
    "${options[@]}"
fi
gh release upload "$tag" --repo "$repository" --clobber "$assets"/*
gh release edit "$tag" --repo "$repository" --draft=false "${options[@]}"
