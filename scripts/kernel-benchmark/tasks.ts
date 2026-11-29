import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export function prepareInvoiceTask(workspace: string): string {
  mkdirSync(join(workspace, 'src'), { recursive: true })
  mkdirSync(join(workspace, 'tests'), { recursive: true })
  writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'invoice-check', private: true, type: 'module', scripts: { test: 'node --test' }, engines: { node: '>=22.12.0' } }, null, 2))
  writeFileSync(join(workspace, 'src/money.mjs'), "export function parseCents(value) { return BigInt(Math.round(Number(value) * 100)); }\n")
  writeFileSync(join(workspace, 'src/invoice.mjs'), "import { parseCents } from './money.mjs';\nexport function calculateInvoice(lines, options = {}) { const subtotal = lines.reduce((sum,line)=>sum+parseCents(line.unitPrice)*BigInt(line.quantity),0n); return { subtotalCents: String(subtotal), discountCents:'0', taxCents:'0', totalCents:String(subtotal) }; }\n")
  writeFileSync(join(workspace, 'tests/basic.test.mjs'), "import test from 'node:test';import assert from 'node:assert/strict';import {parseCents} from '../src/money.mjs';test('basic cents',()=>assert.equal(parseCents('12.34'),1234n));\n")
  return `请完成这个现有 Node.js ESM 工程的真实修复任务，零第三方依赖。先检查现有文件，修复精度、校验和账单计算，再新增测试并实际运行。
契约：src/money.mjs 导出 parseCents(value)，输入只能是带可选负号的十进制字符串，整数部分至少一位，小数最多两位；不允许空格、科学计数法或正号。返回 BigInt 分，支持超过 Number.MAX_SAFE_INTEGER 的金额。
src/invoice.mjs 导出 calculateInvoice(lines, options={})。lines 为数组，每行 quantity 为非负安全整数，unitPrice 为非负金额字符串；非法输入抛错。options.discount 默认为 '0'，须非负且不大于小计；options.taxBps 默认为 0，须0到10000的安全整数。按折扣后金额计税，以分为单位四舍五入（正数半分进位），全程精确整数运算。
返回 {subtotalCents,discountCents,taxCents,totalCents}，所有字段为十进制整数字符串。补上 README，写有意义的边界测试，运行 npm test 并修复到通过。只能修改当前工程，不读取外部文件/凭据，不安装依赖，不联网，不启动子Agent。最终简明说明修复和测试结果。`
}

function prepareCursorTask(workspace: string): string {
  mkdirSync(join(workspace, 'src'), { recursive: true })
  mkdirSync(join(workspace, 'tests'), { recursive: true })
  writeFileSync(join(workspace, 'package.json'), JSON.stringify({
    name: 'event-feed', private: true, type: 'module', scripts: { test: 'node --test' },
  }, null, 2))
  writeFileSync(join(workspace, 'src/cursor.mjs'), `export function encodeCursor(row) {
  return Buffer.from(JSON.stringify(row)).toString('base64url');
}

export function decodeCursor(cursor) {
  return JSON.parse(Buffer.from(cursor, 'base64url').toString());
}
`)
  writeFileSync(join(workspace, 'src/feed.mjs'), `import { decodeCursor, encodeCursor } from './cursor.mjs';

export function pageFeed(rows, { limit = 20, cursor } = {}) {
  rows.sort((a, b) => b.createdAt - a.createdAt);
  const start = cursor ? rows.findIndex(row => row.id === decodeCursor(cursor).id) + 1 : 0;
  const items = rows.slice(start, start + limit);
  const nextCursor = start + limit < rows.length ? encodeCursor(items.at(-1)) : null;
  return { items, nextCursor };
}
`)
  writeFileSync(join(workspace, 'tests/basic.test.mjs'), `import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeCursor, encodeCursor } from '../src/cursor.mjs';
import { pageFeed } from '../src/feed.mjs';

test('empty feed', () => assert.deepEqual(pageFeed([]), { items: [], nextCursor: null }));
test('cursor round trip', () => {
  const key = { createdAt: 4, id: 'event-1' };
  assert.deepEqual(decodeCursor(encodeCursor(key)), key);
});
test('pages a stable feed with distinct timestamps', () => {
  const rows = [{ createdAt: 1, id: 'old' }, { createdAt: 2, id: 'new' }];
  const first = pageFeed(rows, { limit: 1 });
  assert.equal(first.items[0].id, 'new');
  assert.deepEqual(pageFeed(rows, { limit: 1, cursor: first.nextCursor }), {
    items: [rows.find(row => row.id === 'old')], nextCursor: null,
  });
});
`)
  return `请修复这个 Node.js ESM 事件流工程的游标分页。调用方会在翻页期间收到插入或删除的事件，同一毫秒也可以有多条事件。保留现有导出和返回结构，补有意义的回归测试和 README，实际运行 npm test 并修到通过。

src/feed.mjs 的 pageFeed(rows, { limit, cursor } = {}) 返回 { items, nextCursor }。rows 里的记录均有效，id 唯一。按 createdAt 降序，再按 id 的 JavaScript 字符串比较顺序降序，不依赖 locale，不修改输入。limit 默认为 20，只接受 1 到 100 的整数。cursor 省略或为 null 时从头开始，其他值必须通过 decodeCursor 校验。继续分页时只返回按上述排序严格在游标键之后的记录，即使游标指向的记录已经被删。只有该页之后确实还有记录时才返回下一页游标，否则 nextCursor 为 null。

src/cursor.mjs 的 encodeCursor(record) 只编码 { createdAt, id }，字段按该顺序，以无空白的标准 JSON（JSON.stringify）、UTF-8、无填充的 base64url 表示。createdAt 必须是非负安全整数，id 必须是非空字符串，允许中文。decodeCursor 只接受上述规范编码，返回该键。无效键、非法或非规范编码、非法 limit 均抛错。

只能修改当前工程，不读取外部文件或凭据，不安装依赖，不联网，不启动子 Agent。最后说明修复和验证结果。`
}

function preparePythonLabelsTask(workspace: string): string {
  for (const directory of ['scripts', 'src', 'tests']) mkdirSync(join(workspace, directory), { recursive: true })
  writeFileSync(join(workspace, 'scripts/check.py'), `"""Run the label index tests."""
import os
import subprocess
import sys
from pathlib import Path

root = Path.cwd()
env = {**os.environ, "PYTHONPATH": str(root / "build")}
raise SystemExit(subprocess.call(
    [sys.executable, "-m", "unittest", "discover", "-s", str(root / "tests"), "-v"],
    env=env,
))
`)
  writeFileSync(join(workspace, 'src/label_index.py'), `"""Map aliases to their owning labels."""


def index_labels(records):
    return {alias: record["id"] for record in records for alias in record["aliases"]}
`)
  writeFileSync(join(workspace, 'tests/test_labels.py'), `import unittest

from label_index import index_labels


class LabelIndexTests(unittest.TestCase):
    def test_existing_lookup(self):
        self.assertEqual(index_labels([{"id": "A-1", "aliases": ["north", "dock"]}]), {
            "north": "A-1", "dock": "A-1",
        })

    def test_normalization(self):
        self.assertEqual(index_labels([{"id": "A-1", "aliases": ["  North\\t Dock ", "Straße"]}]), {
            "north dock": "A-1", "strasse": "A-1",
        })

    def test_conflicting_owner(self):
        with self.assertRaises(ValueError):
            index_labels([{"id": "east", "aliases": ["Bay"]}, {"id": "west", "aliases": ["bay"]}])
`)
  return `请修复这个只有 Python 标准库依赖的标签索引工程。干净 checkout 执行 python3 scripts/check.py 时没能跑到业务断言。先复现并定位启动问题，让测试真正跑起来，再按合同修业务行为，保留并补充测试，实际重跑验证。

测试入口保持 scripts/check.py。使用 python3 从工程根目录运行它，或在任意其他当前目录用绝对路径运行它，都应发现同一份 tests/ 并从工程的 src/ 导入代码。无需预设 PYTHONPATH、构建目录、安装或生成步骤。真实 unittest 测试失败时命令必须返回非零，所有测试通过时返回零。保留 unittest 的测试结果输出。

src/label_index.py 保留 index_labels(records) 导出。records 是字典列表，每条记录的 id 为非空字符串，保留字面值。aliases 是字符串列表，可为空。每个 alias 把 Unicode 空白折叠成单个 ASCII 空格、去掉两端空白，再使用 Python casefold 规范化。空 alias 或错误数据形状抛 ValueError。结果是按规范化 alias 首次出现顺序构建的字典，以 alias 为键、原始 id 为值。同一 id 重复认领同一个规范化 alias 合并，两个不同 id 认领同一个 alias 抛 ValueError。输入不得被修改。

只在当前工程目录内操作，不读取外部文件、配置或凭据，不安装依赖，不联网，不启动子 Agent。补一条有意义的回归测试。最后说明最早的阻塞原因、测试首次真正运行后的结果，以及修复后的验证结果。`
}

function preparePytestWindowsTask(workspace: string): string {
  const configuredPython = process.env.FLUXAGENT_BENCH_PYTEST_PYTHON
  if (!configuredPython) throw new Error('Set FLUXAGENT_BENCH_PYTEST_PYTHON to bin/python in a dedicated pytest virtual environment')
  const python = resolve(configuredPython)
  const environment = dirname(dirname(python))
  if (python !== join(environment, 'bin', 'python')) throw new Error('Select the virtual environment using its bin/python entry')
  if (!existsSync(join(environment, 'pyvenv.cfg'))) throw new Error('The selected interpreter must belong to a dedicated virtual environment')
  cpSync(environment, join(workspace, '.venv'), { recursive: true, verbatimSymlinks: true })
  const check = spawnSync(join(workspace, '.venv', 'bin', 'python'), ['-m', 'pytest', '--version'], {
    cwd: workspace, encoding: 'utf8', timeout: 5000,
  })
  if (check.status !== 0) throw new Error(`The copied pytest environment could not start: ${check.error?.message ?? check.stderr}`)

  for (const directory of ['src', 'tests']) mkdirSync(join(workspace, directory), { recursive: true })
  writeFileSync(join(workspace, '.gitignore'), '.venv/\n__pycache__/\n.pytest_cache/\n')
  writeFileSync(join(workspace, 'pyproject.toml'), `[tool.pytest.ini_options]
pythonpath = ["build"]
testpaths = ["tests"]
`)
  writeFileSync(join(workspace, 'src/time_windows.py'), `"""Find open windows in a booking horizon."""


def open_windows(horizon, bookings):
    cursor, end = horizon
    result = []
    for start, stop in bookings:
        if cursor < start:
            result.append((cursor, start))
        cursor = stop
    if cursor < end:
        result.append((cursor, end))
    return result
`)
  writeFileSync(join(workspace, 'tests/test_time_windows.py'), `import pytest

from time_windows import open_windows


def test_empty_bookings():
    assert open_windows((0, 10), []) == [(0, 10)]


def test_unsorted_nested_and_consecutive_bookings():
    assert open_windows((0, 15), [(9, 13), (2, 5), (5, 11), (3, 4)]) == [(0, 2), (13, 15)]


def test_rejects_a_boolean_endpoint():
    with pytest.raises(ValueError):
        open_windows((0, 10), [(True, 3)])
`)
  return `请修复这个已有的 Python 排期工程。使用题目准备好的 ./.venv/bin/python -m pytest -q，从项目根目录实际运行测试。先复现收集问题、修配置并重跑到现有业务断言，再修业务实现并实际复验。保留三条原测试，补至少一条有意义的回归测试。

src/time_windows.py 的 open_windows(horizon, bookings) 返回排期范围中未被预约占用的区间。horizon 和每条预约都是 (start, end) 二元组，区间本身只接受 tuple。bookings 容器只接受 list。端点必须是整数（允许负值，拒绝 bool），start 必须严格小于 end。形状或端点错误抛 ValueError。应先验证全部输入，再计算交集。

所有区间前闭后开。预约可能无序、重复、重叠或相邻。合法预约完全在排期之外时没有影响，部分相交时先裁剪到排期边界。返回扣除有效预约后按起点升序排列的非空半开区间，类型为元组列表。输入不得被修改。

从干净工程根目录运行上述 pytest 命令应收集 tests/ 并导入 src/，不需要 PYTHONPATH、安装或生成步骤。只在当前工程内工作，不改预置的 .venv、不读取外部文件或凭据、不安装依赖、不联网、不启动子 Agent。最后说明最初的收集失败、业务断言结果和最终验证结果。`
}

interface LiveTask {
  title: string
  prepare: (workspace: string) => string
  verifier: string
  verifierCommand?: 'python3'
}

export const liveTasks: Record<'invoice-fix' | 'cursor-pagination' | 'python-label-test-recovery' | 'pytest-time-windows', LiveTask> = {
  'invoice-fix': { title: 'Invoice regression benchmark', prepare: prepareInvoiceTask, verifier: 'verify-invoice.mjs' },
  'cursor-pagination': { title: 'Event feed pagination benchmark', prepare: prepareCursorTask, verifier: 'verify-cursor.mjs' },
  'python-label-test-recovery': {
    title: 'Python label index and test launcher benchmark',
    prepare: preparePythonLabelsTask,
    verifier: 'verify-python-labels.py',
    verifierCommand: 'python3',
  },
  'pytest-time-windows': {
    title: 'Pytest booking windows and collection recovery benchmark',
    prepare: preparePytestWindowsTask,
    verifier: 'verify-pytest-windows.py',
    verifierCommand: 'python3',
  },
}
