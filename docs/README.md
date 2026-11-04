# FluxAgent Documentation

Current product documentation for FluxAgent and its integration with the independent MIT FluxOs. Kernel-only architecture (packages, tool lifecycle, model cache, memory) lives in the FluxOs repository.

## Overview and development

- [Getting started](../README.md) / [中文](../README.zh.md)
- [项目介绍](project-introduction.zh.md)
- [Architecture overview](architecture/project-overview.md)
- [Current package graph](architecture/packages.md)
- [Current development format](architecture/fluxagent-current-format.md)
- [Repository and release boundary](architecture/repository-boundary.md)
- [FluxAgent migration record](architecture/fluxagent-migration.md)
- [Kernel run and shutdown lifecycle](architecture/kernel-lifecycle.md)
- [Local plugin lifecycle](architecture/local-plugin-lifecycle.md)
- [Workflow Surface extension contract](architecture/workflow-surfaces.md)

## Desktop product

- [Product accounts](architecture/product-accounts.md)
- [Managed models and personalization](architecture/desktop-managed-models.md)
- [Conversation lifecycle](architecture/conversation-lifecycle.md)
- [Continuum layered memory](features/continuum-memory.md)
- [Visualizations](features/visualizations.md)
- [Desktop rendering performance](features/desktop-rendering-performance.md)
- [Home task templates](architecture/home-task-templates.md)
- [Renderer UI foundation, typography and settings](architecture/renderer-ui-foundation.md)
- [File editor](architecture/file-editor.md)
- [Browser reliability](architecture/browser-reliability.md)
- [Long-session responsiveness](architecture/long-session-responsiveness.md)
- [Session metrics](architecture/session-metrics.md)

## Desktop operations

- [Local profile privacy](local-profiles-privacy.md)
- [Profile archive format](profile-archive-format-v1.md)
- [Profile recovery and rollback](local-profiles-recovery-runbook.md)
- [Remote-control architecture](architecture/decentralized-remote-shell.md) / [runbook](architecture/remote-shell-runbook.md)
- [macOS signing](local-macos-signing.md) / [Windows](windows.md)

## Plans and frozen records

- [内核优化执行计划](plans/kernel-optimization.md)
- `reviews/2026-10-06-agent-architecture/` holds the frozen 2026-10-06 architecture review.

Records are evidence for their stated dates, not proof of the current working tree, installed application or real-service behavior. One-off QA output (screenshots, logs, patches) is written to the untracked `apps/desktop/generated/` and is not documentation.
