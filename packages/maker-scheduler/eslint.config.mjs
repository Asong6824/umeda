import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/'],
  },
  {
    rules: {
      // @umeda/maker-scheduler 是零运行时依赖核心包（RFC §3.1 / Phase 7 §「CI 守门」）：
      // - 不能依赖 Electron / drizzle / better-sqlite3（host 层注入）
      // - 不能反向依赖任何 host 侧包：maker-core / @umeda/im / @umeda/mcps
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['electron', 'electron/*', 'electron-*'],
              message: '@umeda/maker-scheduler 不能依赖 Electron。所有 Electron 适配在 apps/desktop/src/main/scheduler-host/ 实现。',
            },
            {
              group: ['drizzle-orm', 'drizzle-orm/*', 'better-sqlite3'],
              message: '@umeda/maker-scheduler 不能依赖具体存储实现。Storage 通过 ScheduleStorage 接口注入。',
            },
            {
              group: ['@umeda/maker-core', '@umeda/maker-core/*'],
              message: '@umeda/maker-scheduler 不能依赖 maker-core。所有 maker 集成在 host 层（apps/desktop/src/main/scheduler-host/runner.ts）实现。',
            },
            {
              group: ['@umeda/im', '@umeda/im/*', '@umeda/@umeda/im', '@umeda/@umeda/im/*'],
              message: '@umeda/maker-scheduler 不能依赖 @umeda/im。Notifier 接口注入飞书能力。',
            },
            {
              group: ['@umeda/mcps', '@umeda/mcps/*', '@umeda/@umeda/mcps', '@umeda/@umeda/mcps/*'],
              message: '@umeda/maker-scheduler 不能依赖 @umeda/mcps（依赖图反向）。',
            },
          ],
        },
      ],
    },
  },
);
