---
Title: 'Mac app: an Electron build of the studio with files on disk, the web app unchanged (OPFS)'
Ticket: CHB-050
Status: active
Topics:
    - desktop
    - electron
    - storage
    - macos
DocType: index
Intent: long-term
Owners: []
RelatedFiles: []
ExternalSources: []
Summary: "The studio as a Mac app: Electron around the same build, files on disk through a native API (grants), the web app unchanged with OPFS."
LastUpdated: 2026-12-01T22:40:04.392473-05:00
WhatFor: ""
WhenToUse: ""
---

# Mac app: an Electron build of the studio with files on disk, the web app unchanged (OPFS)

## Overview

The studio stays a web app (File System Access, OPFS, IndexedDB) and also runs as a Mac app: `apps/desktop` wraps the
same `apps/studio/dist` in Electron 45, serves it at `app://studio` (WebGPU on Metal) and gives it
`window.chromobenchNative` — native dialogs, paths on disk, library files reopened after a restart without asking,
drops by path, exports written to disk — limited to what he chose (grants). Electron rather than WKWebView because
WebKit has WebGPU only on macOS 26.

Status: implemented and tested (unit tests, `pnpm test:desktop` end to end, the packaged app on Metal). Open:
Developer ID signing/notarization, Finder integration, the Go bridge in the app, a library on disk.

- Design: `design-doc/01-design-the-studio-as-a-mac-app-electron-the-web-app-unchanged.md`
- Diary: `diary/01-diary.md`
- Code: `apps/desktop/`, `apps/studio/src/storage/{native-api,files,native-sink}.ts`

## Key Links

- **Related Files**: See frontmatter RelatedFiles field
- **External Sources**: See frontmatter ExternalSources field

## Status

Current status: **active**

## Topics

- desktop
- electron
- storage
- macos

## Tasks

See [tasks.md](./tasks.md) for the current task list.

## Changelog

See [changelog.md](./changelog.md) for recent changes and decisions.

## Structure

- design/ - Architecture and design documents
- reference/ - Prompt packs, API contracts, context summaries
- playbooks/ - Command sequences and test procedures
- scripts/ - Temporary code and tooling
- various/ - Working notes and research
- archive/ - Deprecated or reference-only artifacts
