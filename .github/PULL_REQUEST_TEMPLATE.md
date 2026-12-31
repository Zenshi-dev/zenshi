## Summary

<!-- Briefly describe what this PR changes and why. -->

## Related Issue

<!-- Link related issue(s), e.g. Fixes #123 -->
- Fixes #

## Type of Change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds functionality)
- [ ] UI / UX refinement
- [ ] Plugin SDK / Platform API
- [ ] Documentation / Governance / CI

## Verification Checklist

- [ ] `pnpm check:brand` passes (`0` violations)
- [ ] `pnpm typecheck` passes across all workspace packages
- [ ] `pnpm test` passes with regression coverage for the change
- [ ] For desktop UI changes: `ui-slop-linter` reports `0 BLOCK` / `0 WARN` and `pnpm --filter @zenshi/desktop build:electron` succeeds
- [ ] For dependency changes: `pnpm check:licenses` passes and `THIRD-PARTY-NOTICES.md` is updated

## Screenshots / Recordings (if UI changed)

<!-- Attach before/after screenshots or short clips for visual changes. -->
