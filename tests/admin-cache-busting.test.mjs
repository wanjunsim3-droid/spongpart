import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('관리자 페이지는 버전이 지정된 스크립트를 불러온다', async () => {
  const html = await readFile(new URL('../admin.html', import.meta.url), 'utf8');
  const scriptUrl = html.match(/<script type="module" src="([^"]*admin\.js[^"]*)"/)?.[1];

  assert.match(scriptUrl || '', /^\.\/admin\.js\?v=\d{8,}$/);
});
