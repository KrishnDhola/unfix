# unfix

[![npm](https://img.shields.io/npm/v/%40krishndhola%2Funfix)](https://www.npmjs.com/package/@krishndhola/unfix)
[![Tests](https://github.com/KrishnDhola/unfix/actions/workflows/test.yml/badge.svg)](https://github.com/KrishnDhola/unfix/actions/workflows/test.yml)

**Your new tests pass. Would they also pass without your fix?**

`unfix` takes your change out, runs your new tests again, and shows which ones still pass. Those tests prove nothing about your change.

![unfix shows that one of three new tests fails without the change and that two pass anyway](docs/demo.svg)

All three tests above are green, and all three look fine in a review. But if someone breaks the fix again, only the first one will notice.

This happens to everyone, and even more often when a coding agent writes the tests. An agent is told to make the tests pass, and a test that can't fail does pass.

## Try it

On the branch with your change, committed or not:

```sh
npx @krishndhola/unfix
```

You need Node.js 20 or newer and Git. It works with **Vitest**, **Jest** and **pytest**, and there is nothing to set up.

## What it does

1. It finds the tests that you added or changed since you left the main branch, and runs them.
2. It puts the old version of your other files back, keeps the new tests, and runs them again.
3. It restores your files and compares the two runs.

| Result | Meaning |
|---|---|
| ✓ `real` | Fails without your change. This is what you want. |
| ✗ `hollow` | Passes with and without your change. |
| ? `unused` | Doesn't load any file that you changed. Either it tests something else, or your tests run built files: see `--build`. |
| ? `unclear` | Can't run without your change, for example because it imports a new function. |
| ! `broken` | Fails with your change too. |

**A hollow test isn't always a bad test.** A test that holds existing behavior in place is supposed to pass both ways. That is why `unfix` only fails when there are hollow tests and *no* real one. Use `--strict` if every new test has to be real.

## Options

Install it with `npm install --save-dev @krishndhola/unfix` or `npm install --global @krishndhola/unfix`, or write `npx @krishndhola/unfix` in place of `unfix`.

```sh
unfix --base develop              # you started from another branch or commit
unfix --base HEAD~1               # only the last commit
unfix src/cart.test.js            # only some of the tests
unfix --build "npm run build"     # your tests run built files
unfix --python .venv/bin/python   # pytest is in another Python
unfix --strict                    # fail on every hollow test
unfix --json                      # for scripts
unfix -- --config jest.ci.js      # options for the test runner
```

Exit codes: `0` fine, `1` a test is broken or no test proves the change, `2` something went wrong. See `npx @krishndhola/unfix --help` for the rest.

## In GitHub Actions

It marks hollow tests in the pull request.

```yaml
on: pull_request

jobs:
  unfix:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # it needs the commit you started from
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - uses: KrishnDhola/unfix@v0
        # with:
        #   args: --strict
```

## With a coding agent

Add this to your `AGENTS.md` or `CLAUDE.md`:

```md
After you fix a bug or add a feature with tests, run `npx @krishndhola/unfix`.
If it says that a test is hollow, the test passes without your change.
Rewrite it so that it fails without the change, or say why it should stay.
```

## Is it safe?

It changes files in your working folder for a moment, so it is careful:

- It copies the files into `.git/unfix` first and puts them back afterwards, also after an error or Ctrl+C.
- If the process gets killed, the next run of `unfix` puts them back before it does anything else.
- If you edit one of the files while it runs, it keeps your edit and tells you where the copy is.

Two things to know: a dev server that watches your files will see the old version for a moment, and don't commit while it runs.

## Limits

- Test files, test helpers, settings, `package.json` and lockfiles stay as they are. If your fix is a newer dependency, the tests look hollow.
- For a brand-new feature, most tests are `unclear` or `real` simply because the code didn't exist before. It tells you most about bug fixes.
- A `real` test fails without your change, but that doesn't show that it checks everything. [Mutation testing](https://en.wikipedia.org/wiki/Mutation_testing) goes further, and takes longer.
- In a test file that existed before, it finds the changed tests by their lines. It leaves out a test when only a helper that it uses has changed.

## Contributing

Is a result wrong? Please [open an issue](https://github.com/KrishnDhola/unfix/issues/new) with the test and the change. To run the tests:

```sh
npm install
pip install pytest
npm test
```

## License

[MIT](LICENSE)
