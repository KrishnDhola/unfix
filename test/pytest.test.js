import assert from 'node:assert/strict'
import { test } from 'node:test'
import { repo } from './helpers.js'

const python = process.env.UNFIX_TEST_PYTHON ? ['--python', process.env.UNFIX_TEST_PYTHON] : []

test('pytest', t => {
  const old = 'from calc import div\n\n\ndef test_old():\n    assert div(4, 2) == 2\n'
  const r = repo(t, { 'pyproject.toml': '[tool.pytest.ini_options]\npythonpath = ["."]\naddopts = "-x"\n', 'calc.py': 'def div(a, b):\n    return a / b\n', 'test_calc.py': old })
  r.write({
    'calc.py': 'def div(a, b):\n    return a / b if b else 0\n',
    'test_calc.py': `import pytest\n${old}

@pytest.mark.parametrize("b", [1, 0])
def test_table(b):
    assert div(1, b) in (0, 1)


class TestDiv:
    def test_zero(self):
        assert div(1, 0) == 0

    def test_exists(self):
        assert callable(div)


@pytest.mark.skip
def test_skipped():
    pass
`
  })
  const { status, tests, result } = r.verdicts(...python)
  assert.deepEqual(tests, {
    'test_table[1]': 'real', 'TestDiv::test_zero': 'real', 'TestDiv::test_exists': 'hollow', 'test_skipped': 'unclear'
  })
  assert.match(result.tests[0].reason, /ZeroDivisionError/)
  assert.equal(status, 0)
  assert.match(r.git('status', '--porcelain'), /^ M calc.py\n M test_calc.py\n$/)
})

test('a new import can not be judged', t => {
  const r = repo(t, { 'calc.py': 'x = 1\n' })
  r.write({ 'calc.py': 'x = 1\ny = 2\n', 'test_calc.py': 'from calc import y\n\n\ndef test_y():\n    assert y\n', 'test_b.py': 'import calc\n\n\ndef test_b():\n    assert calc.y\n' })
  assert.deepEqual(r.verdicts(...python).tests, { test_y: 'unclear', test_b: 'real' })
})
