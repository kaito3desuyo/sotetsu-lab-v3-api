import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        // どの試験も同じ手元の DB を使う。競り合いの試験はコミットするので、ほかのファイルの件数の比べと重ならないよう 1 つずつ流す
        fileParallelism: false,
        environment: 'node',
        include: ['test/**/*.e2e-spec.ts'],
        globalSetup: ['./src/test-setup.ts'],
    },
    plugins: [swc.vite({ module: { type: 'es6' } })],
});
