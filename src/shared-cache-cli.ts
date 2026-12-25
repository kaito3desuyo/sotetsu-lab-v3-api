import { Module } from '@nestjs/common';
import { CommandFactory } from 'nest-commander';
import { SharedCacheCliModule } from './core/modules/shared-cache/shared-cache.cli.module.js';

/**
 * 共有キャッシュを捨てるだけの入口。DB を読み込まないので、手元の DB が無くても流せる。
 * 本番は `npm run cache:invalidate:prod -- --calendar <id>`（AWS の認証は呼ぶ側で付ける）。
 */
@Module({
    imports: [SharedCacheCliModule],
})
class SharedCacheCliRootModule {}

async function bootstrap(): Promise<void> {
    await CommandFactory.run(SharedCacheCliRootModule, [
        'log',
        'error',
        'warn',
    ]);
}
bootstrap();
