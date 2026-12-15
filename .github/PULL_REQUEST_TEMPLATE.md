## Summary

<!-- Briefly describe what this pull request changes and why. -->

- Related issue: <!-- e.g. Closes #123 or N/A -->

## Changes

<!-- List the key modifications cleanly. -->

-

## Verification

<!-- List the checks you ran locally and check all that apply. -->

- [ ] `npm run build` passes cleanly
- [ ] `node tools/build-frontend.mjs --check-startup` stays within the `< 65 KiB` gzip cold startup budget (for frontend changes)
- [ ] `npm run test:unit` / `npm run test:coverage` passes
- [ ] `go test -race ./...` passes (for Go backend or desktop changes)
- [ ] Relevant Playwright E2E specs pass (for UI or interaction changes)
- [ ] Tested in both **简体中文** and **English** (if user-facing copy changed)

## Screenshots / Recordings

<!-- Attach before/after screenshots or short clips for UI changes. Omit for non-visual changes. -->

## Checklist

- [ ] My changes align with [CONTRIBUTING.md](https://github.com/Bistutu/Weave/blob/main/.github/CONTRIBUTING.md) and [PRODUCT.md](https://github.com/Bistutu/Weave/blob/main/docs/PRODUCT.md)
- [ ] No personal paths, credentials, telemetry, or unintended build artifacts are included
- [ ] Documentation updated where behavior or commands changed
