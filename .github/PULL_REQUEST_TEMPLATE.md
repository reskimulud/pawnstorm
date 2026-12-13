## Summary

<!-- What changed, and why. Link the issue: Fixes #123 -->

## Type of change

- [ ] Bug fix
- [ ] New feature or game
- [ ] Refactor or cleanup
- [ ] Documentation
- [ ] Accessibility fix

## Testing

<!-- Commands you ran, plus what you clicked through by hand. -->

```bash
npm test
node --check public/lobby.js
```

## Checklist

- [ ] `npm test` passes, and new API behavior has a test
- [ ] Frontend JS I touched passes `node --check`
- [ ] UI changes checked at 375px, with the keyboard only, and with reduced motion enabled
- [ ] Selected, disabled and error states are clear without relying on color alone
- [ ] README or docs updated if actions, view fields, games or setup changed
- [ ] No seat tokens, `agent_key`s, Redis credentials or `.env` values in the diff
- [ ] Screenshots attached for visible UI changes
