/** 零依赖迷你测试运行器（node:test 在本机环境挂起，用这个替代），同步收集后 report 输出 */
import assert from 'node:assert/strict';

let passed = 0;
let failed = 0;
const failures: string[] = [];

export function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log('  ✔', name);
  } catch (e) {
    failed++;
    failures.push(name);
    console.log('  ✘', name, '\n   ', (e as Error).message);
  }
}

export function report(): void {
  console.log(`\n${passed} 通过, ${failed} 失败`);
  if (failed > 0) {
    console.log('失败用例:', failures.join('; '));
    process.exitCode = 1;
  }
}

export { assert };
