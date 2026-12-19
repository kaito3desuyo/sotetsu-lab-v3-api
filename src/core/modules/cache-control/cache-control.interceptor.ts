import {
    CallHandler,
    ExecutionContext,
    Injectable,
    NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Response } from 'express';
import onHeaders from 'on-headers';
import { Observable } from 'rxjs';
import { CACHE_CONTROL_METADATA_KEY } from './cache-control.decorator.js';

/**
 * `@CacheControl` の値を、成功した返答（2xx）にだけ書く。
 * handler が `res.locals.cacheControl`（文字列）を入れていれば、メタデータより優先してそれを書く。
 * 付けるかどうかはヘッダーを送り出す直前に状態コードで決める。handler が値を返した後に
 * JSON にする段階で落ちた 500 にも付けないため。
 */
@Injectable()
export class CacheControlInterceptor implements NestInterceptor {
    constructor(private readonly reflector: Reflector) {}

    intercept(
        context: ExecutionContext,
        next: CallHandler,
    ): Observable<unknown> {
        if (context.getType() !== 'http') return next.handle();

        const value = this.reflector.get<string | undefined>(
            CACHE_CONTROL_METADATA_KEY,
            context.getHandler(),
        );

        const res = context.switchToHttp().getResponse<Response>();
        // res.locals.cacheControl は handler が実行中に入れるので、送り出す直前に読む
        onHeaders(res, () => {
            const local: unknown = res.locals?.cacheControl;
            const chosen = typeof local === 'string' && local ? local : value;
            if (chosen && res.statusCode >= 200 && res.statusCode < 300) {
                res.setHeader('Cache-Control', chosen);
            }
        });

        return next.handle();
    }
}
