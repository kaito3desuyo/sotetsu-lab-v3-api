import { ArgumentsHost, Logger } from '@nestjs/common';
import { UseCaseError } from '../classes/custom-error.js';
import { UseCaseErrorFilter } from './usecase-error.filter.js';

function createHost() {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const host = {
        switchToHttp: () => ({ getResponse: () => ({ status }) }),
    } as unknown as ArgumentsHost;
    return { host, status, json };
}

describe('UseCaseErrorFilter', () => {
    beforeEach(() => {
        vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('context の reason（文字列）を応答に入れる。ほかの context は返さない', () => {
        const { host, status, json } = createHost();

        new UseCaseErrorFilter().catch(
            new UseCaseError('運用がその日の運用ではありません', {
                reason: 'operation_not_on_date',
                operationId: 'op-1',
            }),
            host,
        );

        expect(status).toHaveBeenCalledWith(422);
        expect(json).toHaveBeenCalledWith({
            message: '運用がその日の運用ではありません',
            statusCode: 422,
            reason: 'operation_not_on_date',
        });
    });

    it('reason が無ければ、今までどおり message と statusCode だけ', () => {
        const { host, json } = createHost();

        new UseCaseErrorFilter().catch(
            new UseCaseError('列車が見つかりません', { tripId: 't-1' }),
            host,
        );

        expect(json).toHaveBeenCalledWith({
            message: '列車が見つかりません',
            statusCode: 422,
        });
    });
});
