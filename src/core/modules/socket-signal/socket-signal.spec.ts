import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { Logger } from '@nestjs/common';
import { SOCKET_SIGNAL_FAILED_MESSAGE } from './socket-signal.log.js';
import {
    SOCKET_SIGNAL_CLIENT_CONFIG,
    SocketSignal,
    socketSignalClientConfig,
} from './socket-signal.js';

describe('SocketSignal', () => {
    const send = vi.fn();
    const client = { send } as unknown as LambdaClient;
    const ORIGINAL = process.env.SOCKET_BROADCAST_FUNCTION_NAME;

    beforeEach(() => {
        send.mockReset();
        process.env.SOCKET_BROADCAST_FUNCTION_NAME = 'broadcast-fn';
    });

    afterAll(() => {
        process.env.SOCKET_BROADCAST_FUNCTION_NAME = ORIGINAL;
    });

    it('関数を Event で呼び、type だけを送る', async () => {
        send.mockResolvedValue({ StatusCode: 202 });
        await new SocketSignal(client).send({ type: 'sighting' });

        expect(send).toHaveBeenCalledTimes(1);
        const command = send.mock.calls[0][0] as InvokeCommand;
        expect(command.input.FunctionName).toBe('broadcast-fn');
        expect(command.input.InvocationType).toBe('Event');
        expect(
            JSON.parse(
                Buffer.from(command.input.Payload as Uint8Array).toString(),
            ),
        ).toEqual({ type: 'sighting' });
    });

    it('関数名が空なら呼ばない', async () => {
        process.env.SOCKET_BROADCAST_FUNCTION_NAME = '';
        await new SocketSignal(client).send({ type: 'timetable' });
        expect(send).not.toHaveBeenCalled();
    });

    it('呼び出しが失敗しても例外を投げない', async () => {
        send.mockRejectedValue(new Error('AccessDenied'));
        await expect(
            new SocketSignal(client).send({ type: 'sighting' }),
        ).resolves.toBeUndefined();
    });

    it('失敗の warn は、アラームが数える文言で始まる', async () => {
        const warn = vi
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);
        send.mockRejectedValue(new Error('AccessDenied'));
        await new SocketSignal(client).send({ type: 'sighting' });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toMatch(
            new RegExp(`^${SOCKET_SIGNAL_FAILED_MESSAGE}: Error AccessDenied$`),
        );
        warn.mockRestore();
    });

    it('既定のクライアントは再試行せず、接続 300ms・応答 1 秒で打ち切る', async () => {
        expect(SOCKET_SIGNAL_CLIENT_CONFIG).toEqual({
            maxAttempts: 1,
            requestHandler: {
                connectionTimeout: 300,
                requestTimeout: 1000,
                throwOnRequestTimeout: true,
            },
        });
        const built = new LambdaClient({
            ...SOCKET_SIGNAL_CLIENT_CONFIG,
            region: 'ap-northeast-1',
        });
        await expect(built.config.maxAttempts()).resolves.toBe(1);
    });

    it('送り先の指定が無ければ、既定の設定のまま（本番）', () => {
        expect(socketSignalClientConfig({})).toEqual(
            SOCKET_SIGNAL_CLIENT_CONFIG,
        );
    });

    it('送り先の指定があれば、そこに向け、手元用のリージョンと認証情報を付ける（serverless-offline）', () => {
        expect(
            socketSignalClientConfig({
                SOCKET_BROADCAST_LAMBDA_ENDPOINT:
                    'http://host.docker.internal:3022',
            }),
        ).toEqual({
            ...SOCKET_SIGNAL_CLIENT_CONFIG,
            endpoint: 'http://host.docker.internal:3022',
            region: 'ap-northeast-1',
            credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
        });
    });
});
