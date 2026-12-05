# Status and limits

uTerm is young software. It is developed on Linux; the macOS build (Apple Silicon) is used by its author but is **unsigned and not notarized**. Windows is not supported.

The honest list of what was measured, and what was **not** tested, is in [`docs/technical-validation.md`](https://github.com/felipewww/uterm/blob/main/docs/technical-validation.md). Bug reports with `./scripts/doctor.sh` output are welcome.

## Databases: what the editor does not do (yet)

- Foreign keys: only those of the table being edited; the target list comes from the schemas already loaded.
- No indexes, unique or check constraints in the editor, and no foreign keys in the New table dialog.

## License

[MIT](https://github.com/felipewww/uterm/blob/main/LICENSE). Third-party components: [THIRD_PARTY](https://github.com/felipewww/uterm/blob/main/THIRD_PARTY.md). uTerm is independent and not affiliated with Anthropic, OpenAI, Google or Amazon.
