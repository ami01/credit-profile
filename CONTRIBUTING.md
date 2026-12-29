# Contributing

Thank you for helping. The project has one maintainer (Aman Arora, `ami01`), who answers issues as time allows.

## Reporting a problem

Open an [issue](https://github.com/ami01/credit-profile/issues) with:

- the command or page you used, and `credit-profile --version`;
- the DOI of the paper, if roles were read wrongly or not at all, and the "Author contributions" text as printed;
- what you expected and what you got.

Do not attach full texts you have no right to share: the DOI and the statement are enough.

## Changing the code

1. For anything larger than a small fix, open an issue first.
2. The command line (`credit_profile.py`) uses only the Python standard library and runs on Python 3.9 or later.
3. The Python and JavaScript parsers must give the same results. A new statement layout or name case goes into
   `tests/fixtures/statements.json` or `tests/fixtures/matching.json`, which both test suites read.
4. After a change in `web/`, rebuild the report page: `python3 web/tools/build.py`.
5. Run the tests before opening a pull request:

```bash
python3 -m unittest discover tests
node --test web/test/*.test.js extension/test/*.test.js
```

Contributions are released under the MIT licence of the project.
